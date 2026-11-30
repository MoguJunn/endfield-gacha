import { renderHook } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { useCurrentPoolGroupedHistory } from '../useCurrentPoolGroupedHistory.js';

const pull = (id, timestamp, extra = {}) => ({ id, poolId: 'pool', timestamp, rarity: 4, ...extra });

describe('详细日志分组与时间筛选', () => {
  it('十连只命中一条时保留原组大小和标识，追加早期页也不改标识', () => {
    const time = '2026-10-20T12:00:00Z';
    const batch = Array.from({ length: 10 }, (_, index) => pull(`r-${index}`, time, {
      seqId: String(index + 1), batchId: 'batch', rarity: index === 0 ? 6 : 4,
    }));
    const { result, rerender } = renderHook(({ rows, filters }) => useCurrentPoolGroupedHistory(rows, { filters }), {
      initialProps: { rows: batch, filters: {} },
    });
    const { groupKey, groupReference } = result.current.groupedHistory[0];
    rerender({ rows: [...batch, pull('older', '2026-10-19T12:00:00Z')], filters: { rarity: '6', pullMode: 'batch' } });
    expect(result.current.filteredGroupedHistory).toHaveLength(1);
    const [group] = result.current.filteredGroupedHistory;
    expect(group.map(row => row.id)).toEqual(['r-0']);
    expect(group.originalSize).toBe(10);
    expect(group.groupKey).toBe(groupKey);
    expect(group.groupReference).toBe(groupReference);
  });

  it('跨日手选结束分钟包含最后一毫秒，快捷结束时间保持精确', () => {
    const rows = [
      pull('prior-day', '2026-10-19T23:59:30Z'),
      pull('first', '2026-10-20T00:00:00Z'),
      pull('last', '2026-10-20T00:00:59.999Z'),
      pull('next', '2026-10-20T00:01:00Z'),
    ];
    const { result, rerender } = renderHook(filters => useCurrentPoolGroupedHistory(rows, { filters }), {
      initialProps: { dateFrom: '2026-10-19T23:59:00Z', dateTo: '2026-10-20T00:00:00Z' },
    });
    expect(result.current.filteredGroupedHistory.flat().map(row => row.id).sort()).toEqual(['first', 'last', 'prior-day']);
    rerender({ dateToExactMs: Date.parse('2026-10-20T00:00:30Z') });
    expect(result.current.filteredGroupedHistory.flat().map(row => row.id).sort()).toEqual(['first', 'prior-day']);
  });

  it('相同批次编号不会把不同旧区服的记录合为一组', () => {
    const time = '2026-10-20T12:00:00Z';
    const rows = ['cn', 'intl'].map(region => pull('same-id', time, { region, serverScope: 'legacy', batchId: 'same' }));
    const { result } = renderHook(() => useCurrentPoolGroupedHistory(rows));
    expect(result.current.groupedHistory).toHaveLength(2);
    expect(new Set(result.current.groupedHistory.map(group => group.groupKey)).size).toBe(2);
  });
});
