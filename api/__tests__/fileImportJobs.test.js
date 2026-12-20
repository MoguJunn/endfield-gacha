import { describe, expect, it, vi } from 'vitest';
import { handleFileImportJobs } from '../_lib/fileImportJobs.js';
import { prepareFileImport, processNextFileImport } from '../_lib/fileImportWorker.js';
import { encodeFileImport, FILE_IMPORT_PART_BYTES } from '../../shared/fileImportJob.js';

const uploadId = '00000000-0000-4000-8000-000000000001';
const body = {
  action: 'stage',
  uploadId,
  expectedOwnerId: 'owner',
  part: 0,
  count: 1,
  total: 1,
  supplements: 0,
  payload: 'part',
};
const job = { upload_id: uploadId, user_id: 'owner', next_batch: 0, supplements: 0, total: 1, part_count: 1 };
const row = {
  id: 'first',
  poolId: 'fixture',
  gameUid: '123',
  serverId: 'bilibili',
  name: '四星',
  rarity: 4,
  seqId: '12',
  timestamp: '2026-01-01T00:00:00Z',
  isFree: true,
  poolVersion: 1,
};
const input = { history: [row], pools: [], accounts: [], workbenchEntries: [], version: 1 };

function database(overrides = {}) {
  const query = {
    select: vi.fn().mockReturnThis(),
    eq: vi.fn().mockReturnThis(),
    order: vi.fn().mockReturnThis(),
    in: vi.fn().mockResolvedValue({ data: [] }),
    limit: vi.fn().mockResolvedValue({ data: [{ state: 'retry' }] }),
    range: vi.fn().mockResolvedValue({ data: [{ part_no: 0, payload: JSON.stringify(input) }] }),
  };
  return {
    query,
    from: vi.fn(() => query),
    rpc: vi.fn(async (name, args) => {
      if (overrides[name]) return overrides[name](args);
      if (name === 'get_app_visible_pools') return { data: [{ pool_id: 'fixture', name: 'Fixture', type: 'limited' }] };
      if (name === 'claim_file_import') return { data: [job] };
      if (name === 'commit_file_import_batch')
        return { data: { inserted: args.p_rows.length, existing: 0, conflicts: 0 } };
      if (name === 'finish_file_import')
        return { data: args.p_retry ? 'retry' : args.p_error ? 'failed' : 'completed' };
      if (name === 'stage_file_import_part') return { data: 'queued' };
      throw new Error(`Unexpected RPC ${name}`);
    }),
  };
}

function invoke(db, options = {}) {
  return handleFileImportJobs({
    db,
    method: 'POST',
    body,
    userId: 'owner',
    res: { setHeader: vi.fn(), status: (status) => ({ json: (result) => ({ status, ...result }) }) },
    ...options,
  });
}

describe('file job API', () => {
  it('binds the owner to the authenticated session for read, stage and cancel', async () => {
    const db = database();
    for (const action of ['stage', 'cancelUpload']) {
      expect(await invoke(db, { body: { ...body, action, expectedOwnerId: 'other' } })).toMatchObject({ status: 409 });
    }
    expect(await invoke(db, { method: 'GET', url: new URL('http://localhost/?expectedOwnerId=other') })).toMatchObject({
      status: 409,
    });
    expect(db.rpc).not.toHaveBeenCalled();
    expect(db.from).not.toHaveBeenCalled();
    expect(await invoke(db)).toMatchObject({ state: 'queued', status: 202 });
    expect(db.rpc).toHaveBeenCalledWith(
      'stage_file_import_part',
      expect.objectContaining({ p_user_id: 'owner', p_upload_id: uploadId })
    );
    expect(await invoke(db, { method: 'GET', url: new URL('http://localhost/?expectedOwnerId=owner') })).toMatchObject({
      status: 200,
    });
    expect(db.query.eq).toHaveBeenCalledWith('user_id', 'owner');
    expect(db.query.select.mock.calls[0][0]).not.toMatch(/payload|lease|hash|user_id/);
  });
  it('rejects malformed chunks before storing them', async () => {
    const db = database();
    for (const update of [
      { part: 1 },
      { total: -1 },
      { count: 129 },
      { payload: '测'.repeat(350000) },
      { uploadId: 'x' },
    ]) {
      expect(await invoke(db, { body: { ...body, ...update } })).toMatchObject({ status: 400 });
    }
    expect(db.rpc).not.toHaveBeenCalled();
  });
  it('keeps Unicode intact and excludes owner and non-import data', () => {
    const history = Array.from({ length: 4500 }, (_, index) => ({
      ...row,
      id: String(index),
      name: '🌏'.repeat(45),
      user_id: 'secret',
    }));
    const parts = encodeFileImport({ history, pools: [{ user_id: 'secret' }], rawFile: 'secret' });
    expect(parts.length).toBeGreaterThan(1);
    expect(parts.every((s) => Buffer.byteLength(s) <= FILE_IMPORT_PART_BYTES && s.isWellFormed())).toBe(true);
    expect(parts.join('')).not.toContain('secret');
    expect(JSON.parse(parts.join('')).history[4499].name).toBe(history[4499].name);
  });
});

describe('file import worker', () => {
  it('validates every row before attempting the first batch', async () => {
    const db = database();
    for (const bad of [
      { name: '名'.repeat(101) },
      { seqId: '12', isSimulated: true },
      { poolId: 'unknown' },
      { timestamp: 'x' },
    ]) {
      await expect(prepareFileImport(db, job, { ...input, history: [{ ...row, ...bad }] })).rejects.toMatchObject({
        code: 'invalid_file',
      });
    }
    const future = database({
      get_app_visible_pools: () => ({ data: [{ pool_id: 'fixture', start_time: '2099-01-01' }] }),
    });
    await expect(prepareFileImport(future, job, input)).rejects.toMatchObject({ code: 'pool_not_open' });
  });
  it('keeps original sequence priority, B-server identity and unknown free status', async () => {
    const { rows } = await prepareFileImport(
      database(),
      { ...job, total: 2 },
      {
        ...input,
        history: [
          { ...row, seqId: 'xlsx:1', id: 'xlsx:1', importFreeStatusKnown: false },
          { ...row, user_id: 'foreign', statistics_excluded: true },
        ],
      }
    );
    expect(rows[0]).toMatchObject({
      user_id: 'owner',
      game_uid: '123',
      seq_id: '12',
      server_id: 'bilibili',
      is_free: true,
      pool_version: 1,
    });
    expect(rows[0]).not.toHaveProperty('statistics_excluded');
    expect(rows[1]).toMatchObject({ seq_id: 'xlsx:1', import_free_status_known: false });
  });
  it('loads private parts, saves once and finishes with the same lease', async () => {
    const db = database();
    expect(await processNextFileImport(db)).toBe('completed');
    expect(db.query.eq).toHaveBeenCalledWith('user_id', 'owner');
    expect(db.query.eq).toHaveBeenCalledWith('upload_id', uploadId);
    const { p_lease } = db.rpc.mock.calls[0][1];
    expect(db.rpc).toHaveBeenCalledWith(
      'commit_file_import_batch',
      expect.objectContaining({ p_lease, p_batch_no: 0, p_user_id: 'owner' })
    );
    expect(db.rpc).toHaveBeenLastCalledWith(
      'finish_file_import',
      expect.objectContaining({ p_lease, p_error: null, p_retry: false })
    );
  });
  it('resumes at row 1901 and leaves the cursor to the database on timeout', async () => {
    const db = database({
      claim_file_import: () => ({ data: { ...job, total: 2393, next_batch: 19 } }),
      commit_file_import_batch: () => ({ error: { code: '57014', message: 'private detail' } }),
    });
    const rows = Array.from({ length: 2393 }, (_, i) => ({ id: i + 1 }));
    expect(await processNextFileImport(db, { prepare: () => ({ rows, additions: [] }) })).toBe('retry');
    const writes = db.rpc.mock.calls.filter(([name]) => name === 'commit_file_import_batch');
    expect(writes).toHaveLength(1);
    expect(writes[0][1]).toMatchObject({ p_batch_no: 19, p_rows: rows.slice(1900, 2000) });
    expect(db.rpc).toHaveBeenLastCalledWith(
      'finish_file_import',
      expect.objectContaining({ p_retry: true, p_error: 'database_busy' })
    );
  });
  it.each([
    ['P0002', 'lease_lost'],
    ['PT409', 'failed'],
    ['40001', 'retry'],
    ['23514', 'failed'],
    ['55P03', 'retry'],
  ])('handles %s without advancing the batch', async (code, state) => {
    const db = database({ commit_file_import_batch: () => ({ error: { code } }) });
    expect(await processNextFileImport(db)).toBe(state);
    if (code === 'P0002') expect(db.rpc.mock.calls.at(-1)[0]).toBe('commit_file_import_batch');
  });
  it('stops on conflict without overwriting the terminal state', async () => {
    const db = database({ commit_file_import_batch: () => ({ data: { conflicts: 1 } }) });
    expect(await processNextFileImport(db)).toBe('conflict');
    expect(db.rpc.mock.calls.at(-1)[0]).toBe('commit_file_import_batch');
  });
});
