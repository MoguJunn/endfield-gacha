BEGIN;
SET LOCAL lock_timeout='3s';

-- An unchanged snapshot may be months old when the first new upload arrives.
-- Keep the first unpublished change across subsequent uploads and retries.
ALTER TABLE public.statistics_jobs ADD COLUMN pending_since timestamptz;
UPDATE public.statistics_jobs SET pending_since=statement_timestamp()
  WHERE revision<>published_revision;

CREATE FUNCTION statistics_internal.track_pending_since() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
  IF NEW.revision=NEW.published_revision THEN
    NEW.pending_since:=NULL;
  ELSIF TG_OP='INSERT' THEN
    NEW.pending_since:=statement_timestamp();
  ELSE
    NEW.pending_since:=coalesce(OLD.pending_since,statement_timestamp());
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION statistics_internal.track_pending_since() FROM PUBLIC,anon,authenticated,service_role;
CREATE TRIGGER statistics_pending_since
  BEFORE INSERT OR UPDATE OF revision,published_revision ON public.statistics_jobs
  FOR EACH ROW EXECUTE FUNCTION statistics_internal.track_pending_since();

CREATE OR REPLACE FUNCTION public.statistics_worker_health() RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
  WITH jobs AS (
    SELECT *,revision<>published_revision OR scope_key='global_summary' AS needs_refresh,
      CASE WHEN scope_key='global_summary' THEN computed_at ELSE pending_since END AS waiting_from
    FROM public.statistics_jobs
  ) SELECT jsonb_build_object(
    'pendingInputs',(SELECT count(*) FROM statistics_internal.pending),
    'inputRetryAt',(SELECT retry_at FROM statistics_internal.read_backoff WHERE dependency='inputs'),
    'characterRetryAt',(SELECT retry_at FROM statistics_internal.read_backoff WHERE dependency='characters'),
    'overdue',count(*) FILTER (WHERE needs_refresh AND (computed_at IS NULL OR waiting_from<now()-make_interval(mins=>2*refresh_minutes))),
    'failed',count(*) FILTER (WHERE failure_count>0 AND needs_refresh),
    'overdueFiles',(SELECT count(*) FROM public.file_import_jobs WHERE state IN ('queued','running','retry') AND updated_at<now()-interval '10 minutes'),
    'expiredParts',(SELECT count(*) FROM public.file_import_jobs WHERE state='uploading' AND updated_at<now()-interval '35 minutes'),
    'oldestPublicAt',min(computed_at) FILTER (WHERE scope_key NOT LIKE 'owner:%' AND needs_refresh)) FROM jobs;
$$;
REVOKE ALL ON FUNCTION public.statistics_worker_health() FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.statistics_worker_health() TO service_role;
NOTIFY pgrst,'reload schema';
COMMIT;
