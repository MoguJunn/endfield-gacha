import React from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import MobileBannerDetail from '../MobileBannerDetail.jsx';
import { loadPublicStatistics } from '../../../services/scheduledStatisticsService.js';
import { fetchPublicApiJson } from '../../../services/publicResourceClient.js';

vi.mock('../../../i18n/index.js', async (importOriginal) => ({
  ...(await importOriginal()), useI18n: () => ({ locale: 'zh-CN', isEnglish: false }),
}));
vi.mock('../../../services/scheduledStatisticsService.js', () => ({ loadPublicStatistics: vi.fn() }));
vi.mock('../../../services/publicResourceClient.js', () => ({ fetchPublicApiJson: vi.fn() }));

const pool = { id: 'banner-p', name: '测试卡池', type: 'limited', up_character: '本期干员' };
const roster = (count = 1) => ({ data: { rosterCounts: { 'banner-p': count }, poolRosters: { 'banner-p': [
  { pool_id: 'banner-p', character_id: 'operator-a', is_up: true, characters: { id: 'operator-a', name: '本期干员', type: 'character', rarity: 6 } },
] } } });

beforeEach(() => {
  loadPublicStatistics.mockResolvedValue({ data: { pools: [pool] } });
  fetchPublicApiJson.mockResolvedValue(roster());
  HTMLDialogElement.prototype.showModal ??= function showModal() { this.setAttribute('open', ''); };
  HTMLDialogElement.prototype.close ??= function close() { this.removeAttribute('open'); };
});
afterEach(() => { cleanup(); vi.resetAllMocks(); });

it('opens the requested banner, links to its statistics and supports returning', async () => {
  const onClose = vi.fn();
  render(<MemoryRouter><MobileBannerDetail poolId="banner-p" onClose={onClose} /></MemoryRouter>);
  expect(await screen.findByText('测试卡池')).toBeVisible();
  expect(await screen.findByRole('listitem')).toHaveTextContent('本期干员');
  expect(screen.getByRole('link', { name: '查看该池全服统计' })).toHaveAttribute('href', '/m/stats?poolId=banner-p');
  fireEvent.click(screen.getByRole('button', { name: '返回' }));
  expect(onClose).toHaveBeenCalledOnce();
});

it('distinguishes an invalid roster response from a verified empty roster', async () => {
  fetchPublicApiJson.mockResolvedValueOnce(roster(2));
  render(<MemoryRouter><MobileBannerDetail poolId="banner-p" onClose={() => {}} /></MemoryRouter>);
  expect(await screen.findByRole('alert')).toHaveTextContent('名单读取失败');
  expect(screen.queryByText('公开目录确认未配置名单。')).toBeNull();
  fetchPublicApiJson.mockResolvedValueOnce({ data: { poolRosters: { 'banner-p': [] }, rosterCounts: { 'banner-p': 0 } } });
  fireEvent.click(screen.getByRole('button', { name: '重试' }));
  expect(await screen.findByText('公开目录确认未配置名单。')).toBeVisible();
});
