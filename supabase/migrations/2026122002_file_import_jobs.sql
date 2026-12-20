BEGIN;

-- Browser roles only see their own summaries through the authenticated API.
CREATE TABLE public.file_import_jobs (
  user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  upload_id uuid NOT NULL,
  state text NOT NULL DEFAULT 'uploading' CHECK (state IN ('uploading','queued','running','retry','completed','failed','conflict','cancelled')),
  part_count int NOT NULL CHECK(part_count BETWEEN 1 AND 128),
  total int NOT NULL CHECK(total BETWEEN 0 AND 100000),
  supplements int NOT NULL CHECK(supplements BETWEEN 0 AND 10000),
  part_hashes text[] NOT NULL DEFAULT '{}',
  bytes_received int NOT NULL DEFAULT 0 CHECK(bytes_received BETWEEN 0 AND 67108864),
  next_batch int NOT NULL DEFAULT 0,
  inserted int NOT NULL DEFAULT 0,
  existing int NOT NULL DEFAULT 0,
  conflicts int NOT NULL DEFAULT 0,
  retries int NOT NULL DEFAULT 0,
  error_code text,
  lease_id uuid,
  lease_until timestamptz,
  available_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(user_id,upload_id),
  CHECK(total + supplements > 0),
  CHECK(inserted + existing + conflicts <= total)
);
CREATE UNIQUE INDEX file_import_one_active ON public.file_import_jobs(user_id)
  WHERE state IN ('uploading','queued','running','retry');
CREATE INDEX file_import_due ON public.file_import_jobs(available_at,created_at) WHERE state IN ('queued','retry','running');
CREATE INDEX file_import_recent ON public.file_import_jobs(user_id,updated_at DESC);
CREATE TABLE public.file_import_parts (
  user_id uuid NOT NULL, upload_id uuid NOT NULL, part_no int NOT NULL,
  payload text NOT NULL CHECK(octet_length(payload) BETWEEN 1 AND 1048576),
  PRIMARY KEY(user_id,upload_id,part_no),
  FOREIGN KEY(user_id,upload_id) REFERENCES public.file_import_jobs ON DELETE CASCADE
);
ALTER TABLE public.file_import_jobs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.file_import_parts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.file_import_jobs, public.file_import_parts FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.file_import_jobs, public.file_import_parts TO service_role;

CREATE FUNCTION public.stage_file_import_part(p_user_id uuid,p_upload_id uuid,p_part int,p_count int,
  p_total int,p_supplements int,p_payload text) RETURNS text LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
DECLARE j public.file_import_jobs; digest text := encode(sha256(convert_to(p_payload,'UTF8')),'hex');
BEGIN
  IF p_part<0 OR p_part>=p_count OR p_count NOT BETWEEN 1 AND 128 OR octet_length(p_payload) NOT BETWEEN 1 AND 1048576 THEN
    RAISE EXCEPTION 'invalid_part' USING ERRCODE='22023';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(p_user_id::text,8612));
  SELECT * INTO j FROM public.file_import_jobs WHERE user_id=p_user_id AND upload_id=p_upload_id FOR UPDATE;
  IF NOT FOUND THEN
    IF p_part<>0 OR EXISTS(SELECT 1 FROM public.file_history_import_batches WHERE user_id=p_user_id AND upload_id=p_upload_id) THEN
      RAISE EXCEPTION 'stale_upload' USING ERRCODE='40001';
    END IF;
    IF (SELECT count(*) FROM public.file_import_jobs WHERE user_id=p_user_id AND created_at>now()-interval '1 hour')>=30 THEN
      RAISE EXCEPTION 'upload_quota' USING ERRCODE='P0003';
    END IF;
    INSERT INTO public.file_import_jobs(user_id,upload_id,part_count,total,supplements)
      VALUES(p_user_id,p_upload_id,p_count,p_total,p_supplements) RETURNING * INTO j;
  END IF;
  IF (j.part_count,j.total,j.supplements) IS DISTINCT FROM (p_count,p_total,p_supplements)
    OR p_part>cardinality(j.part_hashes) OR j.state='cancelled' THEN
    RAISE EXCEPTION 'upload_changed' USING ERRCODE='40001';
  END IF;
  IF p_part<cardinality(j.part_hashes) THEN
    IF j.part_hashes[p_part+1] IS DISTINCT FROM digest THEN RAISE EXCEPTION 'part_changed' USING ERRCODE='40001'; END IF;
    RETURN j.state;
  END IF;
  IF j.state<>'uploading' THEN RAISE EXCEPTION 'upload_closed' USING ERRCODE='40001'; END IF;
  INSERT INTO public.file_import_parts VALUES(p_user_id,p_upload_id,p_part,p_payload);
  UPDATE public.file_import_jobs SET part_hashes=array_append(part_hashes,digest),updated_at=now(),
    bytes_received=bytes_received+octet_length(p_payload),state=CASE WHEN p_part+1=p_count THEN 'queued' ELSE 'uploading' END
    WHERE user_id=p_user_id AND upload_id=p_upload_id RETURNING state INTO j.state;
  RETURN j.state;
END;
$$;

CREATE FUNCTION public.cancel_file_upload(p_user_id uuid,p_upload_id uuid) RETURNS void
LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
BEGIN
  UPDATE public.file_import_jobs SET state='cancelled',updated_at=now()
    WHERE user_id=p_user_id AND upload_id=p_upload_id AND state='uploading';
  IF FOUND THEN DELETE FROM public.file_import_parts WHERE user_id=p_user_id AND upload_id=p_upload_id; END IF;
END;
$$;

CREATE FUNCTION public.claim_file_import(p_lease uuid) RETURNS public.file_import_jobs
LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
DECLARE j public.file_import_jobs;
BEGIN
  SELECT * INTO j FROM public.file_import_jobs
    WHERE ((state IN ('queued','retry') AND available_at<=now()) OR (state='running' AND lease_until<now()))
    AND created_at>now()-interval '1 day' AND retries<5
    ORDER BY available_at,created_at LIMIT 1 FOR UPDATE SKIP LOCKED;
  IF NOT FOUND THEN RETURN NULL; END IF;
  UPDATE public.file_import_jobs SET state='running',lease_id=p_lease,lease_until=now()+interval '3 minutes',updated_at=now(),
    retries=retries+CASE WHEN state='running' THEN 1 ELSE 0 END
    WHERE user_id=j.user_id AND upload_id=j.upload_id RETURNING * INTO j;
  RETURN j;
END;
$$;

CREATE FUNCTION public.renew_file_import(p_user_id uuid,p_upload_id uuid,p_lease uuid) RETURNS void
LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
BEGIN
  UPDATE public.file_import_jobs SET lease_until=clock_timestamp()+interval '3 minutes',updated_at=clock_timestamp()
    WHERE user_id=p_user_id AND upload_id=p_upload_id AND state='running' AND lease_id=p_lease AND lease_until>clock_timestamp();
  IF NOT FOUND THEN RAISE EXCEPTION 'stale_lease' USING ERRCODE='P0002'; END IF;
  IF EXISTS(SELECT 1 FROM public.file_history_import_batches WHERE user_id=p_user_id AND upload_id=p_upload_id AND invalidated) THEN
    RAISE EXCEPTION 'history_changed' USING ERRCODE='40001';
  END IF;
END;
$$;
REVOKE ALL ON FUNCTION public.renew_file_import(uuid,uuid,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.renew_file_import(uuid,uuid,uuid) TO service_role;

-- The worker never advances the cursor separately from the durable history receipt.
CREATE FUNCTION public.commit_file_import_batch(p_user_id uuid,p_upload_id uuid,p_lease uuid,p_batch_no int,p_rows jsonb)
RETURNS jsonb LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
DECLARE j public.file_import_jobs; result jsonb; n int; a int; b int; c int;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended(p_user_id::text,8612));
  SELECT * INTO j FROM public.file_import_jobs WHERE user_id=p_user_id AND upload_id=p_upload_id
    AND state='running' AND lease_id=p_lease AND lease_until>clock_timestamp() FOR UPDATE;
  IF NOT FOUND OR j.next_batch<>p_batch_no THEN RAISE EXCEPTION 'stale_lease' USING ERRCODE='P0002'; END IF;
  n := jsonb_array_length(p_rows);
  IF n IS NULL OR n<1 OR n<>least(100,j.total-j.inserted-j.existing) THEN RAISE EXCEPTION 'bad_batch_size' USING ERRCODE='22023'; END IF;
  IF EXISTS(SELECT 1 FROM public.file_history_import_batches WHERE user_id=p_user_id AND upload_id=p_upload_id AND invalidated) THEN
    RAISE EXCEPTION 'history_changed' USING ERRCODE='40001';
  END IF;
  result := public.save_file_history_rows(p_user_id,p_rows,p_upload_id,p_batch_no);
  a := (result->>'inserted')::int; b := (result->>'existing')::int; c := (result->>'conflicts')::int;
  IF a+b+c IS DISTINCT FROM n THEN RAISE EXCEPTION 'incomplete_receipt'; END IF;
  UPDATE public.file_import_jobs SET next_batch=next_batch+1,inserted=inserted+a,existing=existing+b,conflicts=conflicts+c,
    state=CASE WHEN c>0 THEN 'conflict' ELSE 'running' END, retries=0,updated_at=clock_timestamp(),
    lease_until=CASE WHEN c=0 THEN clock_timestamp()+interval '3 minutes' END,
    lease_id=CASE WHEN c=0 THEN p_lease END,error_code=CASE WHEN c>0 THEN 'history_conflict' END
    WHERE user_id=p_user_id AND upload_id=p_upload_id;
  IF c>0 THEN DELETE FROM public.file_import_parts WHERE user_id=p_user_id AND upload_id=p_upload_id; END IF;
  RETURN result;
END;
$$;

CREATE FUNCTION public.finish_file_import(p_user_id uuid,p_upload_id uuid,p_lease uuid,p_error text,p_retry boolean)
RETURNS text LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
DECLARE j public.file_import_jobs; next_state text;
BEGIN
  SELECT * INTO j FROM public.file_import_jobs WHERE user_id=p_user_id AND upload_id=p_upload_id
    AND state='running' AND lease_id=p_lease AND lease_until>clock_timestamp() FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'stale_lease' USING ERRCODE='P0002'; END IF;
  IF p_error IS NULL AND (j.inserted+j.existing<>j.total OR j.conflicts<>0) THEN RAISE EXCEPTION 'incomplete_import'; END IF;
  IF EXISTS(SELECT 1 FROM public.file_history_import_batches WHERE user_id=p_user_id AND upload_id=p_upload_id AND invalidated) THEN
    p_error := 'history_changed'; p_retry := false;
  END IF;
  next_state := CASE WHEN p_error IS NULL THEN 'completed' WHEN p_retry AND j.retries<4 THEN 'retry' ELSE 'failed' END;
  UPDATE public.file_import_jobs SET state=next_state,lease_id=NULL,lease_until=NULL,updated_at=now(),error_code=p_error,
    retries=CASE WHEN p_retry THEN retries+1 ELSE retries END, available_at=now()+make_interval(secs=>least(120,5*(1<<least(retries,5))))
    WHERE user_id=p_user_id AND upload_id=p_upload_id;
  IF next_state<>'retry' THEN DELETE FROM public.file_import_parts WHERE user_id=p_user_id AND upload_id=p_upload_id; END IF;
  RETURN next_state;
END;
$$;

CREATE FUNCTION public.cleanup_file_imports() RETURNS void LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
BEGIN
  IF NOT pg_try_advisory_xact_lock(8612,20261220) THEN RETURN; END IF;
  WITH expired AS (
    UPDATE public.file_import_jobs SET state='failed',error_code='expired',lease_id=NULL,lease_until=NULL,updated_at=now()
    WHERE (state='uploading' AND updated_at<now()-interval '30 minutes')
      OR (state IN ('queued','retry','running') AND (lease_until IS NULL OR lease_until<now())
        AND (created_at<=now()-interval '1 day' OR retries>=5)) RETURNING user_id,upload_id
  ) DELETE FROM public.file_import_parts p USING expired e WHERE p.user_id=e.user_id AND p.upload_id=e.upload_id;
  DELETE FROM public.file_import_jobs WHERE state IN ('completed','cancelled','conflict','failed') AND updated_at<now()-interval '7 days';
  DELETE FROM public.file_history_import_matches m WHERE m.created_at<now()-interval '1 day'
    AND NOT EXISTS(SELECT FROM public.file_import_jobs j WHERE j.user_id=m.user_id AND j.upload_id=m.upload_id AND j.state IN ('queued','running','retry'));
  DELETE FROM public.file_history_import_batches b WHERE b.created_at<now()-interval '1 day'
    AND NOT EXISTS(SELECT FROM public.file_import_jobs j WHERE j.user_id=b.user_id AND j.upload_id=b.upload_id AND j.state IN ('queued','running','retry'));
END;
$$;

REVOKE ALL ON FUNCTION public.cancel_file_upload(uuid,uuid),public.stage_file_import_part(uuid,uuid,int,int,int,int,text), public.claim_file_import(uuid),
 public.commit_file_import_batch(uuid,uuid,uuid,int,jsonb),public.finish_file_import(uuid,uuid,uuid,text,boolean),
 public.cleanup_file_imports() FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.cancel_file_upload(uuid,uuid),public.stage_file_import_part(uuid,uuid,int,int,int,int,text), public.claim_file_import(uuid),
 public.commit_file_import_batch(uuid,uuid,uuid,int,jsonb),public.finish_file_import(uuid,uuid,uuid,text,boolean),
 public.cleanup_file_imports() TO service_role;
COMMIT;
