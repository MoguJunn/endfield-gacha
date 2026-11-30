import { describe, expect, it } from 'vitest';
import { validateAkegfArchive } from '../akegf.js';
import { AKEGF_FORMAT } from '../akegfFormat.js';
import { buildExportContent } from '../dataExport.js';
import { validateAndNormalizeImportData } from '../dataImport.js';

const draw = { kind: 'draw', pool_id: 'beginner', gacha_ts: 1779999900123, item_name: '艾尔黛拉', rarity: 6 };
const archive = (...groups) => ({ info: { version: 'v1.1' }, endfield: groups });

describe('AKEGF v1.1', () => {
  it.each([
    [archive({ uid: '01', list: [] }, { uid: '01', region: 'cn', server_id: '1', list: [] }), '/endfield/1'],
    [archive({ uid: '01', region: 'global', list: [] }), '/server_id'],
    [archive({ uid: '01', list: [{ ...draw, gacha_ts: '1779999900123' }] }), '/gacha_ts'],
    [archive({ uid: '01', list: [{ kind: 'gift_weapon', seq_id_source: 'batch_end' }] }), '/seq_id'],
    [archive({ uid: '01', list: [{ ...draw, record_type: 'weapon', is_free: false }] }), '/is_free'],
    [archive({ uid: '01', list: Array(2).fill({ ...draw, record_type: 'char', seq_id: '90071992547409931' }) }), '/seq_id'],
  ])('rejects nonconforming fields or identities at the failing path', (data, path) => {
    expect(() => validateAkegfArchive(data)).toThrow(path);
  });

  it('blocks even a native-looking mixed archive from the persistent importer', () => {
    const data = { ...archive({ uid: '01', list: [draw] }), pools: [], history: [] };
    expect(validateAndNormalizeImportData(data)).toMatchObject({ valid: false, errors: [expect.stringContaining('AKEGF')] });
  });

  it('exports scoped history and keeps distinct kinds, optional fields and UID precision', async () => {
    const common = { game_uid: '000123', timestamp: '2026-05-28T00:00:00.123Z', seq_id: '90071992547409931' };
    const history = [
      { ...common, server_id: '1', pool_id: 'beginner', character_id: 'chr_test', item_name: '干员', rarity: 6, is_free: false },
      { ...common, server_id: '1', pool_id: 'reconstruction', item_name: '武器', rarity: 6, is_free: false },
      { ...common, server_id: '1', pool_id: 'reconstruction', item_name: '赠品', kind: 'gift_weapon', seq_id: '90071992547409932' },
      { ...common, server_id: '1', region: 'intl', pool_id: 'beginner', item_name: '国际服', rarity: 4, is_free: false, importFreeStatusKnown: false },
      { ...common, server_id: '1', channel_master_id: '2', pool_id: 'beginner', item_name: 'B服', rarity: 4 },
    ];
    const pools = [{ id: 'reconstruction', type: 'extra', extra_subtype: 'reconstruction', extra_rule_profile: 'reconstruction_weapon_v1' }];
    const { content } = await buildExportContent(AKEGF_FORMAT, { history, pools });
    const { endfield } = JSON.parse(content);
    expect(endfield.map(({ region, server_id, uid }) => [region, server_id, uid])).toEqual([
      ['cn', '1', '000123'], ['global', '1', '000123'], ['cn', 'bilibili', '000123'],
    ]);
    const [char, weapon, gift] = endfield[0].list;
    expect(char).toMatchObject({ kind: 'draw', is_free: false, record_type: 'char', gacha_ts: Date.parse(common.timestamp) });
    expect(weapon).toMatchObject({ kind: 'draw', record_type: 'weapon', seq_id: char.seq_id, gacha_ts: char.gacha_ts });
    expect(weapon).not.toHaveProperty('is_free');
    expect(gift).toMatchObject({ kind: 'gift_weapon', record_type: 'weapon' });
    expect(gift).not.toHaveProperty('rarity');
    expect(endfield[1].list[0]).not.toHaveProperty('is_free');
  });
});
