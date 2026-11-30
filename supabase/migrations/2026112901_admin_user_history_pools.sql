BEGIN;

CREATE FUNCTION public.read_admin_user_history_pools(p_user_id uuid)
RETURNS jsonb
LANGUAGE sql STABLE SECURITY INVOKER
SET search_path = pg_catalog, public
AS $$
  SELECT COALESCE(jsonb_agg(to_jsonb(p) ORDER BY p.created_at DESC, p.pool_id), '[]'::jsonb)
  FROM public.pools p
  JOIN (SELECT DISTINCT pool_id FROM public.history WHERE user_id = p_user_id) h USING (pool_id);
$$;

REVOKE ALL ON FUNCTION public.read_admin_user_history_pools(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.read_admin_user_history_pools(uuid) TO service_role;

COMMIT;
