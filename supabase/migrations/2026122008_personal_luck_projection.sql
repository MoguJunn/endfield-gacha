BEGIN;
-- The full owner snapshot is still the source of truth. Keep its revision and
-- timing metadata while returning only what the collapsed overview consumes.
CREATE FUNCTION public.read_personal_luck_snapshot(p_owner uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
  SELECT jsonb_build_object('payload',jsonb_build_object('accounts',s.payload->'accounts','luck',s.payload->'luck'),
    'schema_version',s.schema_version,'computed_at',s.computed_at,
    'next_refresh_at',greatest(j.next_refresh_at,j.retry_at),
    'refresh_minutes',j.refresh_minutes,'pending_changes',j.revision<>j.published_revision)
  FROM public.statistics_snapshots s JOIN public.statistics_jobs j USING(scope_key)
  WHERE s.scope_key='owner:'||p_owner::text;
$$;
REVOKE ALL ON FUNCTION public.read_personal_luck_snapshot(uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.read_personal_luck_snapshot(uuid) TO service_role;
NOTIFY pgrst,'reload schema';
COMMIT;
