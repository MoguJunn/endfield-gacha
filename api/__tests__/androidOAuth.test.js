// @vitest-environment node

import { createHash, createHmac } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import router from '../router.js';
import {
  createOrLinkOAuthUserAndSession,
  linkOAuthIdentityToSiteSession,
  loadSiteSession,
} from '../_lib/siteSession.js';
import { exchangeOAuthCode, fetchOAuthProfile } from '../_lib/oauthProviders.js';
import { resolveBearerRequestUser } from '../_lib/siteAuth.js';

const { admin } = vi.hoisted(() => ({
  admin: { from: vi.fn(), rpc: vi.fn(), auth: { admin: { getUserById: vi.fn() } } },
}));

vi.mock('../_lib/authAdmin.js', async (importOriginal) => ({
  ...await importOriginal(),
  getSupabaseAdminClient: () => admin,
}));

vi.mock('../_lib/oauthProviders.js', async (importOriginal) => ({
  ...await importOriginal(),
  exchangeOAuthCode: vi.fn(),
  fetchOAuthProfile: vi.fn(),
}));

vi.mock('../_lib/siteSession.js', async (importOriginal) => ({
  ...await importOriginal(),
  createOrLinkOAuthUserAndSession: vi.fn(),
  linkOAuthIdentityToSiteSession: vi.fn(),
  loadSiteSession: vi.fn(),
}));

vi.mock('../_lib/siteAuth.js', () => ({ resolveBearerRequestUser: vi.fn() }));

const HOST = 'ef-gacha.mogujun.icu';
const ORIGIN = `https://${HOST}`;
const PREFIX = '/api/auth/android';
const PROVIDER_CALLBACK = '/api/auth/oauth/github/callback';
const APP_STATE = 'app-generated-state-1234';
const VERIFIER = 'v'.repeat(43);
const CHALLENGE = createHash('sha256').update(VERIFIER).digest('base64url');
const USER_ID = '3eed5f6f-5fad-40cc-9946-443d8d0eabed';
const SESSION_ID = '05a62216-0a85-48e0-8a41-417a7661c4bd';
const testEnv = {
  APP_URL: ORIGIN,
  APP_SESSION_SECRET: 'fake-test-only-site-secret',
  SUPABASE_JWT_SECRET: 'fake-test-only-jwt-secret',
  APP_SESSION_COMPAT_JWT_ENABLED: 'true',
  OAUTH_STATE_SECRET: 'fake-test-only-state-secret',
  AUTH_IDENTITY_HASH_KEY_CURRENT: 'fake-test-only-identity-hash-key-v2',
  AUTH_IDENTITY_HASH_KEY_PREVIOUS: '',
  AUTH_OAUTH_GITHUB_ENABLED: 'true',
  AUTH_OAUTH_GITHUB_BRIDGE_ENABLED: 'true',
  AUTH_OAUTH_GITHUB_CLIENT_ID: 'fake-test-client-id',
  AUTH_OAUTH_GITHUB_CLIENT_SECRET: 'fake-test-client-secret',
  AUTH_OAUTH_GITHUB_REDIRECT_URI: '',
  AUTH_OAUTH_LINUXDO_ENABLED: 'false',
  AUTH_OAUTH_QQ_ENABLED: 'false',
};

function memoryTable(rows) {
  let action = 'select';
  let payload;
  const predicates = [];
  const execute = () => {
    if (action === 'insert') {
      const row = { created_at: new Date().toISOString(), launch_hash: null, exchange_hash: null, ...payload };
      rows.push(row);
      return { data: [row], error: null };
    }
    const matches = rows.filter((row) => predicates.every((predicate) => predicate(row)));
    if (action === 'update') for (const row of matches) Object.assign(row, payload);
    if (action === 'delete') for (const row of matches) rows.splice(rows.indexOf(row), 1);
    return { data: [...matches], error: null };
  };
  const query = {
    select: () => query,
    delete: () => { action = 'delete'; return query; },
    insert: (row) => { action = 'insert'; payload = row; return query; },
    update: (row) => { action = 'update'; payload = row; return query; },
    eq: (key, value) => { predicates.push((row) => row[key] === value); return query; },
    is: (key, value) => { predicates.push((row) => row[key] === value); return query; },
    gt: (key, value) => { predicates.push((row) => row[key] > value); return query; },
    lte: (key, value) => { predicates.push((row) => row[key] <= value); return query; },
    maybeSingle: async () => ({ data: execute().data[0] || null, error: null }),
    single: async () => ({ data: execute().data[0] || null, error: null }),
    then: (resolve) => resolve(execute()),
  };
  return query;
}

let requester = 0;
let flows;
let transactions;

async function request(path, { body, headers = {} } = {}) {
  const response = {
    headers: {},
    setHeader(key, value) { this.headers[key] = value; },
    getHeader(key) { return this.headers[key]; },
    status(status) { this.statusCode = status; return this; },
    json(data) { this.body = data; return this; },
    end(data) { this.body = data; return this; },
  };
  await router({
    url: path,
    method: body ? 'POST' : 'GET',
    body,
    headers: { host: HOST, 'x-forwarded-proto': 'https', 'x-forwarded-for': `192.0.2.${requester}`, ...headers },
  }, response);
  return response;
}

async function launch(intent = 'login') {
  const start = await request(`${PREFIX}/start`, {
    body: { provider: 'github', intent, state: APP_STATE, codeChallenge: CHALLENGE },
    headers: intent === 'link' ? { authorization: 'Bearer app-test-token' } : {},
  });
  expect(start.statusCode).toBe(200);
  const url = new URL(start.body.data.url);
  expect(url.origin).toBe(ORIGIN);
  const opened = await request(url.pathname + url.search);
  expect(opened.statusCode).toBe(302);
  const providerURL = new URL(opened.headers.Location);
  const cookie = opened.headers['Set-Cookie'];
  expect(cookie).toContain('HttpOnly');
  expect(cookie).toContain('SameSite=Lax');
  expect(cookie).toContain('Secure');
  expect(providerURL.searchParams.get('redirect_uri')).toBe(ORIGIN + PROVIDER_CALLBACK);
  expect(providerURL.searchParams.get('code_challenge')).not.toBe(CHALLENGE);
  expect(providerURL.searchParams.get('state')).not.toBe(APP_STATE);
  return { url, providerState: providerURL.searchParams.get('state'), cookie: cookie.split(';')[0] };
}

const makeProviderCallback = (state, path = PROVIDER_CALLBACK) =>
  `${path}?${new URLSearchParams({ state, code: 'provider-authorization-code' })}`;

async function completeProvider(flow, cookie = flow.cookie) {
  const response = await request(makeProviderCallback(flow.providerState), { headers: { cookie } });
  expect(response.statusCode).toBe(302);
  const url = new URL(response.headers.Location);
  expect(url.origin + url.pathname).toBe(`${ORIGIN}/auth/android/callback`);
  expect(url.searchParams.get('state')).toBe(APP_STATE);
  expect(url.searchParams.has('accessToken')).toBe(false);
  expect(url.searchParams.has('refreshToken')).toBe(false);
  return url.searchParams;
}

const exchange = (code, state = APP_STATE, codeVerifier = VERIFIER) =>
  request(`${PREFIX}/exchange`, { body: { code, state, codeVerifier } });

beforeEach(() => {
  requester += 1;
  vi.clearAllMocks();
  for (const [key, value] of Object.entries(testEnv)) vi.stubEnv(key, value);
  flows = [];
  transactions = [];
  admin.from.mockImplementation((table) => {
    if (table === 'app_android_oauth_flows') return memoryTable(flows);
    if (table === 'app_oauth_transactions') return memoryTable(transactions);
    throw new Error(`Unexpected test table ${table}`);
  });
  admin.rpc.mockResolvedValue({ data: true, error: null });
  exchangeOAuthCode.mockResolvedValue({ ok: true, accessToken: 'provider-access-token' });
  fetchOAuthProfile.mockResolvedValue({ ok: true, profile: { provider: 'github', subject: 'provider-subject' } });
  loadSiteSession.mockResolvedValue({ ok: true, authenticated: false });
  resolveBearerRequestUser.mockImplementation((req) => Promise.resolve(req.headers.authorization
    ? { ok: true, user: { id: USER_ID }, bearerTokenKind: 'site_session_compat', verifiedSiteSessionId: SESSION_ID }
    : { ok: false, code: 'missing_access_token', status: 401 }));
  createOrLinkOAuthUserAndSession.mockResolvedValue({
    ok: true,
    user: { id: USER_ID, email: null },
    refreshToken: 'r'.repeat(43),
    session: { compat_session_binding: SESSION_ID, expires_at: new Date(Date.now() + 30_000).toISOString() },
  });
  linkOAuthIdentityToSiteSession.mockResolvedValue({ ok: true, user: { id: USER_ID, email: null } });
});

afterEach(() => vi.unstubAllEnvs());

describe('Android OAuth routes', () => {
  it('lists only configured providers with canonical HTTPS callbacks', async () => {
    expect((await request(`${PREFIX}/providers`)).body.data.providers).toEqual(['github']);
    vi.stubEnv('AUTH_OAUTH_GITHUB_REDIRECT_URI', 'https://elsewhere.example/callback');
    expect((await request(`${PREFIX}/providers`)).body.data.providers).toEqual([]);
  });

  it('issues a session after browser binding, challenge validation and one atomic exchange', async () => {
    const flow = await launch();
    expect((await request(flow.url.pathname + flow.url.search)).statusCode).toBe(400);
    expect((await request(makeProviderCallback(flow.providerState))).statusCode).toBe(400);
    expect((await request(makeProviderCallback(flow.providerState), {
      headers: { cookie: flow.cookie, host: 'elsewhere.example' },
    })).statusCode).toBe(400);
    expect(exchangeOAuthCode).not.toHaveBeenCalled();
    const callback = await completeProvider(flow);
    const code = callback.get('code');
    expect(code).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(code).not.toBe('provider-authorization-code');
    expect(JSON.stringify(flows)).not.toContain('provider-access-token');
    expect(JSON.stringify(flows)).not.toContain('provider-subject');
    expect(createOrLinkOAuthUserAndSession).not.toHaveBeenCalled();
    expect((await exchange(code, 'wrong-app-state-12345')).statusCode).toBe(400);
    expect((await exchange(code, APP_STATE, 'w'.repeat(43))).statusCode).toBe(400);
    const attempts = await Promise.all([exchange(code), exchange(code)]);
    expect(attempts.map((attempt) => attempt.statusCode).sort()).toEqual([200, 400]);
    const success = attempts.find((attempt) => attempt.statusCode === 200);
    const data = success.body.data;
    expect(data).toMatchObject({ user: { id: USER_ID, email: null }, refreshToken: 'r'.repeat(43) });
    expect(data.expiresAt).toBeLessThanOrEqual(Date.now() / 1000 + 30);
    const claims = JSON.parse(Buffer.from(data.accessToken.split('.')[1], 'base64url').toString());
    expect(claims.session_binding).toBe(SESSION_ID);
    expect(claims.exp).toBe(data.expiresAt);
    expect(success.headers['Set-Cookie']).toBeUndefined();
    expect(createOrLinkOAuthUserAndSession).toHaveBeenCalledTimes(1);
  });

  it('rejects link without bearer and refuses a callback with another browser account', async () => {
    expect((await request(`${PREFIX}/start`, {
      body: { provider: 'github', intent: 'link', state: APP_STATE, codeChallenge: CHALLENGE },
    })).statusCode).toBe(401);
    const flow = await launch('link');
    loadSiteSession.mockResolvedValue({ ok: true, authenticated: true, user: { id: 'another-account' } });
    const callback = await completeProvider(flow, `${flow.cookie}; __Host-eg_session=other`);
    expect(callback.get('error')).toBe('auth_identity_conflict');
    expect(callback.has('code')).toBe(false);
    expect(exchangeOAuthCode).not.toHaveBeenCalled();
    expect(linkOAuthIdentityToSiteSession).not.toHaveBeenCalled();
  });

  it('checks the originating session again at exchange and only binds to that owner', async () => {
    const revoked = await launch('link');
    const revokedCallback = await completeProvider(revoked);
    admin.rpc.mockResolvedValueOnce({ data: false, error: null });
    expect((await exchange(revokedCallback.get('code'))).body.code).toBe('oauth_link_session_mismatch');
    expect(linkOAuthIdentityToSiteSession).not.toHaveBeenCalled();

    const active = await launch('link');
    const activeCallback = await completeProvider(active);
    const response = await exchange(activeCallback.get('code'));
    expect(response.body.data).toEqual({ linked: true, user: { id: USER_ID, email: null } });
    expect(linkOAuthIdentityToSiteSession).toHaveBeenCalledWith(admin, expect.objectContaining({
      startedOwner: { userId: USER_ID, sessionId: SESSION_ID, kind: 'site_session_compat' },
    }));
  });

  it('rejects an expired exchange code without signing in the account', async () => {
    const flow = await launch();
    const callback = await completeProvider(flow);
    flows[0].expires_at = new Date(Date.now() - 1000).toISOString();
    expect((await exchange(callback.get('code'))).body.code).toBe('android_oauth_exchange_invalid');
    expect(createOrLinkOAuthUserAndSession).not.toHaveBeenCalled();
  });

  it('rotates refresh tokens on the same device session and revokes it on logout', async () => {
    const refreshToken = 'r'.repeat(43);
    const hashRefresh = (token) => createHmac('sha256', testEnv.APP_SESSION_SECRET).update(`android-refresh:${token}`).digest('hex');
    const now = Date.now();
    const row = {
      id: SESSION_ID, user_id: USER_ID, compat_session_binding: SESSION_ID,
      refresh_token_hash: hashRefresh(refreshToken), revoked_at: null,
      absolute_expires_at: new Date(now + 86_400_000).toISOString(), last_seen_at: new Date(now).toISOString(),
    };
    const user = { id: USER_ID, email: 'android@example.test' };
    admin.auth.admin.getUserById.mockResolvedValue({ data: { user }, error: null });
    admin.from.mockImplementation((table) => {
      if (table === 'app_sessions') return memoryTable([row]);
      if (table === 'profiles') return memoryTable([user]);
      if (table === 'app_auth_audit_events') return memoryTable([]);
      throw new Error(`Unexpected test table ${table}`);
    });
    admin.rpc.mockImplementation(async (rpc, params) => {
      if (rpc === 'is_account_credential_allowed') return { data: true, error: null };
      if (rpc === 'rotate_app_session_tokens') {
        expect(params.p_session_id).toBe(SESSION_ID);
        expect(params.p_expected_refresh_token_hash).toBe(row.refresh_token_hash);
        row.refresh_token_hash = params.p_new_refresh_token_hash;
        return { data: [row], error: null };
      }
      if (rpc === 'revoke_app_session_by_token_hashes') {
        expect(params.p_refresh_token_hash).toBe(row.refresh_token_hash);
        row.revoked_at = new Date().toISOString();
        return { data: 1, error: null };
      }
      throw new Error(`Unexpected test RPC ${rpc}`);
    });
    const refresh = (token) => request(`${PREFIX}/refresh`, { body: { refreshToken: token } });
    const refreshed = await refresh(refreshToken);
    expect(refreshed.statusCode).toBe(200);
    expect(refreshed.headers['Set-Cookie']).toBeUndefined();
    expect(refreshed.body.data.user).toEqual(user);
    const newToken = refreshed.body.data.refreshToken;
    expect(newToken).not.toBe(refreshToken);
    expect(row.refresh_token_hash).toBe(hashRefresh(newToken));
    expect((await refresh(refreshToken)).statusCode).toBe(401);
    expect((await request(`${PREFIX}/logout`, { body: { refreshToken: newToken } })).body.data.signedOut).toBe(true);
    expect((await refresh(newToken)).statusCode).toBe(401);
  });

  it('serves a no-store callback page with a package-scoped open action', async () => {
    const path = `/api/router?__path=/auth/android/callback&code=${'a'.repeat(43)}&state=${APP_STATE}`;
    const response = await request(path);
    expect(response.statusCode).toBe(200);
    expect(response.headers['Cache-Control']).toBe('no-store');
    expect(response.headers['Referrer-Policy']).toBe('no-referrer');
    expect(response.body).toContain(`intent://${HOST}/auth/android/callback?code=${'a'.repeat(43)}&amp;state=${APP_STATE}`);
    expect(response.body).toContain('package=icu.mogujun.endfield.gacha');
    expect((await request(path, { headers: { 'x-forwarded-proto': 'http' } })).statusCode).toBe(403);
  });
});
