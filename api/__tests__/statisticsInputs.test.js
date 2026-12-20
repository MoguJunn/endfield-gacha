// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import { readStatisticsBlocks, prepareStatisticsInputs } from '../_lib/statisticsInputs.js';
import { runStatisticsWorker } from '../_lib/statisticsWorker.js';
import { handlePersonalStatistics } from '../_lib/scheduledStatistics.js';
import { STATISTICS_SNAPSHOT_VERSION } from '../../shared/statisticsRefreshPolicy.js';

const admin = vi.hoisted(() => vi.fn());
vi.mock('../_lib/authAdmin.js', () => ({ getSupabaseAdminClient: admin }));
vi.mock('../_lib/siteAuth.js', () => ({ resolveAuthenticatedRequestUser: async () => ({ ok: true, user: { id: 'verified-owner' } }) }));

const mockRpc = read => ({ rpc: vi.fn((name, args) => ({ abortSignal: async () => read(name, args) })) });
const options = () => ({ members: ['current'], context: ['previous'], signal: AbortSignal.timeout(10000),
  beforeRead: vi.fn(), cache: new Map(), compact: ([id]) => ({ id }), onProgress: vi.fn() });
const block = (id, first, size) => [id, Array.from({ length: size }, (_, i) => [first + i, ...Array(15).fill(null)])];

describe('statistics recovery', () => {
  it.each([[0, 200, 2, 'published'], [0, 0, 2, 'failed'], [413, 200, 1, 'failed']])(
    'replays the same result only for a broken connection (%i then %i)', async (initial, next, attempts, status) => {
      const publish = [];
      const db = { rpc: vi.fn(async (name, args) => {
        if (name === 'claim_statistics_job') return { data: { scopeKey: 'group:limited', revision: 42, dependency: 'characters' } };
        if (name !== 'publish_statistics_snapshot') return { data: null };
        const response = publish.length ? next : initial;
        publish.push(args);
        return response === 200 ? { status: 200, data: true } : { status: response, error: { message: 'sensitive' } };
      }) };
      const groupAggregate = vi.fn(async () => ({ observations: { total: 42 } }));
      const onProgress = vi.fn();
      const [result] = await runStatisticsWorker(db, { groupAggregate, onProgress, maxJobs: 1 });
      expect(result.status).toBe(status);
      expect(groupAggregate).toHaveBeenCalledTimes(1);
      expect(publish).toHaveLength(attempts);
      expect(publish.at(-1)).toBe(publish[0]);
      if (status === 'failed') expect(result.httpStatus).toBe(attempts === 2 ? next : initial);
      expect(JSON.stringify(onProgress.mock.calls)).not.toContain('sensitive');
    });
  it('resumes at the first uncached block and replaces a changed owner block', async () => {
    const config = options();
    let broken = true;
    let manifest = [[1, 5000], [2, 5000], [3, 1]];
    const db = mockRpc((name, { p_ids: ids }) => {
      if (name === 'statistics_context_manifest') return { data: manifest };
      if (broken && ids[0] === 3) return { error: { code: '57014' } };
      return { data: ids.map(id => block(id, id * 5000, id < 3 ? 5000 : 1)) };
    });
    await expect(readStatisticsBlocks(db, config)).rejects.toMatchObject({ code: '57014' });
    broken = false;
    expect(await readStatisticsBlocks(db, config)).toHaveLength(10001);
    expect(config.onProgress).toHaveBeenLastCalledWith(expect.objectContaining({ readRows: 1, reusedRows: 10000 }));
    manifest = [[2, 5000], [3, 1], [4, 1]];
    const updated = await readStatisticsBlocks(db, config);
    expect(updated[0].id).toBe(10000);
    expect(updated.at(-1).id).toBe(20000);
    expect(db.rpc).toHaveBeenLastCalledWith('read_statistics_context_blocks', { p_ids: [4] });
  });
  it('rejects incomplete or reordered pages', async () => {
    for (const page of [[], [block(1, 2, 1)], [block(2, 1, 1), block(1, 2, 1)]]) {
      const db = mockRpc(name => ({ data: name === 'statistics_context_manifest' ? [[1, 1], [2, 1]] : page }));
      await expect(readStatisticsBlocks(db, options())).rejects.toMatchObject({ code: 'PT409' });
    }
  });
  it('honors personal priority and the input retry clock without retrying in the same run', async () => {
    const db = mockRpc(name => name === 'statistics_worker_health' ? { data: { pendingInputs: 9 } }
      : name === 'prepare_statistics_inputs' ? { error: { code: '57014', message: 'private' } } : { data: null });
    const onProgress = vi.fn();
    await prepareStatisticsInputs(db, { shouldYield: async () => true, onProgress, budgetMs: 5000 });
    expect(db.rpc).toHaveBeenCalledTimes(1);
    await prepareStatisticsInputs(db, { shouldYield: async () => false, onProgress, budgetMs: 5000 });
    expect(db.rpc).toHaveBeenLastCalledWith('note_statistics_read', { p_dependency: 'inputs', p_success: false });
    expect(JSON.stringify(onProgress.mock.calls)).not.toContain('private');
    const paused = mockRpc(() => ({ data: { pendingInputs: 9, inputRetryAt: new Date(Date.now() + 60000).toISOString() } }));
    await prepareStatisticsInputs(paused, { shouldYield: async () => false, onProgress, budgetMs: 5000 });
    expect(paused.rpc).toHaveBeenCalledTimes(1);
  });
  it('requests only the signed-in owner’s luck projection and keeps the result private', async () => {
    const rpc = vi.fn(async () => ({ data: { schema_version: STATISTICS_SNAPSHOT_VERSION, payload: { accounts: [], luck: {} } } }));
    admin.mockReturnValue({ rpc });
    const res = { setHeader: vi.fn(), status: vi.fn().mockReturnThis(), json: vi.fn() };
    await handlePersonalStatistics({ query: { view: 'luck', ownerId: 'ignored' } }, res);
    expect(rpc).toHaveBeenCalledExactlyOnceWith('read_personal_luck_snapshot', { p_owner: 'verified-owner' });
    expect(res.setHeader).toHaveBeenCalledWith('Cache-Control', 'private, no-store');
    expect(res.status).toHaveBeenCalledWith(200);
  });
});
