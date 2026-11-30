import { fetchPublicApiJson } from './publicResourceClient.js';

const HOUR_MS = 60 * 60 * 1000;

export async function loadPublicAnnouncements(cutoffIso, limit = 10) {
  const response = await fetchPublicApiJson('/api/announcements', {
    params: {
      cutoffIso: new Date(Math.floor(Date.parse(cutoffIso) / HOUR_MS) * HOUR_MS).toISOString(),
      limit: String(limit),
    },
    label: 'load announcements api',
    timeoutMs: 15000,
    retries: 0,
    memoryTtlMs: 15000,
    usePublicApiInDev: true,
  });
  return response?.data || null;
}

export function getRecentGameAnnouncementCutoffIso(now = Date.now()) {
  return new Date(now - 7 * 24 * HOUR_MS).toISOString();
}

export function isLegacyPlaceholderAnnouncement(record) {
  return String(record?.id ?? '').trim() === '1' && String(record?.title ?? '').trim() === '欢迎使用抽卡分析器';
}

export function normalizeSiteAnnouncementRecords(records = []) {
  return (Array.isArray(records) ? records : [])
    .filter(record => record && record.is_active !== false && !isLegacyPlaceholderAnnouncement(record))
    .sort((left, right) => (Number(right.priority) || 0) - (Number(left.priority) || 0)
      || new Date(right.updated_at || right.created_at || 0) - new Date(left.updated_at || left.created_at || 0));
}

export function sameSiteAnnouncementRevisions(left = [], right = []) {
  return left.length === right.length && left.every((record, index) => (
    record.id === right[index].id
    && (record.updated_at || record.created_at || record.version) === (right[index].updated_at || right[index].created_at || right[index].version)
  ));
}
