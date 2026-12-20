import { afterEach, expect, it, vi } from 'vitest';
import { fetchJsonWithTimeout } from '../supabaseRequest.js';

afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });
const pending = (_, { signal }) => new Promise((_, reject) => {
  signal.addEventListener('abort', () => reject(signal.reason), { once: true });
});

it('stops pending requests on caller cancellation without a timeout or a retry', async () => {
  vi.stubGlobal('fetch', vi.fn(pending));
  const controller = new AbortController();
  const result = fetchJsonWithTimeout('/api/data-workbench', { signal: controller.signal }, { retries: 1 });
  controller.abort();
  await expect(result).rejects.toMatchObject({ name: 'AbortError' });
  expect(fetch).toHaveBeenCalledOnce();
  await expect(fetchJsonWithTimeout('/api/data-workbench', { signal: controller.signal })).rejects.toMatchObject({ name: 'AbortError' });
  expect(fetch).toHaveBeenCalledOnce();
});

it('retries genuine timeouts with a fresh signal for the current owner', async () => {
  vi.useFakeTimers();
  vi.stubGlobal('fetch', vi.fn().mockImplementationOnce(pending).mockResolvedValue({ json: async () => ({ success: true }) }));
  const controller = new AbortController();
  const result = fetchJsonWithTimeout('/api/data-workbench', { signal: controller.signal }, { retries: 1, timeoutMs: 50, retryDelayMs: 5 });
  await vi.advanceTimersByTimeAsync(60);
  await expect(result).resolves.toMatchObject({ data: { success: true } });
  expect(fetch).toHaveBeenCalledTimes(2);
  expect(controller.signal.aborted).toBe(false);
});
