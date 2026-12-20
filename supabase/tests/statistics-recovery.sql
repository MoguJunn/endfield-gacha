-- Disposable baseline database only. All fixtures and publications roll back.
BEGIN;
SET LOCAL request.jwt.claim.role = 'service_role';
DO $$
DECLARE
  actor uuid:=gen_random_uuid(); peer uuid:=gen_random_uuid(); before_revision bigint;
  result jsonb; manifest jsonb; blocks jsonb; sample_ids bigint[]; expected jsonb; fn text; pending_at timestamptz;
  lease uuid:=gen_random_uuid(); replacement uuid:=gen_random_uuid(); job jsonb;
BEGIN
  IF has_function_privilege('anon','public.prepare_statistics_inputs(integer)','EXECUTE')
    OR has_function_privilege('authenticated','public.read_statistics_context_blocks(bigint[])','EXECUTE')
    OR has_schema_privilege('authenticated','statistics_internal','USAGE') THEN RAISE EXCEPTION 'statistics input access'; END IF;
  INSERT INTO auth.users(id,email) VALUES(actor,'stats-fixture@example.test'),(peer,'stats-peer@example.test');
  INSERT INTO public.pools(user_id,pool_id,name,type,up_character) VALUES
    (actor,'stats_before','Before','limited','A'),(actor,'stats_current','Current','limited','A'),(actor,'stats_w','Weapon','weapon','W');
  INSERT INTO public.history(user_id,pool_id,server_id,region,game_uid,seq_id,record_id,rarity,timestamp,character_name,is_free,special_type)
    SELECT actor,'stats_before','1','cn','g',n::text,'first'||n,4,'2026-01-01'::timestamptz+n*interval '1 second','C',false,NULL FROM generate_series(1,65) n;
  INSERT INTO public.history(user_id,pool_id,server_id,region,game_uid,seq_id,record_id,rarity,timestamp,character_name,is_free,special_type) VALUES
    (actor,'stats_current','1','cn','g','66','six',6,'2026-01-02','A',false,NULL),
    (actor,'stats_current','1','cn','g','67','free',5,'2026-01-03','B',true,NULL),
    (actor,'stats_current','1','cn','g','68','given',6,'2026-01-04','A',false,'gift'),
    (actor,'stats_before','bilibili','cn','g','1','b',5,'2026-01-01','B',false,NULL),
    (actor,'stats_w','1','cn','g','69','weapon',6,'2026-01-04','W',false,NULL),
    (peer,'stats_before','1','cn','g','1','peer',4,'2026-01-01','C',false,NULL);
  UPDATE public.history SET item_name=character_name WHERE user_id=actor;
  SELECT revision INTO before_revision FROM public.statistics_jobs WHERE scope_key='global_summary';
  result:=public.update_history_server_label_atomic(actor,'g','1','cn','1','cn',false);
  IF result->>'unchanged'<>'69' OR result->>'updated'<>'0' OR before_revision IS DISTINCT FROM
    (SELECT revision FROM public.statistics_jobs WHERE scope_key='global_summary') THEN RAISE EXCEPTION 'unchanged label invalidated data'; END IF;
  UPDATE public.statistics_jobs SET revision=published_revision,pending_since=NULL WHERE scope_key='global_summary';
  UPDATE public.statistics_jobs SET revision=revision+1 WHERE scope_key='global_summary';
  SELECT pending_since INTO pending_at FROM public.statistics_jobs WHERE scope_key='global_summary';
  IF pending_at IS NULL THEN RAISE EXCEPTION 'missing pending timestamp'; END IF;
  UPDATE public.statistics_jobs SET revision=revision+1 WHERE scope_key='global_summary';
  IF (SELECT pending_since FROM public.statistics_jobs WHERE scope_key='global_summary') IS DISTINCT FROM pending_at
    THEN RAISE EXCEPTION 'pending timestamp reset'; END IF;
  UPDATE public.statistics_jobs SET published_revision=revision WHERE scope_key='global_summary';
  IF (SELECT pending_since FROM public.statistics_jobs WHERE scope_key='global_summary') IS NOT NULL
    THEN RAISE EXCEPTION 'pending timestamp not cleared'; END IF;
  PERFORM public.prepare_statistics_inputs(1);
  IF NOT EXISTS(SELECT FROM statistics_internal.pending) THEN RAISE EXCEPTION 'missing checkpoint'; END IF;
  WHILE (public.prepare_statistics_inputs(48)->>'owners')::int>0 LOOP END LOOP;
  manifest:=public.statistics_context_manifest(ARRAY['stats_current'],ARRAY['stats_before'])::jsonb;
  SELECT array_agg((v->>0)::bigint) INTO sample_ids FROM jsonb_array_elements(manifest) v;
  blocks:=public.read_statistics_context_blocks(sample_ids)::jsonb;
  IF jsonb_array_length(blocks)<>2 OR (SELECT sum(jsonb_array_length(v->1)) FROM jsonb_array_elements(blocks) v)<>68
    OR NOT EXISTS (SELECT FROM statistics_internal.facts WHERE pool_id='stats_current' AND six_star_pity=66)
    OR (SELECT sum(n) FROM statistics_internal.facts) IS DISTINCT FROM (SELECT count(*)::numeric FROM public.statistics_history)
    THEN RAISE EXCEPTION 'account, scope, or inherited pity mismatch'; END IF;
  UPDATE public.history SET statistics_excluded=true WHERE user_id=peer;
  BEGIN
    PERFORM public.statistics_context_manifest(ARRAY['stats_current'],ARRAY['stats_before']);
    RAISE EXCEPTION 'accepted incomplete inputs';
  EXCEPTION WHEN SQLSTATE 'PT409' THEN IF SQLERRM<>'statistics_inputs_changed' THEN RAISE; END IF; END;
  result:=public.prepare_statistics_inputs(48);
  IF result->>'owners'<>'1' OR EXISTS (SELECT FROM statistics_internal.facts WHERE user_id=peer)
    OR public.read_statistics_context_blocks(sample_ids)::jsonb IS DISTINCT FROM blocks THEN RAISE EXCEPTION 'incremental input mismatch'; END IF;

  FOREACH fn IN ARRAY ARRAY['get_global_stats','get_pool_type_quota_stats','get_character_catalog_stats','get_character_ranking_stats'] LOOP
    EXECUTE format('SELECT public.%I()::jsonb,statistics_internal.%I()::jsonb',fn,fn) INTO expected,result;
    IF result IS DISTINCT FROM expected THEN RAISE EXCEPTION 'projection changed %',fn; END IF;
  END LOOP;
  DELETE FROM public.stats_cache;
  expected:=public.get_global_stats_cached(0)::jsonb;
  DELETE FROM public.stats_cache;
  result:=statistics_internal.get_global_stats_cached(0)::jsonb;
  IF result IS DISTINCT FROM expected THEN RAISE EXCEPTION 'global activity, region or quota mismatch'; END IF;
  PERFORM public.refresh_public_pool_analytics_cache();
  SELECT jsonb_agg(to_jsonb(a) ORDER BY pool_id) INTO expected FROM public.public_pool_analytics_cache a;
  PERFORM statistics_internal.refresh_pools();
  IF expected IS DISTINCT FROM (SELECT jsonb_agg(to_jsonb(a) ORDER BY pool_id) FROM public.public_pool_analytics_cache a)
    THEN RAISE EXCEPTION 'public pool projection changed'; END IF;
  PERFORM public.refresh_public_pool_trend_cache();
  SELECT jsonb_agg(to_jsonb(a) ORDER BY metric,granularity,period_start,pool_type,pool_id) INTO expected FROM public.public_pool_trend_cache a;
  PERFORM statistics_internal.refresh_trends();
  IF expected IS DISTINCT FROM (SELECT jsonb_agg(to_jsonb(a) ORDER BY metric,granularity,period_start,pool_type,pool_id) FROM public.public_pool_trend_cache a)
    THEN RAISE EXCEPTION 'public trend projection changed'; END IF;
  UPDATE public.statistics_jobs SET retry_at=now()+interval '1 day';
  UPDATE public.statistics_jobs SET retry_at=NULL,revision=revision+1,next_refresh_at=now() WHERE scope_key IN ('pool:stats_current','pool:stats_before');
  job:=public.claim_statistics_job(lease);
  IF job->>'dependency' IS DISTINCT FROM 'characters' THEN RAISE EXCEPTION 'character dependency missing'; END IF;
  IF NOT EXISTS (SELECT FROM public.statistics_jobs WHERE scope_key=job->>'scopeKey'
    AND lease_id=lease AND lease_until=now()+interval '15 minutes') THEN RAISE EXCEPTION 'wrong character lease'; END IF;
  PERFORM public.note_statistics_read('characters',false,job->>'scopeKey',lease);
  PERFORM public.fail_statistics_job(job->>'scopeKey',lease);
  IF public.claim_statistics_job(replacement) IS NOT NULL THEN RAISE EXCEPTION 'repeated shared read'; END IF;
  UPDATE public.statistics_jobs SET retry_at=NULL,next_refresh_at=now(),revision=revision+1 WHERE scope_key='pool:stats_w';
  job:=public.claim_statistics_job(lease);
  IF job->>'dependency' IS DISTINCT FROM 'weapon' THEN RAISE EXCEPTION 'weapon starvation'; END IF;
  IF NOT EXISTS (SELECT FROM public.statistics_jobs WHERE scope_key='pool:stats_w'
    AND lease_id=lease AND lease_until=now()+interval '5 minutes') THEN RAISE EXCEPTION 'wrong weapon lease'; END IF;
  PERFORM public.defer_statistics_job(job->>'scopeKey',lease);
  IF EXISTS(SELECT FROM public.statistics_jobs WHERE scope_key='pool:stats_w' AND failure_count<>0) THEN RAISE EXCEPTION 'penalized yield'; END IF;
  UPDATE public.statistics_jobs SET retry_at=NULL WHERE scope_key='pool:stats_w';
  job:=public.claim_statistics_job(lease);
  UPDATE public.statistics_jobs SET lease_until=now()-interval '1 second' WHERE scope_key='pool:stats_w';
  job:=public.claim_statistics_job(replacement);
  IF public.publish_statistics_snapshot('pool:stats_w',(job->>'revision')::bigint,lease,'{}','fixture') THEN RAISE EXCEPTION 'stolen lease'; END IF;
  UPDATE public.statistics_jobs SET revision=revision+1 WHERE scope_key='pool:stats_w';
  IF public.publish_statistics_snapshot('pool:stats_w',(job->>'revision')::bigint,replacement,'{}','fixture') THEN RAISE EXCEPTION 'stale result'; END IF;
  UPDATE public.public_pool_trend_cache SET updated_at='2025-01-01';
  UPDATE public.statistics_jobs SET lease_id=lease,lease_until=now()+interval '1 minute' WHERE scope_key='public_trends';
  IF public.compute_and_publish_legacy_statistics('public_trends',-1,lease,'fixture')
    OR EXISTS (SELECT FROM public.public_pool_trend_cache WHERE updated_at<>'2025-01-01') THEN RAISE EXCEPTION 'invalidated trends published'; END IF;
END $$;
ROLLBACK;
