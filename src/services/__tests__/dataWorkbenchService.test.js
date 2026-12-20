import { beforeEach, expect, it, vi } from 'vitest';
import { getSameOriginAuthHeaders, getSupabaseAccessToken } from '../authFetchService.js';
import { fetchJsonWithTimeout } from '../supabaseRequest.js';
import { loadWorkbenchContext } from '../dataWorkbenchService.js';

vi.mock('../authFetchService.js', () => ({ getSameOriginAuthHeaders: vi.fn(), getSupabaseAccessToken: vi.fn() }));
vi.mock('../supabaseRequest.js', () => ({ fetchJsonWithTimeout: vi.fn() }));
const scope = { gameUid: '123', serverScope: '1' };
beforeEach(() => {
  vi.resetAllMocks();
  fetchJsonWithTimeout.mockResolvedValue({ response: { ok: true }, data: { entries: [], history: [] } });
});

it.each([null, 'native'])('checks the expected owner on a session or native account read (%s)', async token => {
  getSameOriginAuthHeaders.mockResolvedValue({ accessToken: token });
  await loadWorkbenchContext(scope, { expectedOwnerId: 'one' });
  expect(getSupabaseAccessToken).not.toHaveBeenCalled();
  const [path, init] = fetchJsonWithTimeout.mock.calls[0];
  expect(new URL(path, 'https://example.test').searchParams.get('expectedOwnerId')).toBe('one');
  expect(init.credentials).toBe('same-origin');
  expect(init.headers.Authorization).toBe(token ? `Bearer ${token}` : undefined);
});

it('does not start the old account read after cancellation during sign-in verification', async () => {
  const controller = new AbortController();
  getSameOriginAuthHeaders.mockResolvedValue({ accessToken: null });
  const read = loadWorkbenchContext(scope, { expectedOwnerId: 'old', signal: controller.signal });
  controller.abort();
  await expect(read).rejects.toMatchObject({ name: 'AbortError' });
  expect(fetchJsonWithTimeout).not.toHaveBeenCalled();
});
