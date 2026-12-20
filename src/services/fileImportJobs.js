import { getSameOriginAuthHeaders } from './authFetchService.js';
import { fetchJsonWithTimeout } from './supabaseRequest.js';
import { isContributorDemoSessionActive } from '../dev/contributorDemoMode.js';
import { encodeFileImport } from '../../shared/fileImportJob.js';

export const FILE_JOB_EVENT = 'endfield:file-import-changed';
export const fileJobsEnabled = () =>
  import.meta.env?.VITE_FILE_IMPORT_JOBS === '1' && !isContributorDemoSessionActive();

function waitBeforeRetry(ms, signal) {
  signal?.throwIfAborted();
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', cancel);
      resolve();
    }, ms);
    function cancel() {
      clearTimeout(timer);
      reject(signal.reason);
    }
    signal?.addEventListener('abort', cancel, { once: true });
  });
}

// Only safe for requests with a stable server-side receipt or part number.
export async function retryFileRequest(send, signal) {
  for (let attempt = 0; ; attempt++) {
    signal?.throwIfAborted();
    try {
      // eslint-disable-next-line no-await-in-loop -- never overlap writes for a batch
      return await send();
    } catch (error) {
      signal?.throwIfAborted();
      if (attempt >= 2 || !['account_gacha_timeout', 'CLIENT_TIMEOUT'].includes(error.code)) throw error;
      // eslint-disable-next-line no-await-in-loop -- bounded backoff
      await waitBeforeRetry(1000 * 2 ** attempt, signal);
    }
  }
}

async function request(ownerId, signal, body) {
  signal?.throwIfAborted();
  if (!ownerId || isContributorDemoSessionActive()) throw new Error('需要登录后才能读取导入任务');
  const params = new URLSearchParams({ mode: 'file-import' });
  const { headers } = await getSameOriginAuthHeaders(
    { 'Content-Type': 'application/json' },
    {
      syncSiteSession: false,
      useSiteSessionCache: true,
      allowSiteSessionToken: false,
    }
  );
  if (!body) params.set('expectedOwnerId', ownerId);
  signal?.throwIfAborted();
  const { response, data } = await fetchJsonWithTimeout(
    `/api/account-gacha-data?${params}`,
    {
      method: body ? 'POST' : 'GET',
      headers,
      credentials: 'same-origin',
      cache: 'no-store',
      signal,
      ...(body ? { body: JSON.stringify({ ...body, expectedOwnerId: ownerId }) } : {}),
    },
    { label: 'file-import', retries: 0, timeoutMs: 30000 }
  );
  if (!response.ok || data?.success !== true)
    throw Object.assign(new Error(data?.error || '未能确认导入任务，请稍后重试'), { code: data?.code });
  return data;
}

export async function listFileImports(ownerId, signal) {
  const { jobs } = await request(ownerId, signal);
  if (!Array.isArray(jobs)) throw new Error('无法读取导入状态');
  return jobs;
}

export async function cancelPartialUpload(ownerId, uploadId, signal) {
  await request(ownerId, signal, { action: 'cancelUpload', uploadId });
  window.dispatchEvent(new Event(FILE_JOB_EVENT));
}

export async function enqueueFileImport(data, { ownerId, uploadId, signal, onProgress }) {
  const parts = encodeFileImport(data);
  if (!parts) throw new Error('文件超出后台导入上限，请按游戏账号或卡池拆分后重试。');
  let state;
  try {
    onProgress(0, parts.length);
    for (let part = 0; part < parts.length; part++) {
      const body = {
        action: 'stage',
        uploadId,
        part,
        count: parts.length,
        total: data.history.length,
        supplements: data.workbenchEntries?.length || 0,
        payload: parts[part],
      };
      // eslint-disable-next-line no-await-in-loop -- a job becomes runnable only after its last part
      const response = await retryFileRequest(() => request(ownerId, signal, body), signal);
      state = response.state;
      if (['failed', 'conflict', 'cancelled'].includes(state))
        throw new Error('该任务已经结束，请核对结果后重新选择文件。');
      signal.throwIfAborted();
      onProgress(part + 1, parts.length);
    }
    if (!['queued', 'running', 'retry', 'completed'].includes(state))
      throw new Error('服务器还没有确认文件完整，请保留预览重试。');
    return state;
  } finally {
    if (!signal.aborted) window.dispatchEvent(new Event(FILE_JOB_EVENT));
  }
}
