BEGIN;
SET LOCAL lock_timeout='3s';

-- Track the same invalidations, but give the trend cache its own lease,
-- transaction, retry clock and last complete generation.
CREATE FUNCTION statistics_internal.mark_trends() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
  INSERT INTO public.statistics_jobs(scope_key) VALUES('public_trends')
    ON CONFLICT(scope_key) DO UPDATE SET revision=statistics_jobs.revision+1;
  RETURN NULL;
END $$;
CREATE TRIGGER mark_trends AFTER UPDATE OF revision ON public.statistics_jobs
  FOR EACH ROW WHEN (NEW.scope_key='public_analytics' AND NEW.revision<>OLD.revision)
  EXECUTE FUNCTION statistics_internal.mark_trends();
INSERT INTO public.statistics_jobs(scope_key) VALUES('public_trends');

CREATE OR REPLACE FUNCTION public.compute_legacy_statistics(p_scope text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public SET timezone='UTC' AS $$
DECLARE result jsonb;
BEGIN
  IF EXISTS (SELECT FROM statistics_internal.pending) THEN
    RAISE EXCEPTION USING ERRCODE='PT409',MESSAGE='statistics_inputs_changed';
  END IF;
  CASE p_scope
    WHEN 'global_summary' THEN
      DELETE FROM public.stats_cache WHERE cache_key LIKE 'global_stats%';
      result:=statistics_internal.get_global_stats_cached(0)::jsonb;
      IF result#>>'{contributorActivity,degraded}'='true' THEN RAISE EXCEPTION 'Incomplete contributor activity'; END IF;
    WHEN 'character_ranking' THEN
      DELETE FROM public.stats_cache WHERE cache_key LIKE 'character_ranking%';
      result:=statistics_internal.get_character_ranking_stats_cached(0)::jsonb;
    WHEN 'character_catalog' THEN
      DELETE FROM public.stats_cache WHERE cache_key LIKE 'character_catalog%';
      result:=statistics_internal.get_character_catalog_stats_cached(0)::jsonb;
    WHEN 'public_analytics' THEN
      result:=statistics_internal.refresh_pools();
      result:=result||jsonb_build_object('pool',result,'cacheVersion',((extract(epoch FROM now())*1000)::bigint)::text);
    WHEN 'public_trends' THEN
      result:=statistics_internal.refresh_trends();
      UPDATE public.site_config SET value=jsonb_build_object('version',((extract(epoch FROM now())*1000)::bigint)::text,
        'scope','stats','reason','refresh_public_pool_trend_cache','updatedAt',now())::text,updated_at=now()
        WHERE key='public_cache_epoch';
    ELSE RAISE EXCEPTION 'Invalid statistics scope';
  END CASE;
  RETURN result;
END $$;
REVOKE ALL ON FUNCTION public.compute_legacy_statistics(text) FROM PUBLIC,anon,authenticated;

-- A long-running transaction must check wall time at publication too.
DO $$
DECLARE body text:=pg_get_functiondef('public.publish_statistics_snapshot(text,bigint,uuid,jsonb,text)'::regprocedure);
BEGIN
  body:=regexp_replace(body,'v_job.lease_until\s*<\s*now\(\)','v_job.lease_until<clock_timestamp()','i');
  IF strpos(body,'lease_until<clock_timestamp()')=0 THEN RAISE EXCEPTION 'Review lease expiration'; END IF;
  EXECUTE body;
END $$;

CREATE TABLE statistics_internal.read_backoff (
  dependency text PRIMARY KEY CHECK (dependency IN ('characters','inputs')),
  failures integer NOT NULL DEFAULT 0, retry_at timestamptz
);
INSERT INTO statistics_internal.read_backoff(dependency) VALUES('characters'),('inputs');
CREATE FUNCTION statistics_internal.dependency(scope text) RETURNS text
LANGUAGE sql STABLE SET search_path=pg_catalog,public AS $$
  SELECT CASE WHEN scope LIKE 'owner:%' THEN 'personal'
    WHEN scope IN ('group:weapon_standard','group:weapon_limited','group:extra:reconstruction_claim')
      OR (scope LIKE 'pool:%' AND EXISTS (SELECT FROM public.pools p WHERE p.pool_id=substr(scope,6)
        AND (p.type IN ('weapon','limited_weapon') OR p.extra_rule_profile='reconstruction_weapon_v1'))) THEN 'weapon'
    WHEN scope LIKE 'pool:%' OR scope LIKE 'group:%' THEN 'characters' ELSE 'inputs' END;
$$;
CREATE OR REPLACE FUNCTION public.claim_statistics_job(p_lease uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE job public.statistics_jobs; cadence integer; dependency_name text; pending boolean; paused boolean;
BEGIN
  SELECT refresh_minutes INTO cadence FROM public.statistics_worker_maintenance WHERE singleton;
  SELECT EXISTS(SELECT FROM statistics_internal.pending) INTO pending;
  SELECT coalesce(retry_at>now(),false) INTO paused FROM statistics_internal.read_backoff WHERE dependency='characters';
  SELECT * INTO job FROM public.statistics_jobs j
    WHERE (revision<>published_revision OR scope_key='global_summary')
      AND (computed_at IS NULL OR next_refresh_at<=now())
      AND (lease_until IS NULL OR lease_until<now()) AND (retry_at IS NULL OR retry_at<=now())
      AND (NOT pending OR statistics_internal.dependency(scope_key) IN ('personal','weapon'))
      AND (NOT paused OR statistics_internal.dependency(scope_key)<>'characters')
    ORDER BY CASE WHEN scope_key LIKE 'owner:%' THEN 0 WHEN scope_key NOT LIKE '%:%' THEN 1
      WHEN statistics_internal.dependency(scope_key)='weapon' THEN 2 ELSE 3 END,
      next_refresh_at,scope_key FOR UPDATE SKIP LOCKED LIMIT 1;
  IF NOT FOUND THEN RETURN NULL; END IF;
  dependency_name:=statistics_internal.dependency(job.scope_key);
  IF dependency_name='personal' AND cadence=15 THEN cadence:=5; END IF;
  UPDATE public.statistics_jobs SET lease_id=p_lease,lease_until=now()+interval '5 minutes',refresh_minutes=cadence
    WHERE scope_key=job.scope_key;
  RETURN jsonb_build_object('scopeKey',job.scope_key,'revision',job.revision,'refreshMinutes',cadence,
    'dependency',dependency_name,'failures',job.failure_count);
END $$;

CREATE FUNCTION public.note_statistics_read(p_dependency text,p_success boolean,p_scope text DEFAULT NULL,p_lease uuid DEFAULT NULL)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
  IF p_dependency='characters' AND NOT EXISTS(SELECT FROM public.statistics_jobs
    WHERE scope_key=p_scope AND lease_id=p_lease AND lease_until>=clock_timestamp()
      AND statistics_internal.dependency(scope_key)='characters') THEN RETURN; END IF;
  UPDATE statistics_internal.read_backoff SET failures=CASE WHEN p_success THEN 0 ELSE failures+1 END,
    retry_at=CASE WHEN NOT p_success THEN now()+make_interval(mins=>least(30,5*(failures+1))) END
    WHERE dependency=p_dependency AND (NOT p_success OR failures>0);
END $$;
CREATE FUNCTION public.statistics_worker_health() RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
  WITH jobs AS (
    SELECT *,revision<>published_revision OR scope_key='global_summary' AS needs_refresh FROM public.statistics_jobs
  ) SELECT jsonb_build_object(
    'pendingInputs',(SELECT count(*) FROM statistics_internal.pending),
    'inputRetryAt',(SELECT retry_at FROM statistics_internal.read_backoff WHERE dependency='inputs'),
    'characterRetryAt',(SELECT retry_at FROM statistics_internal.read_backoff WHERE dependency='characters'),
    'overdue',count(*) FILTER (WHERE needs_refresh AND (computed_at IS NULL OR computed_at<now()-make_interval(mins=>2*refresh_minutes))),
    'failed',count(*) FILTER (WHERE failure_count>0 AND needs_refresh),
    'overdueFiles',(SELECT count(*) FROM public.file_import_jobs WHERE state IN ('queued','running','retry') AND updated_at<now()-interval '10 minutes'),
    'expiredParts',(SELECT count(*) FROM public.file_import_jobs WHERE state='uploading' AND updated_at<now()-interval '35 minutes'),
    'oldestPublicAt',min(computed_at) FILTER (WHERE scope_key NOT LIKE 'owner:%' AND needs_refresh)) FROM jobs;
$$;
REVOKE ALL ON FUNCTION public.statistics_worker_health(),public.note_statistics_read(text,boolean,text,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.statistics_worker_health(),public.note_statistics_read(text,boolean,text,uuid) TO service_role;
NOTIFY pgrst,'reload schema';
COMMIT;
