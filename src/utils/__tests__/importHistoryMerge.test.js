import { describe, expect, it } from 'vitest';
import { filterImportedHistory, mergeImportedHistory } from '../importHistoryMerge.js';
import { validateAndNormalizeImportData } from '../dataImport.js';
import { parseImportFileContent } from '../dataImportFileParser.js';
import { buildExportContent } from '../dataExport.js';

const pools = [{ id: 'weponbox_test', name: '测试申领', type: 'weapon' }];
const drops = Array.from({ length: 10 }, (_, i) => [i === 9 ? '五星武器' : '重复武器', i === 9 ? 4 : 3, 0]);
const batches = { '1769058181.296': { p: '测试申领', pi: 'weponbox_test', seq: '10', c: drops } };
function normalize(data) {
  const result = validateAndNormalizeImportData(data, { existingPools: pools });
  expect(result.valid).toBe(true);
  return result.normalizedData;
}
const scope = rows => rows.map(row => ({ ...row, gameUid: 'test-uid', game_uid: 'test-uid', serverId: 'bilibili', serverScope: 'bilibili' }));

describe('kwer cross-format merge', () => {
  it('keeps guest conflicts separate from duplicates and preserves two official occurrences on replay', () => {
    const common = { gameUid: 'sample', serverScope: '1', poolId: pools[0].id, timestamp: '2026-01-01T00:00:00Z', rarity: 4, name: '重复武器' };
    const weak = { ...common, id: 'endgacha:old', seqId: 'endgacha:old', importFreeStatusKnown: false };
    const exact = { ...common, id: 'stored', seqId: '8', rarity: 5 };
    const file = [{ ...common, seqId: '10', isFree: true }, { ...common, seqId: '11', isFree: true },
      { ...common, seqId: '8', rarity: 6 }];
    const first = mergeImportedHistory(file, [weak, exact], pools);
    expect(first).toMatchObject({ existingCount: 1, conflicts: 1, added: [file[1]] });
    expect(first.history).toEqual([expect.objectContaining({ id: weak.id, seqId: '10', isFree: true, importFreeStatusKnown: true }), exact, file[1]]);
    const repeat = mergeImportedHistory(file, first.history, pools);
    expect(repeat).toMatchObject({ existingCount: 2, conflicts: 1, added: [], history: first.history });
    const next = { ...first.history[0], seqId: '12', seq_id: '12' };
    expect(mergeImportedHistory([next], first.history, pools).added).toEqual([next]);
  });

  it('keeps the original ten-pull multiplicity and merges TXT with JSON in either direction', async () => {
    const verified = normalize({ info: { export_app: 'endgacha', export_type: 'gacha', uid: 'test-uid', channel: 'bilibili', verify: 'fixture' }, data: batches });
    const txtPayload = await parseImportFileContent(`1769058181.296,测试申领,${drops.slice().reverse().map(item => item.join('-')).join('@')}`, { fileName: 'test.txt' });
    const txt = normalize(txtPayload);
    expect(txt.pools[0].id).toBe('weponbox_test');
    expect(verified.accounts[0]).toMatchObject({ serverId: 'bilibili', serverScope: 'bilibili', region: 'cn' });
    expect(filterImportedHistory(scope(verified.history), [], pools)).toHaveLength(10);
    expect(filterImportedHistory(scope(txt.history), scope(verified.history), pools)).toHaveLength(0);
    expect(filterImportedHistory(scope(verified.history), scope(txt.history), pools)).toHaveLength(0);
    expect(filterImportedHistory(scope(txt.history), scope(verified.history.slice(0, 5)), pools)).toHaveLength(5);
    const forwardTxt = scope(txt.history).map((row, index, all) => ({ ...all[all.length - index - 1],
      id: row.id, record_id: row.record_id, seqId: row.seqId, seq_id: row.seq_id }));
    const remainder = filterImportedHistory(forwardTxt, scope(txt.history.slice(0, 1)), pools);
    expect(remainder).toHaveLength(9);
    expect(remainder.every(row => row.name === '重复武器')).toBe(true);
    expect(filterImportedHistory([verified.history[0], verified.history[0]], [verified.history[0]], pools)).toEqual([]);
  });

  it('does not conflate accounts, servers, pools, free status, or separate batches', () => {
    const [base] = scope(normalize({ '1769058181.296': { ...batches['1769058181.296'], c: drops.map(drop => [...drop, 0]) } }).history);
    const synthetic = { ...base, id: 'endgacha:txt:0', seqId: 'endgacha:txt:0', seq_id: 'endgacha:txt:0' };
    for (const patch of [
      { gameUid: 'another', game_uid: 'another' }, { serverId: '2', serverScope: '2' },
      { poolId: 'another', pool_id: 'another' }, { isFree: true },
      { timestamp: '2026-01-23T00:00:00Z' },
    ]) expect(filterImportedHistory([{ ...synthetic, ...patch }], [base], pools)).toHaveLength(1);
  });

  it('matches legacy TXT fallback pool IDs by unique catalog name', () => {
    const [base] = scope(normalize(batches).history);
    const legacy = { ...base, poolId: 'endgacha_kwer_old', pool_id: 'endgacha_kwer_old', seqId: 'endgacha:old:0', seq_id: 'endgacha:old:0' };
    expect(filterImportedHistory([base], [legacy], [...pools, { id: 'endgacha_kwer_old', name: '测试申领' }])).toEqual([]);
  });

  it('matches TXT against saved official records without depending on a kwer record ID', async () => {
    const parsed = await parseImportFileContent(`1769058181.296,测试申领,${drops.map(item => item.join('-')).join('@')}`, { fileName: 'test.txt' });
    const incoming = scope(normalize(parsed).history);
    const official = scope(normalize(batches).history).map((row, i) => ({ ...row, id: String(i + 100), record_id: String(i + 100),
      batchId: 'official-batch', batch_id: 'official-batch', isFree: true, is_free: true, importFreeStatusKnown: undefined }));
    expect(filterImportedHistory(incoming, official, pools)).toEqual([]);
    expect(filterImportedHistory(incoming, official.slice(0, 5), pools)).toHaveLength(5);
    expect(filterImportedHistory(incoming, official.map(row => ({ ...row, serverScope: '2' })), pools)).toHaveLength(10);
    const gifts = official.map(row => ({ ...row, specialType: 'gift', special_type: 'gift' }));
    expect(filterImportedHistory(incoming, gifts, pools)).toHaveLength(10);
  });

  it('preserves explicit free status when exporting TXT and respects an explicit paid flag', async () => {
    const history = scope(normalize(batches).history).map(row => ({ ...row, isFree: true, is_free: true, importFreeStatusKnown: true }));
    const file = await buildExportContent('endgacha_kwer_top_plain_txt', { history, pools });
    const txt = scope(normalize(await parseImportFileContent(file.content, { fileName: 'test.txt' })).history);
    expect(txt.every(row => row.isFree)).toBe(true);
    expect(filterImportedHistory(txt, history, pools)).toEqual([]);
    const paid = scope(normalize(await parseImportFileContent('1769058181.296,测试申领,五星武器-4-0-0', { fileName: 'test.txt' })).history);
    expect(filterImportedHistory(paid, history, pools)).toHaveLength(1);
  });

  it('matches explicit flags and real sequences before an entry with an omitted TXT flag', async () => {
    const parsed = await parseImportFileContent('1769058181.296,测试申领,重复武器-3-0@重复武器-3-0-1', { fileName: 'test.txt' });
    const incoming = scope(normalize(parsed).history);
    expect(incoming.map(row => row.importFreeStatusKnown)).toEqual([false, true]);
    const [free, paid] = incoming.map((row, index) => ({ ...row, id: `official-${index}`, record_id: `official-${index}`,
      seqId: String(index + 1), seq_id: String(index + 1), batchId: 'official', batch_id: 'official',
      isFree: index === 0, is_free: index === 0, importFreeStatusKnown: undefined }));
    expect(filterImportedHistory(incoming, [free, paid], pools)).toEqual([]);
    const syntheticExisting = [free, paid].map((row, i) => ({ ...row, id: incoming[i].id, record_id: incoming[i].record_id,
      seqId: incoming[i].id, seq_id: incoming[i].id }));
    expect(filterImportedHistory(incoming, syntheticExisting, pools)).toEqual([]);
    expect(filterImportedHistory([incoming[0], free], [free, paid], pools)).toEqual([]);
    expect(filterImportedHistory([incoming[0], free], [free], pools)).toEqual([incoming[0]]);
    const differentSequence = { ...free, id: 'another', record_id: 'another', seqId: '100', seq_id: '100' };
    expect(filterImportedHistory([differentSequence], [free], pools)).toEqual([differentSequence]);
  });

  it('keeps synthetic TXT identities stable when the same batch is reordered', async () => {
    const timestamp = '1769058181.296';
    const parse = async items => scope(normalize(await parseImportFileContent(
      `${timestamp},测试申领,${items.join('@')}`, { fileName: 'test.txt' }
    )).history);
    const items = ['重复武器-3-0-0', '五星武器-4-0', '重复武器-3-0-0'];
    const original = await parse(items);
    const reordered = await parse([items[2], items[0], items[1]]);
    expect(new Set(original.map(row => row.seqId)).size).toBe(3);
    expect(reordered.map(row => row.seqId).sort()).toEqual(original.map(row => row.seqId).sort());
    expect(filterImportedHistory(reordered, original, pools)).toEqual([]);
    expect(filterImportedHistory([reordered[1], reordered[0]], [original[0]], pools)).toEqual([reordered[1]]);
  });
});
