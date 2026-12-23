import { getSupabaseAdminClient } from '../../_lib/authAdmin.js';
import { applyCors, checkMemoryRateLimit, getRequesterKey } from '../../_lib/http.js';
import { OAUTH_PROVIDERS, buildOAuthAuthorizationUrl, normalizeOAuthProvider } from '../../_lib/oauthProviders.js';
import {
  createOAuthState,
  createOAuthTransactionMaterial,
  getOAuthStateSecret,
  persistOAuthTransaction,
  serializeOAuthTransactionCookie,
} from '../../_lib/oauthState.js';
import { resolveBearerRequestUser } from '../../_lib/siteAuth.js';
import {
  appendSetCookieHeader,
  createOrLinkOAuthUserAndSession,
  linkOAuthIdentityToSiteSession,
  loadSiteAuthIdentities,
  refreshAndroidSession,
  revokeAndroidSession,
  unlinkSiteAuthIdentity,
} from '../../_lib/siteSession.js';
import {
  ANDROID_OAUTH_CALLBACK,
  ANDROID_PACKAGE,
  androidLoginConfigured,
  androidOAuthCallbackUrl,
  androidSessionConfigured,
  androidSessionData,
  beginAndroidOAuthFlow,
  checkAndroidLinkOwner,
  consumeAndroidOAuthExchange,
  createAndroidOAuthFlow,
  getAndroidProviderConfig,
  getAndroidStartedOwner,
  isAndroidCodeVerifier,
  isAndroidOAuthRequest,
  isAndroidOAuthState,
  isAndroidOpaqueCode,
  setAndroidOAuthHeaders,
} from '../../_lib/androidOAuth.js';

const ERROR_STATUS = {
  android_session_unavailable: 503,
  android_oauth_flow_invalid: 400,
  android_refresh_invalid: 401,
  android_account_unavailable: 401,
  auth_identity_conflict: 409,
  oauth_identity_already_linked: 409,
  oauth_identity_forbidden: 403,
  oauth_identity_not_found: 404,
  oauth_identity_unlinked: 403,
  oauth_last_login_method: 409,
  oauth_link_session_mismatch: 401,
  site_session_required: 401,
  temporary_password_expired: 401,
};

function fail(res, code, status = ERROR_STATUS[code] || 400) {
  return res.status(status).json({ success: false, error: code, code });
}

function succeed(res, data) {
  return res.status(200).json({ success: true, data });
}

function redirect(res, location) {
  res.setHeader('Location', location);
  return res.status(302).end();
}

function readBody(req) {
  try {
    return (typeof req.body === 'string' ? JSON.parse(req.body) : req.body) || {};
  } catch {
    return {};
  }
}

function route(name, method, handle, { limit = 0, admin = true } = {}) {
  const path = `/api/auth/android/${name}`;
  return async (req, res) => {
    setAndroidOAuthHeaders(res);
    const { allowed, origin } = applyCors(req, res, {
      methods: `${method}, OPTIONS`, headers: 'Content-Type, Authorization',
    });
    if (!isAndroidOAuthRequest(req, path)) return fail(res, 'android_oauth_origin_invalid', 403);
    if (origin && !allowed) return fail(res, 'origin_not_allowed', 403);
    if (req.method === 'OPTIONS') return res.status(204).end();
    if (req.method !== method) {
      res.setHeader('Allow', `${method}, OPTIONS`);
      return fail(res, 'method_not_allowed', 405);
    }
    if (limit) {
      const rate = checkMemoryRateLimit(`${getRequesterKey(req)}:android-auth:${name}`, { windowMs: 600_000, max: limit });
      if (!rate.allowed) {
        res.setHeader('Retry-After', String(rate.retryAfter || 60));
        return fail(res, 'oauth_rate_limited', 429);
      }
    }
    const env = globalThis.process?.env || {};
    try {
      const adminClient = admin ? getSupabaseAdminClient() : null;
      if (admin && !adminClient) return fail(res, 'android_session_unavailable');
      return await handle(req, res, { adminClient, env });
    } catch (error) {
      const code = error?.code;
      return fail(res, Object.hasOwn(ERROR_STATUS, code) ? code : 'android_session_unavailable');
    }
  };
}

async function getBearerOwner(req, res, adminClient, env) {
  const auth = await resolveBearerRequestUser(req, { adminClient });
  const owner = getAndroidStartedOwner(auth);
  if (!owner) {
    fail(res, auth.code || 'oauth_link_session_mismatch', auth.status || 401);
    return null;
  }
  const ownerError = await checkAndroidLinkOwner(adminClient, owner, req, env);
  if (ownerError) {
    fail(res, ownerError);
    return null;
  }
  return owner;
}

export const androidOAuthProvidersHandler = route('providers', 'GET', (req, res, { env }) => {
  const providers = androidLoginConfigured(env) && getSupabaseAdminClient()
    ? Object.keys(OAUTH_PROVIDERS).filter((provider) => getAndroidProviderConfig(provider, env, req).ok)
    : [];
  return succeed(res, { providers });
}, { admin: false });

export const androidOAuthStartHandler = route('start', 'POST', async (req, res, { adminClient, env }) => {
  const { provider: requestedProvider, intent, state, codeChallenge } = readBody(req);
  const provider = normalizeOAuthProvider(requestedProvider);
  if (!Object.hasOwn(OAUTH_PROVIDERS, provider)) return fail(res, 'oauth_provider_unsupported', 404);
  if (!['login', 'link'].includes(intent) || !isAndroidOAuthState(state) || !isAndroidOpaqueCode(codeChallenge)) {
    return fail(res, 'android_oauth_start_invalid');
  }
  if (!androidLoginConfigured(env)) return fail(res, 'android_session_unavailable');
  const config = getAndroidProviderConfig(provider, env, req);
  if (!config.ok) return fail(res, config.code, 503);

  const startedOwner = intent === 'link' ? await getBearerOwner(req, res, adminClient, env) : null;
  if (intent === 'link' && !startedOwner) return;
  const url = await createAndroidOAuthFlow(adminClient, { provider, intent, state, codeChallenge, startedOwner });
  return succeed(res, { url });
}, { limit: 12 });

export const androidOAuthBrowserHandler = route('browser', 'GET', async (req, res, { adminClient, env }) => {
  if (!isAndroidOpaqueCode(req.query?.ticket)) {
    return fail(res, 'android_oauth_flow_invalid');
  }
  if (String(req.headers?.['sec-purpose'] || req.headers?.purpose || '').includes('prefetch')) {
    return res.status(204).end();
  }
  const flow = await beginAndroidOAuthFlow(adminClient, req.query.ticket);
  if (!flow) return fail(res, 'android_oauth_flow_invalid');

  const finish = (error) => redirect(res, androidOAuthCallbackUrl({ error, state: flow.state }));
  if (flow.intent === 'link') {
    const ownerError = await checkAndroidLinkOwner(adminClient, flow.started_owner, req, env);
    if (ownerError) return finish(ownerError);
  }
  const config = getAndroidProviderConfig(flow.provider, env, req);
  if (!config.ok) return finish(config.code);
  const now = Date.now();
  const ttlMs = new Date(flow.expires_at).getTime() - now;
  if (ttlMs <= 0) return finish('android_oauth_flow_invalid');

  const secret = getOAuthStateSecret(env);
  const material = createOAuthTransactionMaterial({ secret });
  const persisted = await persistOAuthTransaction(adminClient, {
    ...material,
    transactionId: flow.id,
    androidFlowId: flow.id,
    provider: flow.provider,
    intent: flow.intent,
    now,
    ttlMs,
  });
  if (!persisted.ok) return finish('android_session_unavailable');
  const state = createOAuthState({
    provider: flow.provider, intent: flow.intent, transactionId: flow.id, channel: 'android', now, ttlMs,
  }, { env, req, secret });
  appendSetCookieHeader(res, serializeOAuthTransactionCookie(flow.id, material.browserBindingToken, {
    secure: true,
    maxAgeSeconds: Math.ceil(ttlMs / 1000),
  }));
  return redirect(res, buildOAuthAuthorizationUrl(config, state, { codeChallenge: material.pkceCodeChallenge }));
}, { limit: 40 });

export const androidOAuthExchangeHandler = route('exchange', 'POST', async (req, res, { adminClient, env }) => {
  const { code, state, codeVerifier } = readBody(req);
  if (!isAndroidOpaqueCode(code) || !isAndroidOAuthState(state) || !isAndroidCodeVerifier(codeVerifier)) {
    return fail(res, 'android_oauth_exchange_invalid');
  }
  if (!androidLoginConfigured(env)) return fail(res, 'android_session_unavailable');

  const flow = await consumeAndroidOAuthExchange(adminClient, { code, state, codeVerifier });
  if (!flow?.identity_data || !flow.created_at) return fail(res, 'android_oauth_exchange_invalid');
  const config = getAndroidProviderConfig(flow.provider, env, req);
  if (!config.ok) return fail(res, config.code, 503);

  const identity = { ...flow.identity_data, req, env, secret: getOAuthStateSecret(env) };
  if (flow.intent === 'link') {
    const ownerError = await checkAndroidLinkOwner(adminClient, flow.started_owner, req, env);
    if (ownerError) return fail(res, ownerError);
    const result = await linkOAuthIdentityToSiteSession(adminClient, { ...identity, startedOwner: flow.started_owner });
    if (!result.ok) return fail(res, result.code);
    return succeed(res, { linked: true, user: { id: result.user.id, email: result.user.email } });
  }

  const result = await createOrLinkOAuthUserAndSession(adminClient, { ...identity, androidFlowCreatedAt: flow.created_at });
  if (!result.ok) return fail(res, Object.hasOwn(ERROR_STATUS, result.code) ? result.code : 'android_session_unavailable');
  const data = androidSessionData(result, env);
  return data ? succeed(res, data) : fail(res, 'android_session_unavailable');
}, { limit: 60 });

export const androidOAuthRefreshHandler = route('refresh', 'POST', async (req, res, { adminClient, env }) => {
  const { refreshToken } = readBody(req);
  if (!isAndroidOpaqueCode(refreshToken)) return fail(res, 'android_refresh_invalid');
  if (!androidSessionConfigured(env)) return fail(res, 'android_session_unavailable');
  const result = await refreshAndroidSession(adminClient, { refreshToken, req, env });
  if (!result.ok) return fail(res, result.code);
  const data = androidSessionData(result, env);
  return data ? succeed(res, data) : fail(res, 'android_session_unavailable');
});

export const androidOAuthLogoutHandler = route('logout', 'POST', async (req, res, { adminClient, env }) => {
  const { refreshToken } = readBody(req);
  if (!isAndroidOpaqueCode(refreshToken)) return fail(res, 'android_refresh_invalid');
  const result = await revokeAndroidSession(adminClient, { refreshToken, env });
  return result.ok ? succeed(res, { signedOut: true }) : fail(res, 'android_session_unavailable');
});

export const androidOAuthIdentitiesHandler = route('identities', 'GET', async (req, res, { adminClient, env }) => {
  const owner = await getBearerOwner(req, res, adminClient, env);
  if (!owner) return;
  const identities = await loadSiteAuthIdentities(adminClient, { userId: owner.userId });
  return succeed(res, { identities });
});

export const androidOAuthUnlinkHandler = route('identities/unlink', 'POST', async (req, res, { adminClient, env }) => {
  const owner = await getBearerOwner(req, res, adminClient, env);
  if (!owner) return;
  const { identityId } = readBody(req);
  if (typeof identityId !== 'string' || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(identityId)) {
    return fail(res, 'identity_id_required');
  }
  const result = await unlinkSiteAuthIdentity(adminClient, { identityId, req, env, startedOwner: owner });
  return result.ok ? succeed(res, { identity: result.identity }) : fail(res, result.code);
});

export const androidOAuthCallbackPageHandler = route('callback', 'GET', (req, res) => {
  const { code, error, state } = req.query || {};
  const errorValid = typeof error === 'string' && /^[a-z0-9_]{1,80}$/.test(error);
  if (!isAndroidOAuthState(state) || !(isAndroidOpaqueCode(code) ? error == null : code == null && errorValid)) {
    return fail(res, 'android_oauth_callback_invalid');
  }
  const callback = new URL(androidOAuthCallbackUrl(code ? { code, state } : { error, state }));
  const intentUrl = `intent://${callback.host}${ANDROID_OAUTH_CALLBACK}${callback.search.replaceAll('&', '&amp;')}#Intent;scheme=https;package=${ANDROID_PACKAGE};end`;
  const message = error === 'auth_identity_conflict'
    ? '系统浏览器登录了另一个账号。请在浏览器退出该账号，再回到 App 重新绑定。'
    : '请打开 App 完成授权。';
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.setHeader('Content-Security-Policy', "default-src 'none'; base-uri 'none'; frame-ancestors 'none'");
  return res.status(200).end(`<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>返回终末地抽卡分析</title><main><h1>返回终末地抽卡分析</h1><p>${message}</p><a href="${intentUrl}">打开 App</a></main></html>`);
}, { admin: false });
