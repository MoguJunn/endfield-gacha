import { isStatisticsHistoryRecord } from '../../shared/statisticsEligibility.js';
import { prepareStatisticsContinuity } from '../../src/utils/statisticsContinuity.js';

async function call(db, name, params, signal) {
  const { data, error } = await db.rpc(name, params).abortSignal(signal);
  if (signal.aborted) throw signal.reason;
  if (error) throw error;
  return data;
}

export async function prepareStatisticsInputs(db, { shouldYield, onProgress, now = Date.now, budgetMs }) {
  const started = now();
  const status = await call(db, 'statistics_worker_health', {}, AbortSignal.timeout(10000));
  if (!Number.isInteger(status?.pendingInputs)) throw new Error('Invalid statistics health response');
  const warning = Boolean(status.failed || status.overdue || status.overdueFiles || status.expiredParts);
  onProgress({ phase: 'queue-health', warning, ...status });
  if (!status.pendingInputs || Date.parse(status.inputRetryAt) > now()) return;
  while (now() - started < budgetMs) {
    if (await shouldYield()) return;
    let batch;
    try {
      batch = await call(db, 'prepare_statistics_inputs', { p_limit: 48 }, AbortSignal.timeout(35000));
      if (batch?.busy) return;
      if (!Number.isInteger(batch?.owners)) throw new Error('Invalid statistics input response');
    } catch (error) {
      await call(db, 'note_statistics_read', { p_dependency: 'inputs', p_success: false }, AbortSignal.timeout(8000));
      onProgress({ phase: 'input-failed', warning: true, code: /^[0-9A-Z]{5}$/.test(error?.code) ? error.code : 'input_failed' });
      return;
    }
    if (!batch.owners) {
      await call(db, 'note_statistics_read', { p_dependency: 'inputs', p_success: true }, AbortSignal.timeout(8000));
      return;
    }
    onProgress({ phase: 'inputs-prepared', rows: batch.rows, owners: batch.owners, elapsedMs: now() - started });
  }
}

// Block IDs change whenever an owner is rebuilt. The manifest and block sizes
// come from one snapshot. Never treat a vanished block as an empty result.
export async function readStatisticsBlocks(db, { members, context, cache, compact, beforeRead, onProgress, signal }) {
  await beforeRead();
  const manifest = await call(db, 'statistics_context_manifest', { p_members: members, p_context: context }, signal);
  if (!Array.isArray(manifest)) throw new Error('Invalid statistics manifest');
  const rows = [];
  const missing = [];
  let last = 0, expected = 0, loaded = 0;
  for (const [id, size] of manifest) {
    if (!Number.isSafeInteger(id) || id <= last || !Number.isInteger(size) || size < 1 || size > 5000) {
      throw new Error('Invalid statistics block');
    }
    last = id;
    expected += size;
    if (cache.get(id)?.length !== size) missing.push([id, size]);
  }
  onProgress({ phase: 'history-counted', rows: expected });
  for (let offset = 0; offset < missing.length;) {
    await beforeRead();
    const start = offset;
    let count = 0;
    while (offset < missing.length && offset - start < 512 && count + missing[offset][1] <= 10000) {
      count += missing[offset++][1];
    }
    const page = missing.slice(start, offset);
    const blocks = await call(db, 'read_statistics_context_blocks', { p_ids: page.map(([id]) => id) }, signal);
    if (!Array.isArray(blocks) || blocks.length !== page.length) throw changed();
    for (const [index, [id, tuples]] of blocks.entries()) {
      if (id !== page[index][0] || !Array.isArray(tuples) || tuples.length !== page[index][1]) throw changed();
      let previous = 0;
      const records = tuples.map(tuple => {
        if (!Array.isArray(tuple) || tuple.length !== 16 || !Number.isSafeInteger(tuple[0]) || tuple[0] <= previous) {
          throw new Error('Invalid statistics tuple');
        }
        previous = tuple[0];
        return compact(tuple);
      });
      cache.set(id, records);
    }
    loaded += count;
    if (loaded % 200000 < count) onProgress({ phase: 'history-reading', rows: loaded, expectedRows: expected });
  }
  for (const [id] of manifest) rows.push(...cache.get(id));
  if (rows.length !== expected) throw changed();
  onProgress({ phase: 'context-ready', rows: expected, readRows: loaded, reusedRows: expected - loaded });
  return rows.sort((a, b) => a.id - b.id);
}

function changed() {
  return Object.assign(new Error('Statistics input changed'), { code: 'PT409' });
}

// Accounts are independent. Only owners with a gap or a disallowed row need
// annotations. This avoids building several full-size copies of a large group.
export function prepareBlockContinuity(history, pools, exclusions) {
  const affected = new Set(exclusions.map(row => row.user_id));
  for (const row of history) if (!isStatisticsHistoryRecord(row)) affected.add(row.user_id);
  if (!affected.size) return history;
  const subset = history.filter(row => affected.has(row.user_id));
  const trusted = prepareStatisticsContinuity({ history: subset, pools, exclusions }).history;
  const byId = new Map(trusted.map(row => [row.id, row]));
  let write = 0;
  for (const row of history) {
    const item = affected.has(row.user_id) ? byId.get(row.id) : row;
    if (item) history[write++] = item;
  }
  history.length = write;
  return history;
}
