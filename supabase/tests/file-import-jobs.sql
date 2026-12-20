-- Run only inside the disposable baseline smoke database.
BEGIN;
SET LOCAL request.jwt.claim.role = 'service_role';
CREATE TEMP TABLE file_statement_count(kind text);
CREATE FUNCTION pg_temp.count_file_writes() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN INSERT INTO file_statement_count VALUES(TG_OP); RETURN NULL; END $$;
CREATE TRIGGER tally_file_writes AFTER INSERT OR UPDATE ON public.history FOR EACH STATEMENT EXECUTE FUNCTION pg_temp.count_file_writes();
DO $$
DECLARE
  actor uuid := gen_random_uuid(); other_actor uuid := gen_random_uuid();
  upload uuid := gen_random_uuid(); lease uuid := gen_random_uuid(); replacement uuid := gen_random_uuid();
  payload jsonb; last_row jsonb; receipt jsonb; job public.file_import_jobs; old_rev bigint;
BEGIN
  INSERT INTO auth.users(id,email) VALUES(actor,'queue-fixture@example.test'),(other_actor,'other-file@example.test');
  PERFORM public.save_shared_pool_metadata(actor,'[{"pool_id":"file_fixture","name":"Fixture","type":"limited","locked":false}]');
  IF has_table_privilege('authenticated','public.file_import_parts','SELECT')
    OR has_table_privilege('anon','public.file_import_jobs','SELECT')
    OR has_function_privilege('authenticated','public.claim_file_import(uuid)','EXECUTE')
    OR has_function_privilege('anon','public.save_file_history_rows(uuid,jsonb,uuid,integer)','EXECUTE')
    OR NOT has_function_privilege('service_role','public.commit_file_import_batch(uuid,uuid,uuid,integer,jsonb)','EXECUTE') THEN
    RAISE EXCEPTION 'file import grant mismatch';
  END IF;
  SELECT jsonb_agg(jsonb_build_object('record_id','lcx:'||n,'user_id',other_actor,'game_uid','test-file','pool_id','file_fixture',
    'server_id','bilibili','seq_id',n::text,'timestamp','2026-01-01T00:00:00Z','rarity',4,'item_name','fixture','is_free',false,'is_standard',false))
  INTO payload FROM generate_series(1,100) n;
  last_row := jsonb_build_array((payload->0)||'{"seq_id":"101","record_id":"lcx:101","special_type":"lcx_unknown_four_star"}');
  PERFORM public.stage_file_import_part(actor,upload,0,2,101,0,'first');
  PERFORM public.stage_file_import_part(actor,upload,0,2,101,0,'first');
  IF (public.claim_file_import(lease)).upload_id IS NOT NULL THEN RAISE EXCEPTION 'partial file claimed'; END IF;
  BEGIN
    PERFORM public.stage_file_import_part(actor,upload,0,2,101,0,'different');
    RAISE EXCEPTION 'changed part accepted';
  EXCEPTION WHEN SQLSTATE 'PT409' THEN IF SQLERRM <> 'part_changed' THEN RAISE; END IF; END;
  PERFORM public.cancel_file_upload(other_actor,upload);
  PERFORM public.stage_file_import_part(actor,upload,1,2,101,0,'second');
  job := public.claim_file_import(lease);
  IF job.user_id IS DISTINCT FROM actor OR job.next_batch<>0 OR job.bytes_received<>11 THEN RAISE EXCEPTION 'wrong claim'; END IF;
  IF (public.claim_file_import(replacement)).upload_id IS NOT NULL THEN RAISE EXCEPTION 'lease stolen'; END IF;
  SELECT revision INTO old_rev FROM public.statistics_jobs WHERE scope_key='global_summary';
  BEGIN
    PERFORM public.commit_file_import_batch(actor,upload,lease,0,jsonb_set(payload,'{99,rarity}','0'));
    RAISE EXCEPTION 'invalid row accepted';
  EXCEPTION WHEN check_violation THEN NULL; END;
  IF EXISTS(SELECT FROM public.history WHERE user_id=actor) OR EXISTS(SELECT FROM public.file_history_import_batches WHERE user_id=actor)
    OR EXISTS(SELECT FROM public.file_import_jobs WHERE user_id=actor AND next_batch<>0) THEN RAISE EXCEPTION 'batch rollback failed'; END IF;
  receipt := public.commit_file_import_batch(actor,upload,lease,0,payload);
  IF receipt <> '{"inserted":100,"existing":0,"conflicts":0}' OR (SELECT count(*) FROM file_statement_count WHERE kind='INSERT')<>1
    OR (SELECT count(*) FROM public.history WHERE user_id=actor AND game_uid='test-file')<>100
    OR EXISTS(SELECT FROM public.history WHERE user_id=other_actor)
    OR NOT EXISTS(SELECT FROM public.personal_analysis_owner_state WHERE user_id=actor)
    OR NOT EXISTS(SELECT FROM public.personal_analysis_scope_state WHERE user_id=actor AND server_scope='bilibili')
    OR NOT EXISTS(SELECT FROM public.statistics_jobs WHERE scope_key='global_summary' AND revision=old_rev+1)
    OR NOT EXISTS(SELECT FROM public.statistics_jobs WHERE scope_key='pool:file_fixture' AND total_pulls=100) THEN
      RAISE EXCEPTION 'batch ownership or statistics invalidation mismatch %', receipt;
  END IF;
  IF public.finish_file_import(actor,upload,lease,'database_busy',true)<>'retry' THEN RAISE EXCEPTION 'retry expected'; END IF;
  IF (public.claim_file_import(replacement)).upload_id IS NOT NULL THEN RAISE EXCEPTION 'backoff ignored'; END IF;
  UPDATE public.file_import_jobs SET available_at=now() WHERE user_id=actor;
  job := public.claim_file_import(replacement);
  IF job.next_batch IS DISTINCT FROM 1 OR job.inserted<>100 THEN RAISE EXCEPTION 'lost checkpoint'; END IF;
  BEGIN
    PERFORM public.commit_file_import_batch(actor,upload,lease,1,last_row);
    RAISE EXCEPTION 'stale worker advanced checkpoint';
  EXCEPTION WHEN no_data_found THEN NULL; END;
  PERFORM public.renew_file_import(actor,upload,replacement);
  PERFORM public.commit_file_import_batch(actor,upload,replacement,1,last_row);
  IF public.finish_file_import(actor,upload,replacement,NULL,false)<>'completed' THEN RAISE EXCEPTION 'expected success'; END IF;
  IF EXISTS(SELECT FROM public.file_import_parts WHERE user_id=actor) OR (SELECT count(*) FROM public.history WHERE user_id=actor)<>101 THEN
    RAISE EXCEPTION 'cleanup or resume failed'; END IF;
  IF public.stage_file_import_part(actor,upload,1,2,101,0,'second')<>'completed' THEN RAISE EXCEPTION 'lost final response not recoverable'; END IF;
  upload := gen_random_uuid();
  PERFORM public.stage_file_import_part(actor,upload,0,1,1,0,'conflict');
  PERFORM public.claim_file_import(lease);
  PERFORM public.commit_file_import_batch(actor,upload,lease,0,jsonb_set(last_row,'{0,rarity}','5'));
  IF NOT EXISTS(SELECT FROM public.file_import_jobs WHERE upload_id=upload AND state='conflict' AND conflicts=1)
    OR EXISTS(SELECT FROM public.file_import_parts WHERE user_id=actor) THEN RAISE EXCEPTION 'conflict not terminal'; END IF;
  upload := gen_random_uuid();
  PERFORM public.stage_file_import_part(actor,upload,0,1,101,0,'crash');
  PERFORM public.claim_file_import(lease);
  PERFORM public.commit_file_import_batch(actor,upload,lease,0,payload);
  UPDATE public.file_import_jobs SET lease_until=now()-interval '1 second' WHERE upload_id=upload;
  job := public.claim_file_import(replacement);
  IF job.next_batch IS DISTINCT FROM 1 OR job.retries<>1 THEN RAISE EXCEPTION 'crash recovery failed'; END IF;
  DELETE FROM public.history WHERE user_id=actor AND seq_id='1';
  BEGIN
    PERFORM public.commit_file_import_batch(actor,upload,replacement,1,last_row);
    RAISE EXCEPTION 'continued after deletion';
  EXCEPTION WHEN SQLSTATE 'PT409' THEN IF SQLERRM <> 'history_changed' THEN RAISE; END IF; END;
  IF public.finish_file_import(actor,upload,replacement,'database_busy',true)<>'failed' THEN RAISE EXCEPTION 'deleted file retried'; END IF;
  upload := gen_random_uuid();
  PERFORM public.stage_file_import_part(actor,upload,0,2,1,0,'unfinished');
  UPDATE public.file_import_jobs SET updated_at=now()-interval '31 minutes' WHERE upload_id=upload;
  PERFORM public.cleanup_file_imports();
  IF EXISTS(SELECT FROM public.file_import_parts WHERE user_id=actor) THEN RAISE EXCEPTION 'partial file retained'; END IF;
END;
$$;
ROLLBACK;
