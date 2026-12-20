// @vitest-environment jsdom
import React from 'react';
import { MemoryRouter } from 'react-router-dom';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { useAuthStore } from '../../../stores/index.js';
import { fetchJsonWithTimeout } from '../../../services/supabaseRequest.js';
import { enqueueFileImport, FILE_JOB_EVENT, retryFileRequest } from '../../../services/fileImportJobs.js';
import FileImportStatus from '../components/FileImportStatus.jsx';

vi.mock('../../../i18n/index.js', () => ({ useI18n: () => ({ locale: 'zh-CN' }) }));
vi.mock('../../../services/authFetchService.js', () => ({ getSameOriginAuthHeaders: async () => ({ headers: {} }) }));
vi.mock('../../../services/supabaseRequest.js', async (original) => ({
  ...(await original()),
  fetchJsonWithTimeout: vi.fn(),
}));
const user = { id: 'owner' };
const task = { state: 'retry', upload_id: 'upload', inserted: 400, existing: 1500, total: 2393 };
const reply = (data) => ({ response: { ok: true }, data: { success: true, ...data } });
const view = (owner, refresh) => (
  <MemoryRouter initialEntries={['/m/data-workbench']}>
    <FileImportStatus user={owner} refreshPersonalData={refresh} />
  </MemoryRouter>
);

beforeEach(() => {
  vi.stubEnv('VITE_FILE_IMPORT_JOBS', '1');
  useAuthStore.setState({ user });
  localStorage.clear();
  fetchJsonWithTimeout.mockReset();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

it('displays the real committed progress on re-entry and refreshes once on completion', async () => {
  const refresh = vi.fn().mockResolvedValue({ ok: true });
  fetchJsonWithTimeout
    .mockResolvedValueOnce(reply({ jobs: [task] }))
    .mockResolvedValue(reply({ jobs: [{ ...task, state: 'completed', inserted: 893 }] }));
  const result = render(view(user, refresh));
  expect(await screen.findByRole('status')).toHaveTextContent('1900/2393');
  expect(refresh).not.toHaveBeenCalled();
  act(() => window.dispatchEvent(new Event(FILE_JOB_EVENT)));
  await waitFor(() => expect(refresh).toHaveBeenCalledWith(user, { kind: 'mutation', reason: 'file_import_complete' }));
  expect(screen.getByRole('status')).toHaveTextContent('新增 893 条，已有 1500 条');
  result.unmount();
  render(view(user, refresh));
  await screen.findByRole('status');
  expect(refresh).toHaveBeenCalledTimes(1);
});

it('does not show another owner’s late result or refresh the wrong account', async () => {
  const refresh = vi.fn();
  let finish;
  fetchJsonWithTimeout
    .mockReturnValueOnce(
      new Promise((resolve) => {
        finish = resolve;
      })
    )
    .mockResolvedValue(reply({ jobs: [] }));
  const result = render(view(user, refresh));
  await waitFor(() => expect(fetchJsonWithTimeout).toHaveBeenCalledTimes(1));
  const other = { id: 'other' };
  act(() => useAuthStore.setState({ user: other }));
  result.rerender(view(other, refresh));
  await act(async () => finish(reply({ jobs: [{ ...task, state: 'completed' }] })));
  expect(fetchJsonWithTimeout.mock.calls[0][1].signal.aborted).toBe(true);
  expect(screen.queryByRole('status')).toBeNull();
  expect(refresh).not.toHaveBeenCalled();
});

it('reuses the exact part after a timeout, never marks an upload as a saved record', async () => {
  vi.useFakeTimers();
  fetchJsonWithTimeout
    .mockResolvedValueOnce({ response: { ok: false }, data: { code: 'account_gacha_timeout' } })
    .mockResolvedValue(reply({ state: 'queued' }));
  const onProgress = vi.fn();
  const upload = enqueueFileImport(
    { pools: [], history: [{ id: 'one' }] },
    { ownerId: 'owner', uploadId: 'upload', signal: new AbortController().signal, onProgress }
  );
  await vi.runAllTimersAsync();
  expect(await upload).toBe('queued');
  expect(onProgress.mock.calls).toEqual([
    [0, 1],
    [1, 1],
  ]);
  const bodies = fetchJsonWithTimeout.mock.calls.map(([, request]) => JSON.parse(request.body));
  expect(bodies[0]).toEqual(bodies[1]);
  expect(bodies[0]).toMatchObject({ action: 'stage', expectedOwnerId: 'owner', part: 0, uploadId: 'upload' });
});

it('limits retries and respects explicit cancellation and permanent errors', async () => {
  vi.useFakeTimers();
  const controller = new AbortController();
  const busy = vi.fn().mockRejectedValue({ code: 'account_gacha_timeout' });
  const stopped = expect(retryFileRequest(busy, controller.signal)).rejects.toMatchObject({
    code: 'account_gacha_timeout',
  });
  await vi.runAllTimersAsync();
  await stopped;
  expect(busy).toHaveBeenCalledTimes(3);
  const next = expect(retryFileRequest(busy, controller.signal)).rejects.toMatchObject({ name: 'AbortError' });
  await vi.advanceTimersByTimeAsync(50);
  controller.abort();
  await next;
  expect(busy).toHaveBeenCalledTimes(4);
  const conflict = vi.fn().mockRejectedValue({ code: 'file_import_batch_changed' });
  await expect(retryFileRequest(conflict)).rejects.toMatchObject({ code: 'file_import_batch_changed' });
  expect(conflict).toHaveBeenCalledTimes(1);
});
