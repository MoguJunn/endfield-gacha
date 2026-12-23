import { SPRING_PREVIEW_CN_LIVE_URL as OFFICIAL_CN_LIVE_URL } from './community.js';

const versionNumber = '2.0';
const versionLabel = '全面革新版本';
const versionLabelEn = 'Version Preview';

// The program listing gives the broadcast time in UTC+8, not a release date.
export const ACTIVE_VERSION_PREVIEW = Object.freeze({
  versionNumber,
  versionLabel,
  versionLabelEn,
  title: `周年庆典 & ${versionNumber} ${versionLabel}前瞻特别节目`,
  titleEn: `1st Anniversary & ${versionNumber} ${versionLabelEn} Special Program`,
  startsAt: '2026-12-29T19:30:00+08:00',
  // Local display cutoff only. No official end time has been announced.
  endsAt: '2026-12-30T00:00:00+08:00',
  liveUrl: OFFICIAL_CN_LIVE_URL,
});

export const VERSION_BRIEFING_URL = 'https://endfield.hypergryph.com/version_briefing/latest?source_from=official';

export const VERSION_8_BRIEFING = Object.freeze({
  url: 'https://endfield.hypergryph.com/version_briefing/latest?source_from=bilibili',
  imageUrl: 'https://i0.hdslb.com/bfs/new_dyn/411083e4dc1913d5b5217efcf16f91101265652806.png',
  announcement: Object.freeze({
    source_id: '5970',
    source_url: 'https://endfield.hypergryph.com/news/5970',
    title: '「穿越甚大蘑境与你相逢」新版本导览 浏览领嵌晶玉',
    published_at: '2026-11-21T12:00:00Z',
  }),
});

// An optional announcedAt keeps scheduled announcements hidden until publication.
export function isVersionPreviewActive(now = Date.now(), preview = ACTIVE_VERSION_PREVIEW) {
  if (!preview) return false;
  const announcedAt = preview.announcedAt ? new Date(preview.announcedAt).getTime() : -Infinity;
  const endsAt = new Date(preview.endsAt).getTime();
  return now >= announcedAt && now < endsAt;
}
