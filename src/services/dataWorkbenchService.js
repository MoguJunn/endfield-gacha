import { getSameOriginAuthHeaders, getSupabaseAccessToken } from './authFetchService.js';
import { fetchJsonWithTimeout } from './supabaseRequest.js';

const ENDPOINT = '/api/data-workbench';

export function normalizeWorkbenchRecord(record = {}) {
  return {
    ...record,
    id: record.id,
    entryId: record.entryId || record.entry_id || record.id,
    poolId: record.poolId ?? record.pool_id ?? '',
    values: record.values || {},
    timePrecision: record.timePrecision ?? record.time_precision ?? 'unknown',
    reviewState: record.reviewState ?? record.review_state ?? 'pending',
    revision: record.revision,
    updatedAt: record.updatedAt ?? record.updated_at,
  };
}

async function request(method, payload, query = '', { expectedOwnerId, signal } = {}) {
  signal?.throwIfAborted();
  const authOptions = {
    syncSiteSession: false,
    useSiteSessionCache: true,
    allowSiteSessionToken: false,
  };
  // 带账号校验的同源读取可沿用站内会话，服务端同时核对 expectedOwnerId。
  const token = method === 'GET' && expectedOwnerId
    ? await getSameOriginAuthHeaders({}, authOptions).then(result => result.accessToken).catch(() => null)
    : await getSupabaseAccessToken(authOptions).catch(() => null);
  signal?.throwIfAborted();
  const params = new URLSearchParams(query);
  if (expectedOwnerId) params.set('expectedOwnerId', expectedOwnerId);
  query = params.size ? `?${params}` : '';
  const { response, data } = await fetchJsonWithTimeout(`${ENDPOINT}${query}`, {
    method,
    credentials: 'same-origin',
    ...(signal ? { signal } : {}),
    headers: {
      Accept: 'application/json',
      ...(payload ? { 'Content-Type': 'application/json' } : {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    ...(payload ? { body: JSON.stringify(payload) } : {}),
  }, { label: 'data-workbench', retries: method === 'GET' ? 1 : 0 });
  if (!response.ok || data?.success === false) {
    const error = new Error(data?.error || `数据工作台请求失败 (${response.status})`);
    error.status = response.status;
    error.code = data?.code;
    error.issues = data?.issues || data?.preview?.issues || [];
    error.latest = data?.latest ? normalizeWorkbenchRecord(data.latest) : null;
    throw error;
  }
  return data;
}

export async function listWorkbenchEntries(scope, options) {
  const params = new URLSearchParams({ gameUid: scope.gameUid, serverScope: scope.serverScope });
  const data = await request('GET', null, `?${params}`, options);
  return (data?.entries || []).map(normalizeWorkbenchRecord);
}

export async function loadWorkbenchContext(scope, options) {
  const params = new URLSearchParams({ gameUid: scope.gameUid, serverScope: scope.serverScope, includeHistory: '1' });
  const data = await request('GET', null, `?${params}`, options);
  return { ...data, entries: (data.entries || []).map(normalizeWorkbenchRecord), history: data.history || [] };
}

export async function validateWorkbenchWorkspace(payload, options) {
  return request('POST', { ...payload, mode: 'pool-workspace', action: 'validate' }, '', options);
}

export async function previewWorkbenchEntries(payload) {
  const data = await request('POST', { ...payload, action: 'preview' });
  return data.preview;
}

export async function commitWorkbenchEntries(payload, options) {
  const data = await request('POST', { ...payload, action: 'commit' }, '', options);
  return data.result;
}

export async function getWorkbenchCommit(commitId) {
  const data = await request('GET', null, `?${new URLSearchParams({ commitId })}`);
  return data.result;
}

export async function updateWorkbenchEntry({ id, expectedRevision, entry }) {
  const data = await request('PATCH', { id, expectedRevision, entry });
  return normalizeWorkbenchRecord(data.entry);
}

export async function deleteWorkbenchEntry({ id, expectedRevision, reason }) {
  return request('DELETE', { id, expectedRevision, reason });
}

export async function listAccountDataRevisions() {
  const data = await request('GET', null, '?mode=revisions');
  if (!Array.isArray(data?.versions)) throw new Error('修改记录暂不可用，请刷新记录后重试。');
  return data;
}

export async function listAkegfArchives(options) {
  const data = await request('GET', null, 'mode=akegf-archives', options);
  return { archives: data.archives || [], signingConfigured: data.signingConfigured === true };
}

export async function saveAkegfArchive(archiveText, options) {
  const data = await request('POST', { archiveText }, 'mode=akegf-archives', options);
  return data.archive;
}

export async function readAkegfArchive(digest, options) {
  const data = await request('GET', null, new URLSearchParams({ mode: 'akegf-archives', digest }), options);
  return data.archiveText;
}

export async function deleteAkegfArchive(digest, options) {
  return request('DELETE', null, new URLSearchParams({ mode: 'akegf-archives', digest }), options);
}

export async function signSavedAkegfArchive(digest, options) {
  const data = await request('POST', {}, new URLSearchParams({ mode: 'akegf-archives', digest }), options);
  return data.archiveText;
}

export async function previewAccountDataRevert(targetId) {
  const data = await request('POST', { mode: 'revisions', action: 'preview-revert', targetId });
  return data.preview;
}

export async function revertAccountDataRevision({ targetId, token, requestId }) {
  const data = await request('POST', { mode: 'revisions', action: 'revert', targetId, token, requestId });
  return data.result;
}
