import { afterEach, describe, expect, it, vi } from 'vitest';
import { fetchCompletePoolRosters } from '../../../../shared/fetchCompletePoolRosters.js';
import { loadAllPoolsForCatalog } from '../../../services/poolReadService.js';
import { buildWorkbenchConversionTemplate } from '../importConvertPrompt.js';
import { loadWorkbenchCatalog, loadWorkbenchRosters } from '../workbenchCatalog.js';
import { parseConvertedWorkbenchJson } from '../workbenchInputAdapters.js';

vi.mock('../../../services/poolReadService.js', async importOriginal => ({
  ...await importOriginal(),
  loadAllPoolsForCatalog: vi.fn(),
}));

const rowsFor = (poolId, count) => Array.from({ length: count }, (_, index) => ({ pool_id: poolId, character_id: `${poolId}-${index}`, is_up: index === 0 }));
const ok = body => ({ ok: true, json: async () => body });
afterEach(() => vi.unstubAllGlobals());

describe('工作台完整名单读取', () => {
  it('从完整目录读取账号列表缺少的旧池，并用于模板和转换内容校验', async () => {
    const scope = { gameUid: '123', serverScope: '1' };
    const oldPool = { id: 'special_1_4_1', name: '临渊望北', type: 'limited', start_time: '2026-07-16T12:00:00+08:00' };
    const recentPool = { id: 'special_1_7_1', name: '近期卡池', type: 'limited' };
    const entity = { id: 'old-up', name: '旧池六星', type: 'character', rarity: 6 };
    loadAllPoolsForCatalog.mockResolvedValue([oldPool, recentPool]);
    vi.stubGlobal('fetch', vi.fn(async url => {
      const ids = new URL(url, 'https://test.invalid').searchParams.get('poolIds').split(',');
      const poolRosters = Object.fromEntries(ids.map(id => [id, id === oldPool.id
        ? [{ pool_id: id, character_id: entity.id, is_up: true }]
        : []]));
      return ok({ success: true, data: { poolRosters, rosterCounts: Object.fromEntries(ids.map(id => [id, poolRosters[id].length])) } });
    }));

    const options = { scope, pools: await loadWorkbenchCatalog([recentPool]), entities: [entity] };
    const template = buildWorkbenchConversionTemplate(options);
    expect(template.pools).toContainEqual({ id: oldPool.id, name: oldPool.name, type: oldPool.type });
    template.supplements.workbenchEntries.push({
      entryId: 'historical-ledger', draftId: 'historical-import', kind: 'pool-ledger', poolId: oldPool.id,
      values: { drawMethod: 'normal', coverageMode: 'pool', totalPulls: 40,
        acquisitions: [{ id: 'old-acquisition', entityId: entity.id, rarity: 6, drawMethod: 'normal' }] },
    });
    const result = parseConvertedWorkbenchJson(template, options);
    expect(result.entries[0]).toMatchObject({ poolId: oldPool.id,
      values: { acquisitions: [{ entityId: entity.id }] } });
  });

  it('分批读取超过 1000 条的整套名单，并复用等值目录的结果', async () => {
    const pools = Array.from({ length: 40 }, (_, index) => ({ id: `pool-${index}` }));
    const fetchImpl = vi.fn(async url => {
      const params = new URL(url, 'https://test.invalid').searchParams;
      expect(params.getAll('poolIds')).toHaveLength(1);
      expect(params.has('poolId')).toBe(false);
      const ids = params.get('poolIds').split(',');
      expect(ids.length).toBeLessThanOrEqual(30);
      const poolRosters = Object.fromEntries(ids.map(id => [id, rowsFor(id, id === 'pool-39' ? 57 : 30)]));
      return ok({ success: true, partial: false, data: { poolRosters,
        rosterCounts: Object.fromEntries(ids.map(id => [id, poolRosters[id].length])) } });
    });
    vi.stubGlobal('fetch', fetchImpl);
    const result = await loadWorkbenchRosters(pools);
    await loadWorkbenchRosters(pools.map(pool => ({ ...pool })));
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(result.reduce((sum, pool) => sum + pool.rosterEntityIds.length, 0)).toBe(1227);
    expect(result.at(-1).rosterEntityIds).toHaveLength(57);
    expect(result.at(-1).rosterUpEntityIds).toEqual(['pool-39-0']);
  });
  it.each(['partial', 'missing-pool', 'bad-count', 'duplicate', 'failed'])('对 %s 明确报错，不转换为空名单', async failure => {
    const rows = rowsFor('pool', 2);
    const payload = { success: true, partial: failure === 'partial', data: { poolRosters: { pool: rows } } };
    if (failure === 'missing-pool') delete payload.data.poolRosters.pool;
    if (failure === 'bad-count') payload.data.rosterCounts = { pool: 3 };
    if (failure === 'duplicate') rows.push(rows[0]);
    await expect(fetchCompletePoolRosters(['pool'], { fetchImpl: async () => failure === 'failed' ? { ok: false } : ok(payload) })).rejects.toThrow('名单');
  });
  it('只有单池确实返回空名单才保留空数组', async () => {
    const result = await fetchCompletePoolRosters(['empty'], { fetchImpl: async () => ok({ success: true, partial: false,
      data: { poolRosters: { empty: [] }, rosterCounts: { empty: 0 } } }) });
    expect(result).toEqual({ empty: [] });
  });
});
