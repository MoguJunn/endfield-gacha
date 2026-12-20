import { randomUUID } from 'node:crypto';
import { FILE_IMPORT_BATCH_SIZE, orderFileHistory } from '../../shared/fileImportJob.js';
import { resolveAliasValue, resolveCharacterAliasMap, resolvePoolAliasMap } from '../../shared/idAliasService.js';
import { isReservedPoolTypeId } from '../../shared/poolIdValidation.js';
import { validateWorkbenchPoolOperations } from '../../shared/workbenchPoolAvailability.js';
import { serializeHistoryForUpsert, serializePoolForUpsert } from '../../src/utils/cloudDataWriteRows.js';
import { validateAndNormalizeImportData } from '../../src/utils/dataImport.js';
import { importRescueSupplements } from '../../src/services/rescueImportService.js';
import { importWorkbenchEntries } from '../../src/services/workbenchTransferService.js';
import { fileSupplementServices } from '../_routes/root/data-workbench.js';

const fail = (code) => {
  throw Object.assign(new Error(code), { code });
};

async function checked(request) {
  const { data, error, status } = await request;
  if (error) throw Object.assign(error, { status });
  return data;
}

export function classifyImportFailure(error) {
  const code = String(error?.code || '');
  if (code === 'P0002') return { code: 'lease_lost', retry: false };
  if (code === 'PT409') return { code: 'history_changed', retry: false };
  if (['22001', '22023', '23514'].includes(code)) return { code: 'invalid_file', retry: false };
  if (['57014', '55P03', '40P01', '40001'].includes(code)) return { code: 'database_busy', retry: true };
  if (
    ['PGRST003', 'ECONNRESET', 'ETIMEDOUT', '08006'].includes(code) ||
    [0, 429, 502, 503, 504].includes(error?.status) ||
    ['AbortError', 'TimeoutError'].includes(error?.name) ||
    /fetch failed/i.test(error?.message || '')
  ) {
    return { code: 'service_unavailable', retry: true };
  }
  return {
    code: ['invalid_file', 'pool_not_open', 'missing_pool', 'supplement_review'].includes(code) ? code : 'save_failed',
    retry: false,
  };
}

async function readPayload(db, job) {
  const chunks = [];
  // Bound each PostgREST response, including JSON escaping of the underlying strings.
  for (let start = 0; start < job.part_count; start += 2) {
    const parts = await checked(
      db
        .from('file_import_parts')
        .select('part_no,payload')
        .eq('user_id', job.user_id)
        .eq('upload_id', job.upload_id)
        .order('part_no')
        .range(start, start + 1)
    );
    for (const part of parts) {
      if (part.part_no !== chunks.length) fail('invalid_file');
      chunks.push(part.payload);
    }
  }
  if (chunks.length !== job.part_count) fail('invalid_file');
  try {
    return JSON.parse(chunks.join(''));
  } catch {
    return fail('invalid_file');
  }
}

// Client previews are untrusted. Repeat normalization against server metadata, rebind
// ownership and never accept server-only history flags or global reconciliation requests.
export async function prepareFileImport(db, job, payload) {
  if (
    payload?.version !== 1 ||
    !Array.isArray(payload.history) ||
    payload.history.length !== job.total ||
    !Array.isArray(payload.workbenchEntries) ||
    payload.workbenchEntries.length !== job.supplements ||
    !Array.isArray(payload.pools) ||
    payload.pools.length > 1000 ||
    !Array.isArray(payload.accounts) ||
    payload.accounts.length > 1000 ||
    payload.history.some(
      (row) => !row || row.isSimulated || row.isSimulator || isReservedPoolTypeId(row.poolId || row.pool_id)
    ) ||
    payload.pools.some((pool) => !pool || isReservedPoolTypeId(pool.id || pool.pool_id))
  )
    fail('invalid_file');
  const catalog = await checked(db.rpc('get_app_visible_pools'));
  const result = validateAndNormalizeImportData(
    {
      formatId: 'internal_json_v3',
      schemaVersion: '3.0',
      history: payload.history,
      pools: payload.pools,
      accounts: payload.accounts,
      supplements: { schemaVersion: 1, workbenchEntries: payload.workbenchEntries },
    },
    { existingPools: catalog, currentUserId: job.user_id }
  );
  if (!result.valid) fail('invalid_file');
  const { history, pools, workbenchEntries } = result.normalizedData;
  const [poolAliases, characters] = await Promise.all([
    resolvePoolAliasMap(
      db,
      [...pools.map((p) => p.id), ...history.map((r) => r.poolId), ...workbenchEntries.map((e) => e.poolId)],
      'official_api'
    ),
    resolveCharacterAliasMap(
      db,
      history.map((r) => r.character_id),
      'official_api'
    ),
  ]);
  const poolId = (id) => resolveAliasValue(poolAliases, id);
  const directory = new Map(catalog.map((pool) => [pool.pool_id || pool.id, pool]));
  const additions = [];
  for (const pool of pools) {
    const id = poolId(pool.id);
    if (!directory.has(id)) {
      const row = serializePoolForUpsert(pool, job.user_id, id);
      additions.push(row);
      directory.set(id, row);
    }
  }
  const seen = new Set();
  const rows = orderFileHistory(history).map((row) => {
    const item = serializeHistoryForUpsert(
      row,
      job.user_id,
      poolId(row.poolId),
      resolveAliasValue(characters, row.character_id)
    );
    if (item.character_name && [...item.character_name].length > 100) fail('invalid_file');
    if (!directory.has(item.pool_id)) fail('missing_pool');
    const key = JSON.stringify([
      item.game_uid,
      item.server_id,
      item.pool_id,
      item.seq_id,
      item.seq_id ? null : item.record_id,
      !item.server_id && (!item.game_uid || !item.seq_id) ? item.region : null,
    ]);
    if (seen.has(key)) fail('invalid_file');
    seen.add(key);
    return {
      ...item,
      user_id: job.user_id,
      target_status_explicit: row.targetStatusExplicit === true,
      import_free_status_known: row.importFreeStatusKnown !== false,
    };
  });
  const entries = workbenchEntries.map((row) => ({ ...row, poolId: poolId(row.poolId) }));
  if (entries.length && ['endfield_helper_summary_xlsx', 'lcx_wiki_json'].includes(payload.sourceFormatId)) {
    const account = payload.accounts[0];
    if (
      !account?.gameUid ||
      !['1', '2', '3', 'bilibili'].includes(String(account.serverId)) ||
      entries.some((e) => e.gameUid !== account.gameUid || e.serverScope !== String(account.serverId))
    )
      fail('invalid_file');
  }
  if (validateWorkbenchPoolOperations({ entries: [...rows, ...entries], pools: [...directory.values()] }).length)
    fail('pool_not_open');
  return {
    rows,
    additions,
    supplements: {
      workbenchEntries: entries,
      sourceFormatId: payload.sourceFormatId,
      accounts: payload.accounts,
      unresolvedRecords: payload.unresolvedRecords?.map((row) => ({ ...row, poolId: poolId(row.poolId) })),
    },
  };
}

async function saveSupplements(db, job, data, renew) {
  const services = fileSupplementServices(db, job.user_id, renew);
  try {
    if (['endfield_helper_summary_xlsx', 'lcx_wiki_json'].includes(data.sourceFormatId)) {
      await importRescueSupplements(data, {}, services);
    } else {
      await importWorkbenchEntries(data.workbenchEntries, {}, services);
    }
  } catch (error) {
    const failure = classifyImportFailure(error);
    if (failure.retry || failure.code === 'lease_lost') throw error;
    fail('supplement_review');
  }
}

export async function processNextFileImport(db, { prepare = prepareFileImport, load = readPayload } = {}) {
  const lease = randomUUID();
  const claim = await checked(db.rpc('claim_file_import', { p_lease: lease }));
  const job = Array.isArray(claim) ? claim[0] : claim;
  if (!job?.upload_id) return null;
  const identity = { p_user_id: job.user_id, p_upload_id: job.upload_id, p_lease: lease };
  const renew = () => checked(db.rpc('renew_file_import', identity));
  let failure = null;
  try {
    const { rows, additions, supplements } = await prepare(db, job, await load(db, job));
    if (additions.length) {
      await renew();
      const saved = await checked(db.rpc('save_shared_pool_metadata', { p_user_id: job.user_id, p_rows: additions }));
      if (saved !== additions.length) fail('missing_pool');
    }
    for (let batch = job.next_batch; batch * FILE_IMPORT_BATCH_SIZE < rows.length; batch++) {
      const start = batch * FILE_IMPORT_BATCH_SIZE;
      const receipt = await checked(
        db.rpc('commit_file_import_batch', {
          ...identity,
          p_batch_no: batch,
          p_rows: rows.slice(start, start + FILE_IMPORT_BATCH_SIZE),
        })
      );
      if (receipt.conflicts) return 'conflict';
    }
    if (job.supplements) await saveSupplements(db, job, supplements, renew);
  } catch (error) {
    failure = classifyImportFailure(error);
    if (failure.code === 'lease_lost') return 'lease_lost';
  }
  return checked(
    db.rpc('finish_file_import', { ...identity, p_error: failure?.code || null, p_retry: failure?.retry || false })
  );
}
