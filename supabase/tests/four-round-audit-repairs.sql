BEGIN;
SET LOCAL request.jwt.claim.role = 'service_role';
SET LOCAL work_mem = '16MB';
SET LOCAL TIME ZONE 'Asia/Shanghai';

CREATE FUNCTION pg_temp.check_public_pool() RETURNS void LANGUAGE plpgsql SECURITY INVOKER AS $$
DECLARE row_data jsonb;
BEGIN
  SELECT to_jsonb(p) INTO STRICT row_data FROM public.get_app_visible_pools() p WHERE pool_id = 'audit_shared';
  IF row_data->>'name' IS DISTINCT FROM 'Shared edit' OR row_data->>'roster_status' IS DISTINCT FROM 'partial'
    OR row_data ?| ARRAY['user_id','creator_username','creator_role'] THEN
    RAISE EXCEPTION 'Unexpected public catalog fields for %', current_user;
  END IF;
END;
$$;

CREATE FUNCTION pg_temp.fail_merge_update() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION USING ERRCODE = 'check_violation', MESSAGE = 'fixture update failure after duplicate deletion';
END;
$$;
CREATE TRIGGER fixture_merge_update BEFORE UPDATE ON public.history FOR EACH ROW
WHEN (OLD.game_uid = 'merge-rollback' AND NEW.server_id = '2') EXECUTE FUNCTION pg_temp.fail_merge_update();

DO $$
DECLARE
  a uuid := gen_random_uuid();
  b uuid := gen_random_uuid();
  upload uuid := gen_random_uuid();
  second_upload uuid := gen_random_uuid();
  payload jsonb;
  receipt jsonb;
  mixed jsonb;
  staged_task uuid := gen_random_uuid();
  physical_id bigint;
  boundary_batch jsonb;
  version timestamptz;
BEGIN
  INSERT INTO auth.users(id, email) VALUES (a, 'audit-a@example.test'), (b, 'audit-b@example.test');
  PERFORM public.save_shared_pool_metadata(a, '[{"pool_id":"audit_shared","name":"Shared","type":"limited","locked":false,"is_limited_weapon":true}]');
  PERFORM public.save_shared_pool_metadata(b, '[{"pool_id":"audit_shared","name":"Shared edit","type":"limited","locked":false,"is_limited_weapon":true}]');
  IF NOT EXISTS (SELECT 1 FROM public.pools WHERE pool_id = 'audit_shared' AND user_id = a AND name = 'Shared edit') THEN
    RAISE EXCEPTION 'Shared save must retain creation provenance';
  END IF;
  INSERT INTO public.characters (id, name, rarity, type) VALUES ('audit_shared_character', 'Shared fixture', 6, 'character');
  INSERT INTO public.pool_characters (pool_id, character_id, is_up) VALUES ('audit_shared', 'audit_shared_character', true);
  SET LOCAL ROLE anon;
  PERFORM pg_temp.check_public_pool();
  RESET ROLE;
  PERFORM set_config('request.jwt.claim.sub', b::text, true);
  SET LOCAL ROLE authenticated;
  PERFORM pg_temp.check_public_pool();
  RESET ROLE;
  PERFORM set_config('request.jwt.claim.sub', '', true);

  payload := '[{"record_id":"first","game_uid":"game-a","server_id":"1","region":"cn","pool_id":"audit_shared","seq_id":"1","timestamp":"2026-01-01T00:00:00Z","rarity":4,"item_name":"test","is_standard":false,"is_free":false,"is_new":false,"is_info_book":false}]';
  receipt := public.save_file_history_rows(a, payload || jsonb_build_array((payload->0) || '{"record_id":"second","seq_id":"2"}'), upload, 0);
  IF receipt->>'inserted' <> '2' THEN RAISE EXCEPTION 'Same-time records were lost: %', receipt; END IF;
  receipt := public.save_file_history_rows(a, payload || jsonb_build_array((payload->0) || '{"record_id":"second","seq_id":"2"}'), second_upload, 0);
  IF receipt->>'existing' <> '2' OR receipt->>'inserted' <> '0' THEN RAISE EXCEPTION 'File retry added records: %', receipt; END IF;
  receipt := public.save_file_history_rows(a, jsonb_build_array((payload->0) || '{"game_uid":"game-b"}', (payload->0) || '{"server_id":"2","region":"intl"}'), upload, 1);
  IF receipt->>'inserted' <> '2' THEN RAISE EXCEPTION 'Scoped identities collapsed: %', receipt; END IF;

  FOREACH mixed IN ARRAY ARRAY[
    jsonb_build_array((payload->0)||'{"game_uid":"twice","seq_id":null,"record_id":"one"}', (payload->0)||'{"game_uid":"twice","seq_id":null,"record_id":"two"}'),
    jsonb_build_array((payload->0)||'{"game_uid":"left-uid","record_id":"both"}', (payload->0)||'{"game_uid":"right-uid","record_id":"both"}')
  ] LOOP
    IF public.save_file_history_rows(a,mixed,gen_random_uuid(),0) <> '{"inserted":2,"existing":0,"conflicts":0}'::jsonb
      OR public.save_file_history_rows(a,mixed,gen_random_uuid(),0) <> '{"inserted":0,"existing":2,"conflicts":0}'::jsonb THEN
      RAISE EXCEPTION 'Original two-row import case failed'; END IF;
    IF (SELECT count(*) FROM public.history WHERE user_id=a AND game_uid IN (mixed->0->>'game_uid',mixed->1->>'game_uid')) <> 2 THEN
      RAISE EXCEPTION 'Original two-row import failed readback'; END IF;
  END LOOP;

  mixed := jsonb_build_array((payload->0)||'{"game_uid":"merge-rollback"}', (payload->0)||'{"game_uid":"merge-rollback","server_id":"2"}',
    (payload->0)||'{"game_uid":"merge-rollback","seq_id":"keep-both"}');
  PERFORM public.save_file_history_rows(a,mixed,NULL,NULL);
  BEGIN
    PERFORM public.update_history_server_label_atomic(a,'merge-rollback','1','cn','2','cn',true);
    RAISE EXCEPTION 'Expected injected failure';
  EXCEPTION WHEN check_violation THEN NULL; END;
  IF (SELECT count(*) FROM public.history WHERE user_id=a AND game_uid='merge-rollback' AND server_id='1') <> 2
    OR (SELECT count(*) FROM public.history WHERE user_id=a AND game_uid='merge-rollback' AND server_id='2') <> 1 THEN
    RAISE EXCEPTION 'Failed late update lost source or destination history'; END IF;
  BEGIN
    PERFORM public.update_history_server_label_atomic(a,'merge-rollback','missing','','2','cn',false);
    RAISE EXCEPTION 'Stale original scope accepted';
  EXCEPTION WHEN SQLSTATE 'PT409' THEN IF SQLERRM <> 'history_server_scope_changed' THEN RAISE; END IF; END;

  receipt := public.update_history_server_label_atomic(a, 'game-a', '2', 'intl', '1', 'cn', true);
  IF receipt->>'deletedDuplicates' <> '1' OR (SELECT count(*) FROM public.history WHERE user_id = a AND game_uid = 'game-a') <> 2 THEN
    RAISE EXCEPTION 'Server merge must retain two separate sequences';
  END IF;
  PERFORM public.save_file_history_rows(a, jsonb_build_array((payload->0) || '{"server_id":"2","region":"intl","rarity":5}'), upload, 2);
  BEGIN
    PERFORM public.update_history_server_label_atomic(a, 'game-a', '2', 'intl', '1', 'cn', true);
    RAISE EXCEPTION 'The server merge accepted conflicting contents';
  EXCEPTION WHEN SQLSTATE 'PT409' THEN IF SQLERRM <> 'history_server_merge_record_conflict' THEN RAISE; END IF;
  END;
  IF (SELECT count(*) FROM public.history WHERE user_id = a AND game_uid = 'game-a') <> 3 THEN RAISE EXCEPTION 'Server merge removed history after conflict'; END IF;

  PERFORM public.save_file_history_rows(b, payload, upload, 0);
  receipt := public.save_file_history_rows(b, jsonb_build_array((payload->0) || '{"record_id":"xlsx:first","seq_id":"xlsx:first"}'), second_upload, 0);
  IF receipt->>'existing' <> '1' THEN RAISE EXCEPTION 'First workbook occurrence should match: %', receipt; END IF;
  receipt := public.save_file_history_rows(b, jsonb_build_array((payload->0) || '{"record_id":"xlsx:second","seq_id":"xlsx:second"}'), second_upload, 1);
  IF receipt->>'inserted' <> '1' THEN RAISE EXCEPTION 'The next batch reused a matched row: %', receipt; END IF;
  IF public.save_file_history_rows(b, jsonb_build_array((payload->0) || '{"record_id":"xlsx:second","seq_id":"xlsx:second"}'), second_upload, 1) <> receipt THEN
    RAISE EXCEPTION 'A repeated batch did not return the committed receipt';
  END IF;
  DELETE FROM public.history WHERE user_id = b AND seq_id = 'xlsx:second';
  BEGIN
    PERFORM public.save_file_history_rows(b, jsonb_build_array((payload->0) || '{"record_id":"xlsx:second","seq_id":"xlsx:second"}'), second_upload, 1);
    RAISE EXCEPTION 'Replay returned a receipt for a deleted record';
  EXCEPTION WHEN SQLSTATE 'PT409' THEN IF SQLERRM <> 'file_import_batch_changed' THEN RAISE; END IF;
  END;
  IF jsonb_array_length(public.read_admin_user_history_pools(b)) <> 1 THEN RAISE EXCEPTION 'Admin pool lookup ignored participation'; END IF;
  PERFORM public.merge_ops_automation_schedule(b, '{"jobs":{"pool-schedule":{"enabled":false,"weekdays":[1]}},"note":"audit"}');
  PERFORM public.merge_ops_automation_schedule(b, '{"jobs":{"wiki-catalog":{"enabled":true,"weekdays":[3]}}}');
  IF NOT EXISTS (SELECT 1 FROM public.site_config WHERE key = 'ops_automation_schedule_config'
      AND value::jsonb#>>'{jobs,pool-schedule,enabled}' = 'false'
      AND value::jsonb#>>'{jobs,wiki-catalog,weekdays,0}' = '3'
      AND value::jsonb->>'note' = 'audit') THEN RAISE EXCEPTION 'Schedule patch overwrote a different job'; END IF;
  SELECT updated_at INTO version FROM public.pools WHERE pool_id = 'audit_shared';
  BEGIN
    PERFORM public.delete_pool_catalog_checked('audit_removed_pool', version);
    RAISE EXCEPTION 'Missing catalog delete reported success';
  EXCEPTION WHEN no_data_found THEN NULL;
  END;
  BEGIN
    PERFORM public.delete_pool_catalog_checked('audit_shared', version - interval '1 second');
    RAISE EXCEPTION 'Stale catalog delete succeeded';
  EXCEPTION WHEN SQLSTATE 'PT409' THEN IF SQLERRM <> 'pool_catalog_edit_conflict' THEN RAISE; END IF;
  END;
  mixed := jsonb_build_array(
    (payload->0) || '{"record_id":"endgacha:unknown","seq_id":"endgacha:unknown","import_free_status_known":false,"game_uid":"mixed"}',
    (payload->0) || '{"record_id":"official-one","seq_id":" 1 ","game_uid":"mixed","is_free":true}');
  PERFORM public.save_file_history_rows(a, jsonb_build_array(mixed->1), NULL, NULL);
  receipt := public.save_file_history_rows(a, mixed, gen_random_uuid(), 0);
  IF receipt <> '{"inserted":1,"existing":1,"conflicts":0}' THEN
    RAISE EXCEPTION 'Mixed import used the official row for two occurrences: %', receipt;
  END IF;
  receipt := public.save_file_history_rows(a, mixed, gen_random_uuid(), 0);
  IF receipt <> '{"inserted":0,"existing":2,"conflicts":0}' THEN
    RAISE EXCEPTION 'Second complete upload changed the mixed import: %', receipt;
  END IF;
  receipt := public.save_file_history_rows(a, jsonb_build_array((mixed->1) || '{"record_id":"official-two","seq_id":"2"}'), gen_random_uuid(), 0);
  IF receipt <> '{"inserted":0,"existing":1,"conflicts":0}' OR NOT EXISTS (
    SELECT 1 FROM public.history WHERE user_id = a AND game_uid = 'mixed' AND seq_id = '2' AND is_free AND import_free_status_known
  ) THEN RAISE EXCEPTION 'An omitted TXT flag blocked stronger source evidence: %', receipt; END IF;

  mixed := jsonb_build_array(
    (payload->0) || '{"record_id":"endgacha:old:0","seq_id":"endgacha:old:0","item_name":"fixture-a","game_uid":"kwer"}',
    (payload->0) || '{"record_id":"endgacha:old:1","seq_id":"endgacha:old:1","item_name":"fixture-b","game_uid":"kwer"}');
  PERFORM public.save_file_history_rows(a, mixed, gen_random_uuid(), 0);
  receipt := public.save_file_history_rows(a, jsonb_build_array(
    (mixed->1) || '{"seq_id":"endgacha:new:b"}', (mixed->0) || '{"seq_id":"endgacha:new:a"}'), gen_random_uuid(), 0);
  IF receipt <> '{"inserted":0,"existing":2,"conflicts":0}' THEN
    RAISE EXCEPTION 'Reordered Kwer import duplicated old records: %', receipt;
  END IF;
  mixed := (payload->0) || '{"game_uid":"boundary","seq_id":"endgacha:second","record_id":"endgacha:second"}';
  PERFORM public.save_file_history_rows(a,jsonb_build_array(mixed),gen_random_uuid(),0);
  SELECT jsonb_agg(mixed || jsonb_build_object('seq_id','filler-' || n,'record_id','filler-' || n,'rarity',5))
    INTO boundary_batch FROM generate_series(1,99) n;
  boundary_batch := boundary_batch || jsonb_build_array(mixed || '{"seq_id":"endgacha:first","record_id":"endgacha:first"}');
  PERFORM public.save_file_history_rows(a,boundary_batch,second_upload,3);
  PERFORM public.save_file_history_rows(a,jsonb_build_array(mixed),second_upload,4);
  IF public.save_file_history_rows(a,boundary_batch,upload,3)->>'existing' <> '100'
    OR public.save_file_history_rows(a,jsonb_build_array(mixed),upload,4)->>'existing' <> '1'
    OR (SELECT count(*) FROM public.history WHERE user_id=a AND game_uid='boundary') <> 101 THEN
    RAISE EXCEPTION 'Two Kwer occurrences at rows 100 and 101 consumed the same stored acquisition'; END IF;
  mixed := jsonb_build_array((payload->0) || '{"game_uid":"staged-mix","record_id":"xlsx:mixed","seq_id":"xlsx:mixed"}');
  PERFORM public.save_file_history_rows(a,mixed,gen_random_uuid(),0);
  SELECT id INTO STRICT physical_id FROM public.history WHERE user_id=a AND game_uid='staged-mix';
  mixed := jsonb_build_array((mixed->0) || '{"seq_id":"40","record_id":"official-staged"}',
    (mixed->0) || '{"seq_id":"41","record_id":"official-distinct"}');
  INSERT INTO public.official_import_tasks (id,user_id,source,import_mode,game_uid,server_id,status,access_key_hash,summary)
    VALUES (staged_task,a,'cn','incremental','staged-mix','1','confirming','fixture-staged','{"stagedRecordCount":2}');
  INSERT INTO public.official_import_staged_records (task_id,ordinal,normalized_record)
    SELECT staged_task, position, jsonb_build_object('history',value) FROM jsonb_array_elements(mixed) WITH ORDINALITY r(value,position);
  receipt := public.commit_official_import_records(staged_task,a,'[]',mixed);
  IF receipt->>'savedRecords' <> '2' OR public.commit_official_import_records(staged_task,a,'[]',mixed) <> receipt
    OR (SELECT count(*) FROM public.history WHERE user_id=a AND game_uid='staged-mix') <> 2
    OR NOT EXISTS (SELECT 1 FROM public.history WHERE id=physical_id AND seq_id IN ('40','41') AND import_free_status_known) THEN
    RAISE EXCEPTION 'Official commit duplicated a previous workbook acquisition or lost an official occurrence'; END IF;
  DELETE FROM public.history WHERE user_id = a AND pool_id = 'audit_shared';
  SET LOCAL ROLE anon;
  PERFORM pg_temp.check_public_pool();
  RESET ROLE;
  DELETE FROM auth.users WHERE id = a;
  SET LOCAL ROLE anon;
  PERFORM pg_temp.check_public_pool();
  RESET ROLE;
  PERFORM set_config('request.jwt.claim.sub', b::text, true);
  SET LOCAL ROLE authenticated;
  PERFORM pg_temp.check_public_pool();
  RESET ROLE;
  PERFORM set_config('request.jwt.claim.sub', '', true);
  IF NOT EXISTS (SELECT 1 FROM public.pools WHERE pool_id = 'audit_shared' AND user_id IS NULL)
    OR NOT EXISTS (SELECT 1 FROM public.pool_characters WHERE pool_id = 'audit_shared' AND character_id = 'audit_shared_character' AND is_up)
    OR NOT EXISTS (SELECT 1 FROM public.history WHERE user_id = b AND pool_id = 'audit_shared') THEN
    RAISE EXCEPTION 'Deleting the creator removed shared data';
  END IF;
  IF public.find_auth_account_by_email('AUDIT-B@example.test') IS DISTINCT FROM b THEN RAISE EXCEPTION 'Exact Auth lookup failed'; END IF;
END;
$$;

SET LOCAL session_replication_role = replica;
INSERT INTO auth.users(id, email, created_at)
SELECT gen_random_uuid(), 'audit-directory-' || n || '@example.test', '2026-01-01'::timestamptz + n * interval '1 second'
FROM generate_series(1, 10001) n;
SET LOCAL session_replication_role = origin;

DO $$
DECLARE result jsonb;
BEGIN
  result := public.read_admin_user_directory('audit-directory-', 'all', 'created_at', true, 101, 100);
  IF result->>'total' <> '10001' OR result#>>'{users,0,email}' <> 'audit-directory-10001@example.test'
    OR result#>>'{users,0,profile_exists}' <> 'false' THEN RAISE EXCEPTION 'Admin directory page is incomplete: %', result; END IF;
  PERFORM public.refresh_public_pool_trend_cache();
  IF NOT EXISTS (SELECT 1 FROM public.public_pool_trend_cache WHERE pool_id = 'audit_shared' AND metric = 'pulls' AND value = 1) THEN
    RAISE EXCEPTION 'Public trend publication missing pool bucket';
  END IF;
  IF NOT public.run_statistics_worker_maintenance() THEN RAISE EXCEPTION 'Maintenance did not run'; END IF;
  IF public.run_statistics_worker_maintenance() OR NOT EXISTS (SELECT 1 FROM public.statistics_worker_maintenance WHERE next_run_at > now()) THEN
    RAISE EXCEPTION 'Failed to advance maintenance window';
  END IF;
END;
$$;

SELECT 'shared pool lifecycle, scoped file receipts, merge rollback, Auth directory and publication' AS checked;
ROLLBACK;
