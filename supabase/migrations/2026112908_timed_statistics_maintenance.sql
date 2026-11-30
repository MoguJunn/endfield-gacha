BEGIN;

CREATE TABLE public.statistics_worker_maintenance (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  next_run_at timestamptz NOT NULL DEFAULT '-infinity',
  refresh_minutes integer NOT NULL DEFAULT 60
);
ALTER TABLE public.statistics_worker_maintenance ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.statistics_worker_maintenance FROM PUBLIC, anon, authenticated;
INSERT INTO public.statistics_worker_maintenance DEFAULT VALUES;

CREATE FUNCTION public.run_statistics_worker_maintenance() RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE
  run_at timestamptz;
  cadence integer;
  rows10 bigint;
  rows60 bigint;
  contributors bigint;
BEGIN
  SELECT next_run_at, refresh_minutes INTO run_at, cadence FROM public.statistics_worker_maintenance WHERE singleton;
  IF run_at <= now() AND pg_try_advisory_xact_lock(7616039102) THEN
    SELECT next_run_at, refresh_minutes INTO run_at, cadence FROM public.statistics_worker_maintenance WHERE singleton;
    IF run_at <= now() THEN
      SELECT coalesce(sum(changed_rows) FILTER (WHERE minute_at >= now() - interval '10 minutes'), 0),
        coalesce(sum(changed_rows), 0), count(DISTINCT contributor_id) FILTER (WHERE minute_at >= now() - interval '10 minutes')
      INTO rows10, rows60, contributors FROM public.statistics_activity WHERE minute_at >= now() - interval '60 minutes';
      cadence := CASE WHEN contributors >= 5 OR rows10 >= 1000 THEN 15 WHEN rows60 > 0 THEN 30 ELSE 60 END;
      UPDATE public.statistics_worker_maintenance SET next_run_at = now() + interval '1 minute', refresh_minutes = cadence WHERE singleton;
      DELETE FROM public.statistics_activity WHERE minute_at < now() - interval '65 minutes';
      UPDATE public.statistics_jobs SET
        refresh_minutes = CASE WHEN scope_key LIKE 'owner:%' AND cadence = 15 THEN 5 ELSE cadence END,
        next_refresh_at = computed_at + make_interval(mins => CASE WHEN scope_key LIKE 'owner:%' AND cadence = 15 THEN 5 ELSE cadence END)
      WHERE computed_at IS NOT NULL AND (lease_until IS NULL OR lease_until < now())
        AND refresh_minutes IS DISTINCT FROM CASE WHEN scope_key LIKE 'owner:%' AND cadence = 15 THEN 5 ELSE cadence END;
      WITH live_pools AS MATERIALIZED (SELECT 'pool:' || pool_id AS scope FROM public.get_app_visible_pools()),
      live_groups AS MATERIALIZED (SELECT public.statistics_group_keys() AS scope)
      DELETE FROM public.statistics_jobs j WHERE (j.lease_until IS NULL OR j.lease_until < now()) AND (
        (j.scope_key LIKE 'pool:%' AND NOT EXISTS (SELECT 1 FROM live_pools p WHERE p.scope = j.scope_key))
        OR (j.scope_key LIKE 'group:%' AND NOT EXISTS (SELECT 1 FROM live_groups g WHERE g.scope = j.scope_key))
        OR (j.scope_key LIKE 'owner:%' AND NOT EXISTS (SELECT 1 FROM public.profiles p WHERE 'owner:' || p.id = j.scope_key))
      );
      DELETE FROM public.statistics_snapshots s WHERE NOT EXISTS (SELECT 1 FROM public.statistics_jobs j WHERE j.scope_key = s.scope_key);
      UPDATE public.statistics_jobs SET next_refresh_at = now() + make_interval(mins => refresh_minutes)
      WHERE revision = published_revision AND scope_key <> 'global_summary' AND next_refresh_at <= now()
        AND (lease_until IS NULL OR lease_until < now());
      RETURN true;
    END IF;
  END IF;
  RETURN false;
END;
$$;

REVOKE ALL ON FUNCTION public.run_statistics_worker_maintenance() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.run_statistics_worker_maintenance() TO service_role;

CREATE OR REPLACE FUNCTION public.claim_statistics_job(p_lease uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE
  cadence integer;
  job public.statistics_jobs;
BEGIN
  SELECT refresh_minutes INTO cadence FROM public.statistics_worker_maintenance WHERE singleton;

  SELECT * INTO job FROM public.statistics_jobs j
  WHERE (revision <> published_revision OR scope_key = 'global_summary')
    AND (computed_at IS NULL OR next_refresh_at <= now())
    AND (lease_until IS NULL OR lease_until < now()) AND (retry_at IS NULL OR retry_at <= now())
  ORDER BY next_refresh_at,
    CASE WHEN scope_key LIKE 'owner:%' THEN 2 WHEN scope_key LIKE 'pool:%' OR scope_key LIKE 'group:%' THEN 1 ELSE 0 END,
    scope_key
  FOR UPDATE SKIP LOCKED LIMIT 1;
  IF NOT FOUND THEN RETURN NULL; END IF;
  IF job.scope_key LIKE 'owner:%' AND cadence = 15 THEN cadence := 5; END IF;
  UPDATE public.statistics_jobs SET lease_id = p_lease, lease_until = now() + interval '5 minutes', refresh_minutes = cadence
  WHERE scope_key = job.scope_key;
  RETURN jsonb_build_object('scopeKey', job.scope_key, 'revision', job.revision, 'refreshMinutes', cadence);
END;
$$;

COMMIT;
