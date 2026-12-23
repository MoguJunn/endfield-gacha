BEGIN;

CREATE TABLE public.app_android_oauth_flows (
  id UUID PRIMARY KEY,
  provider TEXT NOT NULL CHECK (provider IN ('github', 'linuxdo', 'qq')),
  intent TEXT NOT NULL CHECK (intent IN ('login', 'link')),
  state TEXT NOT NULL,
  code_challenge TEXT NOT NULL,
  launch_hash TEXT UNIQUE,
  started_owner JSONB,
  exchange_hash TEXT UNIQUE,
  identity_data JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  expires_at TIMESTAMPTZ NOT NULL,
  CHECK ((intent = 'link') = (started_owner IS NOT NULL)),
  CHECK ((exchange_hash IS NULL) = (identity_data IS NULL)),
  CHECK (launch_hash IS NULL OR exchange_hash IS NULL)
);

CREATE INDEX idx_app_android_oauth_flows_expiry ON public.app_android_oauth_flows(expires_at);
ALTER TABLE public.app_android_oauth_flows ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.app_android_oauth_flows FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.app_android_oauth_flows TO service_role;

ALTER TABLE public.app_oauth_transactions
  ADD COLUMN android_flow_id UUID REFERENCES public.app_android_oauth_flows(id) ON DELETE CASCADE,
  DROP CONSTRAINT app_oauth_transactions_link_owner_check,
  ADD CONSTRAINT app_oauth_transactions_link_owner_check CHECK (
    (android_flow_id IS NULL AND (
      intent = 'login' OR (started_session_id IS NOT NULL AND started_user_id IS NOT NULL)
    )) OR (
      android_flow_id IS NOT NULL AND android_flow_id = id
      AND started_session_id IS NULL AND started_user_id IS NULL
    )
  );

CREATE INDEX idx_app_oauth_transactions_android_flow
  ON public.app_oauth_transactions(android_flow_id) WHERE android_flow_id IS NOT NULL;

-- Use the same account lock as revoke_all_app_sessions_for_user, then lock the
-- originating session until the identity mutation commits.
CREATE FUNCTION public.is_android_oauth_owner_active(p_owner JSONB)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $$
DECLARE
  v_user_id UUID := (p_owner->>'userId')::UUID;
  v_session_id UUID := (p_owner->>'sessionId')::UUID;
BEGIN
  IF v_user_id IS NULL OR v_session_id IS NULL THEN
    RETURN FALSE;
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended(v_user_id::TEXT, 0));
  IF public.is_account_credential_allowed(v_user_id) IS DISTINCT FROM TRUE OR NOT EXISTS (
    SELECT 1 FROM auth.users
    WHERE id = v_user_id AND (banned_until IS NULL OR banned_until <= NOW())
  ) THEN
    RETURN FALSE;
  END IF;

  IF p_owner->>'kind' = 'site_session_compat' THEN
    PERFORM 1 FROM public.app_sessions
    WHERE id = v_session_id AND user_id = v_user_id AND revoked_at IS NULL
      AND expires_at > NOW() AND absolute_expires_at > NOW()
    FOR UPDATE;
    RETURN FOUND;
  ELSIF p_owner->>'kind' = 'native_supabase' THEN
    PERFORM 1 FROM auth.sessions WHERE id = v_session_id AND user_id = v_user_id FOR SHARE;
    RETURN FOUND AND (p_owner->>'expiresAt')::TIMESTAMPTZ > NOW()
      AND public.is_bearer_auth_session_allowed(
        v_user_id, v_session_id, (p_owner->>'issuedAt')::TIMESTAMPTZ
      );
  END IF;
  RETURN FALSE;
END;
$$;

CREATE FUNCTION public.link_android_oauth_identity(
  p_owner JSONB,
  p_identity JSONB,
  p_candidate_hashes TEXT[]
)
RETURNS SETOF public.app_auth_identities
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $$
DECLARE
  v_identity public.app_auth_identities := jsonb_populate_record(NULL::public.app_auth_identities, p_identity);
  v_id UUID;
BEGIN
  IF (p_owner->>'userId')::UUID IS DISTINCT FROM v_identity.user_id
    OR public.is_android_oauth_owner_active(p_owner) IS DISTINCT FROM TRUE THEN
    RAISE EXCEPTION 'oauth_link_session_mismatch';
  END IF;

  SELECT id INTO STRICT v_id FROM public.claim_oauth_identity_v2(
    v_identity.user_id, v_identity.provider, v_identity.provider_subject_hash,
    v_identity.provider_subject_hash_key_version, p_candidate_hashes
  );

  RETURN QUERY UPDATE public.app_auth_identities
  SET display_name = v_identity.display_name,
      avatar_url = v_identity.avatar_url,
      email_hash = v_identity.email_hash,
      email_verified = v_identity.email_verified,
      raw_profile_hash = v_identity.raw_profile_hash,
      last_used_at = NOW(),
      disabled_at = NULL,
      metadata_redacted_json = v_identity.metadata_redacted_json
  WHERE id = v_id AND user_id = v_identity.user_id
  RETURNING *;
END;
$$;

CREATE FUNCTION public.unlink_android_oauth_identity(p_owner JSONB, p_identity_id UUID)
RETURNS SETOF public.app_auth_identities
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $$
BEGIN
  IF public.is_android_oauth_owner_active(p_owner) IS DISTINCT FROM TRUE THEN
    RAISE EXCEPTION 'oauth_link_session_mismatch';
  END IF;
  RETURN QUERY SELECT * FROM public.unlink_oauth_identity_atomically((p_owner->>'userId')::UUID, p_identity_id);
END;
$$;

CREATE FUNCTION public.create_android_oauth_session(
  p_flow_created_at TIMESTAMPTZ,
  p_identity JSONB,
  p_session JSONB
)
RETURNS SETOF public.app_sessions
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $$
DECLARE
  v_session public.app_sessions := jsonb_populate_record(NULL::public.app_sessions, p_session);
  v_identity public.app_auth_identities;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended(v_session.user_id::TEXT, 0));
  IF p_flow_created_at IS NULL OR public.is_account_credential_allowed(v_session.user_id) IS DISTINCT FROM TRUE
    OR NOT EXISTS (
      SELECT 1 FROM auth.users
      WHERE id = v_session.user_id AND (banned_until IS NULL OR banned_until <= NOW())
    ) OR EXISTS (
      SELECT 1 FROM public.app_session_revocation_states
      WHERE user_id = v_session.user_id AND revoked_before >= p_flow_created_at
    ) THEN
    RETURN;
  END IF;

  SELECT * INTO STRICT v_identity FROM public.claim_oauth_identity_v2(
    v_session.user_id, p_identity->>'provider', p_identity->>'subjectHash',
    p_identity->>'subjectHashVersion', ARRAY(SELECT jsonb_array_elements_text(p_identity->'candidateHashes'))
  );
  IF v_identity.id IS DISTINCT FROM (p_identity->>'id')::UUID OR v_identity.disabled_at IS NOT NULL THEN
    RAISE EXCEPTION 'android_account_unavailable';
  END IF;
  UPDATE public.app_auth_identities SET last_used_at = NOW() WHERE id = v_identity.id;

  RETURN QUERY INSERT INTO public.app_sessions (
    user_id, session_token_hash, refresh_token_hash, user_agent_hash, ip_prefix_hash,
    last_seen_at, expires_at, absolute_expires_at
  ) VALUES (
    v_session.user_id, v_session.session_token_hash, v_session.refresh_token_hash,
    v_session.user_agent_hash, v_session.ip_prefix_hash, v_session.last_seen_at,
    v_session.expires_at, v_session.absolute_expires_at
  ) RETURNING *;
END;
$$;

REVOKE ALL ON FUNCTION public.is_android_oauth_owner_active(JSONB) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.link_android_oauth_identity(JSONB, JSONB, TEXT[]) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.unlink_android_oauth_identity(JSONB, UUID) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.create_android_oauth_session(TIMESTAMPTZ, JSONB, JSONB) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.is_android_oauth_owner_active(JSONB) TO service_role;
GRANT EXECUTE ON FUNCTION public.link_android_oauth_identity(JSONB, JSONB, TEXT[]) TO service_role;
GRANT EXECUTE ON FUNCTION public.unlink_android_oauth_identity(JSONB, UUID) TO service_role;
GRANT EXECUTE ON FUNCTION public.create_android_oauth_session(TIMESTAMPTZ, JSONB, JSONB) TO service_role;

NOTIFY pgrst, 'reload schema';

COMMIT;
