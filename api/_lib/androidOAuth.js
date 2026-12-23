import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { getOAuthIdentityHashKeyring } from './identityHash.js';
import { getOAuthProviderConfig } from './oauthProviders.js';
import { getOAuthStateSecret } from './oauthState.js';
import { createSupabaseCompatAccessToken, getSiteSessionConfig, getSiteSessionSecret, loadSiteSession } from './siteSession.js';

export const ANDROID_OAUTH_ORIGIN = 'https://ef-gacha.mogujun.icu';
export const ANDROID_OAUTH_CALLBACK = '/auth/android/callback';
export const ANDROID_OAUTH_BROWSER = '/api/auth/android/browser';
export const ANDROID_PACKAGE = 'icu.mogujun.endfield.gacha';
export const ANDROID_FLOW_TTL_MS = 10 * 60 * 1000;
const EXCHANGE_TTL_MS = 2 * 60 * 1000;
const FLOW_TABLE = 'app_android_oauth_flows';

export const isAndroidOAuthState = (value) => typeof value === 'string' && /^[A-Za-z0-9_-]{16,128}$/.test(value);
export const isAndroidOpaqueCode = (value) => typeof value === 'string' && /^[A-Za-z0-9_-]{43}$/.test(value);
export const isAndroidCodeVerifier = (value) => typeof value === 'string' && /^[A-Za-z0-9._~-]{43,128}$/.test(value);

function sha256(value) {
  return createHash('sha256').update(value).digest('base64url');
}

export function isAndroidOAuthRequest(req, path) {
  const host = new URL(ANDROID_OAUTH_ORIGIN).host;
  const https = req.socket?.encrypted === true || req.headers?.['x-forwarded-proto'] === 'https';
  const origin = req.headers?.origin;
  if (req.headers?.host !== host || !https || (origin && origin !== ANDROID_OAUTH_ORIGIN)) return false;
  try {
    const url = new URL(req.url, ANDROID_OAUTH_ORIGIN);
    return url.origin === ANDROID_OAUTH_ORIGIN && url.pathname === path;
  } catch {
    return false;
  }
}

export function androidProviderCallbackPath(provider) {
  return `/api/auth/oauth/${provider}/callback`;
}

export function getAndroidProviderConfig(provider, env, req) {
  const config = getOAuthProviderConfig(provider, { env, req });
  if (!config.ok) return config;
  if (config.redirectUri !== `${ANDROID_OAUTH_ORIGIN}${androidProviderCallbackPath(provider)}`) {
    return { ok: false, code: 'android_provider_callback_invalid' };
  }
  return config;
}

export function androidSessionConfigured(env) {
  const compatEnabled = String(env.APP_SESSION_COMPAT_JWT_ENABLED ?? '').trim().toLowerCase();
  return Boolean(
    getSiteSessionSecret(env)
    && String(env.SUPABASE_JWT_SECRET ?? '').trim()
    && (!compatEnabled || ['true', '1', 'yes', 'on'].includes(compatEnabled))
  );
}

export function androidLoginConfigured(env) {
  return androidSessionConfigured(env) && Boolean(getOAuthStateSecret(env)) && getOAuthIdentityHashKeyring(env).ok;
}

export function androidOAuthCallbackUrl(params) {
  const url = new URL(ANDROID_OAUTH_CALLBACK, ANDROID_OAUTH_ORIGIN);
  for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
  return url.toString();
}

export function setAndroidOAuthHeaders(res) {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('X-Content-Type-Options', 'nosniff');
}

export function getAndroidStartedOwner(auth) {
  if (!auth.ok || !auth.user?.id) return null;
  const kind = auth.bearerTokenKind;
  if (kind === 'site_session_compat' && auth.verifiedSiteSessionId) {
    return { userId: auth.user.id, kind, sessionId: auth.verifiedSiteSessionId };
  }
  if (kind === 'native_supabase' && auth.sourceAuthSessionId && auth.bearerExpiresAt > Date.now() / 1000) {
    return {
      userId: auth.user.id,
      kind,
      sessionId: auth.sourceAuthSessionId,
      issuedAt: new Date(auth.bearerIssuedAt * 1000).toISOString(),
      expiresAt: new Date(auth.bearerExpiresAt * 1000).toISOString(),
    };
  }
  return null;
}

export async function checkAndroidLinkOwner(adminClient, startedOwner, req, env) {
  if (!startedOwner?.userId) return 'oauth_link_session_mismatch';
  const { data, error } = await adminClient.rpc('is_android_oauth_owner_active', { p_owner: startedOwner });
  if (error) throw error;
  if (data !== true) return 'oauth_link_session_mismatch';
  if (req.headers?.cookie) {
    const session = await loadSiteSession(adminClient, { req, env, touch: false });
    if (!session.ok) return 'android_session_unavailable';
    if (session.authenticated && session.user.id !== startedOwner.userId) return 'auth_identity_conflict';
  }
  return null;
}

export async function createAndroidOAuthFlow(adminClient, { provider, intent, state, codeChallenge, startedOwner }) {
  const ticket = randomBytes(32).toString('base64url');
  const now = Date.now();
  const { error: cleanupError } = await adminClient.from(FLOW_TABLE).delete().lte('expires_at', new Date(now).toISOString());
  if (cleanupError) throw cleanupError;
  const { error } = await adminClient.from(FLOW_TABLE).insert({
    id: randomUUID(),
    provider,
    intent,
    state,
    code_challenge: codeChallenge,
    started_owner: startedOwner,
    launch_hash: sha256(ticket),
    expires_at: new Date(now + ANDROID_FLOW_TTL_MS).toISOString(),
  });
  if (error) throw error;
  const url = new URL(ANDROID_OAUTH_BROWSER, ANDROID_OAUTH_ORIGIN);
  url.searchParams.set('ticket', ticket);
  return url.toString();
}

export async function beginAndroidOAuthFlow(adminClient, ticket) {
  const { data, error } = await adminClient.from(FLOW_TABLE).update({ launch_hash: null })
    .eq('launch_hash', sha256(ticket)).gt('expires_at', new Date().toISOString()).select('*').maybeSingle();
  if (error) throw error;
  return data;
}

export async function readAndroidOAuthFlow(adminClient, id) {
  const { data, error } = await adminClient.from(FLOW_TABLE).select('*')
    .eq('id', id).is('launch_hash', null).is('exchange_hash', null)
    .gt('expires_at', new Date().toISOString()).maybeSingle();
  if (error) throw error;
  return data;
}

export async function stageAndroidOAuthExchange(adminClient, flow, identityData) {
  const code = randomBytes(32).toString('base64url');
  const now = Date.now();
  const { data, error } = await adminClient.from(FLOW_TABLE)
    .update({
      exchange_hash: sha256(code),
      identity_data: identityData,
      expires_at: new Date(now + EXCHANGE_TTL_MS).toISOString(),
    })
    .eq('id', flow.id).is('launch_hash', null).is('exchange_hash', null)
    .gt('expires_at', new Date(now).toISOString()).select('id').maybeSingle();
  if (error) throw error;
  return data ? androidOAuthCallbackUrl({ code, state: flow.state }) : null;
}

export async function consumeAndroidOAuthExchange(adminClient, { code, state, codeVerifier }) {
  const { data, error } = await adminClient.from(FLOW_TABLE).delete()
    .eq('exchange_hash', sha256(code)).eq('state', state).eq('code_challenge', sha256(codeVerifier))
    .gt('expires_at', new Date().toISOString()).select('*').maybeSingle();
  if (error) throw error;
  return data;
}

export function androidSessionData(result, env) {
  if (!result.session?.compat_session_binding) return null;
  const sessionExpiresAt = Math.floor(new Date(result.session.expires_at).getTime() / 1000);
  const remainingSeconds = sessionExpiresAt - Math.floor(Date.now() / 1000);
  if (!(remainingSeconds > 0)) return null;
  const token = createSupabaseCompatAccessToken({
    user: result.user, sessionBinding: result.session.compat_session_binding, env,
    ttlSeconds: Math.min(remainingSeconds, getSiteSessionConfig(env).compatJwtTtlSeconds),
  });
  if (!token) return null;
  // The app session gate also checks the same row for every compatible access token.
  return {
    user: { id: result.user.id, email: result.user.email },
    accessToken: token.accessToken,
    refreshToken: result.refreshToken,
    expiresAt: Math.min(token.expiresAt, sessionExpiresAt),
  };
}
