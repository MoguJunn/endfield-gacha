BEGIN;

CREATE FUNCTION public.find_auth_account_by_email(p_email text)
RETURNS uuid LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog AS $$
  SELECT id FROM auth.users
  WHERE lower(email) = lower(btrim(p_email)) AND deleted_at IS NULL
  ORDER BY (is_sso_user IS FALSE) DESC, created_at, id LIMIT 1;
$$;

CREATE FUNCTION public.read_admin_user_directory(
  p_search text, p_role text, p_sort text, p_ascending boolean, p_page integer, p_limit integer
) RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog AS $$
  WITH directory AS (
    SELECT a.id,
      coalesce(p.username, nullif(left(regexp_replace(coalesce(a.raw_user_meta_data->>'username', split_part(a.email, '@', 1)),
        '[^0-9A-Za-z_一-龥-]', '', 'g'), 50), ''), 'user_' || left(a.id::text, 8)) AS username,
      CASE WHEN lower(a.email) LIKE '%@oauth.local.invalid' THEN p.email ELSE coalesce(p.email, lower(a.email)) END AS email,
      coalesce(p.role, 'user') AS role, coalesce(p.created_at, a.created_at) AS created_at,
      coalesce(p.updated_at, a.updated_at) AS updated_at, p.last_seen_at,
      a.last_sign_in_at AS auth_last_sign_in_at, a.email_confirmed_at, p.id IS NOT NULL AS profile_exists
    FROM auth.users a LEFT JOIN public.profiles p ON p.id = a.id
    WHERE a.deleted_at IS NULL
  ), matched AS MATERIALIZED (
    SELECT *, CASE role WHEN 'super_admin' THEN 3 WHEN 'admin' THEN 2 ELSE 1 END AS role_order
    FROM directory
    WHERE (p_role = 'all' OR role = p_role)
      AND (p_search = '' OR strpos(lower(username), lower(p_search)) > 0
        OR strpos(lower(coalesce(email, '')), lower(p_search)) > 0 OR strpos(id::text, lower(p_search)) > 0)
  ), page AS (
    SELECT *, row_number() OVER (ORDER BY
      CASE WHEN p_sort = 'username' AND p_ascending THEN lower(username) END ASC NULLS LAST,
      CASE WHEN p_sort = 'username' AND NOT p_ascending THEN lower(username) END DESC NULLS LAST,
      CASE WHEN p_sort = 'email' AND p_ascending THEN lower(email) END ASC NULLS LAST,
      CASE WHEN p_sort = 'email' AND NOT p_ascending THEN lower(email) END DESC NULLS LAST,
      CASE WHEN p_sort = 'role' AND p_ascending THEN role_order END ASC NULLS LAST,
      CASE WHEN p_sort = 'role' AND NOT p_ascending THEN role_order END DESC NULLS LAST,
      CASE WHEN p_sort = 'last_seen_at' AND p_ascending THEN last_seen_at END ASC NULLS LAST,
      CASE WHEN p_sort = 'last_seen_at' AND NOT p_ascending THEN last_seen_at END DESC NULLS LAST,
      CASE WHEN p_sort = 'created_at' AND p_ascending THEN created_at END ASC NULLS LAST,
      CASE WHEN p_sort = 'created_at' AND NOT p_ascending THEN created_at END DESC NULLS LAST,
      id
    ) AS position FROM matched ORDER BY position
    LIMIT least(greatest(p_limit, 1), 200)
    OFFSET (greatest(p_page, 1)::bigint - 1) * least(greatest(p_limit, 1), 200)
  )
  SELECT jsonb_build_object('total', (SELECT count(*) FROM matched),
    'users', coalesce(jsonb_agg(to_jsonb(page) - 'position' - 'role_order' ORDER BY position), '[]'::jsonb)) FROM page;
$$;

REVOKE ALL ON FUNCTION public.find_auth_account_by_email(text),
  public.read_admin_user_directory(text, text, text, boolean, integer, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.find_auth_account_by_email(text),
  public.read_admin_user_directory(text, text, text, boolean, integer, integer) TO service_role;

COMMIT;
