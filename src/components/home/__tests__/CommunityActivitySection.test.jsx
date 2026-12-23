import React from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import CommunityActivitySection from '../CommunityActivitySection.jsx';
import { ACTIVE_VERSION_PREVIEW } from '../../../constants/versionPreview.js';

vi.mock('../../../i18n/index.js', () => ({ useI18n: () => ({ isEnglish: false }) }));
vi.mock('../CommunityActivityPanel.jsx', () => ({ default: () => <div>社区内容</div> }));
vi.mock('../VersionBriefingCard.jsx', () => ({ default: () => <div>新版本导览</div> }));

describe('community special program and briefing lifecycle', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { cleanup(); vi.useRealTimers(); });

  it('counts down to the anniversary program at 19:30 Beijing time and restores the briefing at midnight', () => {
    vi.setSystemTime(new Date('2026-12-29T11:29:59.500Z'));
    render(<CommunityActivitySection />);
    expect(screen.getByRole('button', { name: '第2页：前瞻' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('timer')).toHaveTextContent('00天00时00分01秒');
    const article = screen.getByRole('article', { name: '周年庆典 & 2.0 全面革新版本前瞻特别节目' });
    expect(screen.getByRole('heading', { name: ACTIVE_VERSION_PREVIEW.title })).toBeInTheDocument();
    expect(article).toHaveTextContent('周年庆典');
    expect(screen.getByText('2.0 全面革新版本前瞻')).toBeInTheDocument();
    expect(screen.getByText('全面革新版本')).toHaveTextContent('2.0全面革新版本');
    expect(screen.queryByRole('img')).not.toBeInTheDocument();
    expect(article.querySelector('time')).toHaveAttribute('datetime', '2026-12-29T19:30:00+08:00');
    expect(screen.getByText('12.29')).toBeInTheDocument();
    expect(screen.getByText('19:30')).toBeInTheDocument();
    expect(screen.queryByText('新版本导览')).not.toBeInTheDocument();
    act(() => { vi.advanceTimersByTime(1000); });
    expect(screen.queryByRole('timer')).not.toBeInTheDocument();
    expect(screen.getByText('已到播出时间')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'B站直播间' })).toHaveAttribute('href', ACTIVE_VERSION_PREVIEW.liveUrl);
    expect(screen.queryByText('距离开播')).not.toBeInTheDocument();
    vi.setSystemTime(new Date('2026-12-29T23:59:58+08:00'));
    act(() => { vi.advanceTimersByTime(1000); });
    expect(screen.getByRole('link', { name: 'B站直播间' })).toBeInTheDocument();
    expect(screen.queryByText('新版本导览')).not.toBeInTheDocument();
    act(() => { vi.advanceTimersByTime(1000); });
    expect(article).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '第2页：前瞻' })).not.toBeInTheDocument();
    expect(screen.getByText('新版本导览')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '第2页：导览' })).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(screen.getByRole('button', { name: '第1页：社区' }));
    expect(screen.getByText('社区内容')).toBeInTheDocument();
  });

  it('keeps briefing after version release and hides it during the next announced program window', () => {
    vi.setSystemTime(new Date('2026-11-01T00:00:00+08:00'));
    const preview = { ...ACTIVE_VERSION_PREVIEW, title: '后续前瞻', startsAt: '2026-11-01T00:00:03+08:00',
      announcedAt: '2026-11-01T00:00:02+08:00', endsAt: '2026-11-01T00:00:04+08:00' };
    render(<CommunityActivitySection preview={preview} />);
    expect(screen.getByText('新版本导览')).toBeInTheDocument();
    act(() => { vi.advanceTimersByTime(2000); });
    expect(screen.getByRole('button', { name: '第2页：前瞻' })).toBeInTheDocument();
    expect(screen.getByRole('article', { name: '后续前瞻' })).toBeInTheDocument();
    expect(screen.queryByText('新版本导览')).not.toBeInTheDocument();
    act(() => { vi.advanceTimersByTime(2000); });
    expect(screen.getByText('新版本导览')).toBeInTheDocument();
  });

  it('keeps the giveaway default and the new preview in the existing third page', () => {
    vi.setSystemTime(new Date('2026-11-16T14:00:00+08:00'));
    render(<CommunityActivitySection />);
    expect(screen.getByRole('button', { name: '第1页：抽奖' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('link', { name: '参与卫戍协议规程特别抽奖' })).toHaveAttribute('href', '/lottery');
    expect(screen.getByText('全能开发者主题包')).toBeInTheDocument();
    expect(screen.getByText('Neptune')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '第2页：社区' }));
    expect(screen.getByText('社区内容')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '第3页：前瞻' }));
    expect(screen.getByRole('article', { name: ACTIVE_VERSION_PREVIEW.title })).toBeInTheDocument();
    expect(screen.getByRole('timer')).toHaveTextContent('43天05时30分00秒');
  });

  it('stops promoting participation when the giveaway deadline passes', () => {
    vi.setSystemTime(new Date('2026-11-21T10:59:59+08:00'));
    render(<CommunityActivitySection />);
    expect(screen.getByRole('link', { name: '参与卫戍协议规程特别抽奖' })).toBeInTheDocument();
    expect(screen.getByText('至 11.21 10:59:59 · 北京时间')).toBeInTheDocument();
    act(() => { vi.advanceTimersByTime(1000); });
    expect(screen.queryByRole('button', { name: '第1页：抽奖' })).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: '参与卫戍协议规程特别抽奖' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: '第2页：前瞻' })).toHaveAttribute('aria-pressed', 'true');
  });
});
