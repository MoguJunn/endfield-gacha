import { describe, expect, it } from 'vitest';
import { formatVisiblePoolRecord, mergePoolCollections } from '../poolReadService.js';
import { getActiveHomeCountdownPools } from '../../utils/poolTimeUtils.js';

describe('poolReadService public fallback contract', () => {
  it('does not restore creator identity fields from direct Supabase records', () => {
    const pool = formatVisiblePoolRecord({
      pool_id: 'pool-1',
      name: 'Pool',
      type: 'limited',
      user_id: 'private-user',
      creator_username: 'private-name',
      creator_role: 'super_admin',
      banner_url: 'https://127.0.0.1/private.png',
    });

    expect(pool).toMatchObject({ id: 'pool-1', name: 'Pool', banner_url: null });
    expect(pool).not.toHaveProperty('user_id');
    expect(pool).not.toHaveProperty('creator_username');
    expect(pool).not.toHaveProperty('creator_role');
  });

  it('replaces cached manual previews when the official character and weapon pools arrive', () => {
    const character = { id: 'special_1_6_2', name: '烟火邀星河', type: 'limited', up_character: '明河', start_time: '2026-11-05T04:00:00Z' };
    const weapon = { id: 'weaponbox_1_6_2', name: '月映申领', type: 'weapon', up_character: '唤月', start_time: character.start_time };
    const preview = { ...character, id: 'special_manual_limited_pool_us8t52_20261105_14pdl0', name: '烟火邀星河（前瞻）', start_time: '2026-11-05T12:00:00+08:00' };
    const weaponPreview = { ...weapon, id: 'weaponbox_manual_weapon_pool_1bv5uc_20261105_1nb5dl' };
    const result = mergePoolCollections([character, weapon], [preview, weaponPreview]);
    expect(result.map(pool => pool.id)).toEqual(['special_1_6_2', 'weaponbox_1_6_2']);
    expect(mergePoolCollections([preview, weaponPreview], [character, weapon])).toEqual(result);
  });

  it('旧首页快照与正式目录混用时只展示一次洛茜，武器池独立保留', () => {
    const times = { start_time: '2026-12-16T04:00:00Z', end_time: '2027-01-06T22:00:00Z' };
    const ceobe = { ...times, start_time: '2026-11-25T04:00:00Z', end_time: '2026-12-23T03:59:00Z',
      id: 'special_1_7_1', type: 'limited', name: '锻砧、行囊与蜜糖', up_character: '小刻' };
    const character = { ...times, id: 'rerun_chr_wulfa', type: 'extra', name: '绯红瑰宝', up_character: '洛茜',
      extra_subtype: 'reconstruction', extra_rule_profile: 'reconstruction_character_v1', extra_series_phase: 2 };
    const weapon = { ...times, id: 'rerun_wpn_wulfa', type: 'extra', name: '赤獠申领', up_character: '狼之绯',
      extra_subtype: 'reconstruction_claim', extra_rule_profile: 'reconstruction_weapon_v1', extra_series_phase: 1 };
    const cached = [ceobe,
      { ...character, id: 'joint_manual_extra_pool_104dzt_20261216_re1zei', name: '绯红瑰宝（前瞻）', start_time: '2026-12-16T12:00:00+08:00' },
      { ...weapon, id: 'joint_manual_extra_pool_1g3vrj_20261216_1gs6xr', name: '赤獠申领（前瞻）', extra_subtype: 'reconstruction' },
    ];
    const current = [ceobe, character, weapon];
    const result = mergePoolCollections(cached, current);
    expect(result).toEqual([character, weapon, ceobe]);
    expect(mergePoolCollections(current, cached)).toEqual(result);
    const home = getActiveHomeCountdownPools(result, new Date('2026-12-19T00:00:00+08:00'));
    expect(home.map(pool => pool.id)).toEqual([ceobe.id, character.id]);
  });

  it('同目标同开池时间也要区分重构寻访、重构申领和其他附加池', () => {
    const common = { type: 'extra', up_character: '同名', start_time: '2026-12-16T04:00:00Z' };
    const character = { ...common, id: 'rerun_chr_wulfa', extra_subtype: 'reconstruction' };
    const weapon = { ...common, id: 'rerun_wpn_wulfa', extra_subtype: 'reconstruction_claim' };
    const preview = { ...character, id: 'joint_manual_extra_character' };
    const other = { ...common, id: 'joint_manual_extra_other', extra_subtype: 'special' };
    const later = { ...preview, id: 'joint_manual_extra_later', start_time: '2027-01-07T04:00:00Z' };
    expect(mergePoolCollections([weapon], [preview, other])).toHaveLength(3);
    expect(mergePoolCollections([character, weapon], [preview, other, later]).map(pool => pool.id).sort())
      .toEqual([character.id, weapon.id, other.id, later.id].sort());
    expect(mergePoolCollections([character, { ...character, id: 'rerun_chr_another' }], [preview])).toHaveLength(3);
  });

  it('keeps custom pools and different runs, and does not guess between ambiguous official matches', () => {
    const pool = { id: 'special_1_6_2', type: 'limited', up_character: '明河', start_time: '2026-11-05T04:00:00Z' };
    const preview = { ...pool, id: 'special_manual_preview' };
    const custom = { ...pool, id: 'pool_custom_minghe' };
    const rerun = { ...preview, id: 'special_manual_rerun', start_time: '2027-01-01T04:00:00Z' };
    expect(mergePoolCollections([pool], [custom, rerun, preview]).map(row => row.id)).toEqual(expect.arrayContaining([pool.id, custom.id, rerun.id]));
    expect(mergePoolCollections([pool, { ...pool, id: 'special_other' }], [preview])).toHaveLength(3);
    expect(mergePoolCollections([pool], [{ ...preview, start_time: null }])).toHaveLength(2);
  });
});
