BEGIN;

DO $$
DECLARE
  v_user UUID := gen_random_uuid();
  v_other_user UUID := gen_random_uuid();
  v_source_session UUID := gen_random_uuid();
  v_owner JSONB;
  v_identity public.app_auth_identities;
  v_session public.app_sessions;
  v_payload JSONB;
  v_identity_payload JSONB;
  v_error TEXT;
  v_flow_created_at TIMESTAMPTZ := NOW() - INTERVAL '1 minute';
BEGIN
  IF has_table_privilege('anon', 'public.app_android_oauth_flows', 'SELECT')
    OR has_function_privilege('authenticated', 'public.link_android_oauth_identity(jsonb,jsonb,text[])', 'EXECUTE')
    OR has_function_privilege('authenticated', 'public.create_android_oauth_session(timestamptz,jsonb,jsonb)', 'EXECUTE')
    OR NOT has_table_privilege('service_role', 'public.app_android_oauth_flows', 'DELETE') THEN
    RAISE EXCEPTION 'Android OAuth permissions failed';
  END IF;

  INSERT INTO auth.users (id, email) VALUES (v_user, 'android-main@example.test'), (v_other_user, 'android-other@example.test');
  INSERT INTO auth.sessions (id, user_id) VALUES (v_source_session, v_user);
  v_owner := jsonb_build_object(
    'userId', v_user, 'sessionId', v_source_session, 'kind', 'native_supabase',
    'issuedAt', NOW(), 'expiresAt', NOW() + INTERVAL '1 hour'
  );
  SELECT * INTO STRICT v_identity FROM public.link_android_oauth_identity(v_owner, jsonb_build_object(
    'user_id', v_user, 'provider', 'github', 'provider_subject_hash', repeat('a', 64),
    'provider_subject_hash_key_version', 'v2', 'display_name', 'Test',
    'email_verified', FALSE, 'metadata_redacted_json', '{}'::JSONB
  ), '{}'::TEXT[]);

  IF v_identity.user_id <> v_user OR v_identity.display_name <> 'Test' THEN
    RAISE EXCEPTION 'Android linking did not persist the identity of the authorized owner';
  END IF;

  BEGIN
    PERFORM public.link_android_oauth_identity(v_owner, jsonb_build_object(
      'user_id', v_other_user, 'provider', 'github', 'provider_subject_hash', repeat('b', 64),
      'provider_subject_hash_key_version', 'v2'
    ), '{}'::TEXT[]);
    RAISE EXCEPTION 'Link should have rejected a substituted owner';
  EXCEPTION WHEN raise_exception THEN
    GET STACKED DIAGNOSTICS v_error = MESSAGE_TEXT;
    IF v_error <> 'oauth_link_session_mismatch' THEN RAISE; END IF;
  END;

  v_payload := jsonb_build_object(
    'user_id', v_user, 'session_token_hash', repeat('c', 64), 'refresh_token_hash', repeat('d', 64),
    'last_seen_at', NOW(), 'expires_at', NOW() + INTERVAL '1 hour', 'absolute_expires_at', NOW() + INTERVAL '1 day'
  );
  v_identity_payload := jsonb_build_object(
    'id', v_identity.id, 'provider', 'github', 'subjectHash', repeat('b', 64),
    'subjectHashVersion', 'v3', 'candidateHashes', jsonb_build_array(repeat('a', 64))
  );
  SELECT * INTO STRICT v_session FROM public.create_android_oauth_session(v_flow_created_at, v_identity_payload, v_payload);
  IF NOT EXISTS (SELECT 1 FROM public.app_auth_identities
    WHERE id = v_identity.id AND provider_subject_hash = repeat('b', 64) AND provider_subject_hash_key_version = 'v3') THEN
    RAISE EXCEPTION 'Android sign-in did not migrate the previous identity hash';
  END IF;
  v_owner := jsonb_build_object('userId', v_user, 'sessionId', v_session.id, 'kind', 'site_session_compat');
  IF v_session.compat_session_binding IS NULL OR NOT public.is_android_oauth_owner_active(v_owner) THEN
    RAISE EXCEPTION 'Independent Android session is not active';
  END IF;

  BEGIN
    PERFORM public.unlink_android_oauth_identity(v_owner, v_identity.id);
    RAISE EXCEPTION 'Unlink should protect the only sign-in method';
  EXCEPTION WHEN raise_exception THEN
    GET STACKED DIAGNOSTICS v_error = MESSAGE_TEXT;
    IF v_error <> 'oauth_last_login_method' THEN RAISE; END IF;
  END;

  PERFORM public.rotate_app_session_tokens(
    v_session.id, repeat('d', 64), repeat('e', 64), repeat('f', 64), NOW() + INTERVAL '2 hours', NOW() - INTERVAL '7 days'
  );
  IF EXISTS (SELECT 1 FROM public.rotate_app_session_tokens(
    v_session.id, repeat('d', 64), repeat('g', 64), repeat('h', 64), NOW() + INTERVAL '2 hours', NOW() - INTERVAL '7 days'
  )) THEN
    RAISE EXCEPTION 'A rotated refresh token was accepted twice';
  END IF;
  IF public.revoke_app_session_by_token_hashes(NULL, repeat('d', 64), 'android_logout') <> 1
    OR public.is_android_oauth_owner_active(v_owner) THEN
    RAISE EXCEPTION 'Logout using a rotated token failed to revoke the current session';
  END IF;

  UPDATE auth.users SET email = 'android-changed@example.test' WHERE id = v_user;
  IF EXISTS (SELECT 1 FROM public.create_android_oauth_session(v_flow_created_at, v_identity_payload, v_payload)) THEN
    RAISE EXCEPTION 'A pending authorization survived an account credential change';
  END IF;
END;
$$;

ROLLBACK;
