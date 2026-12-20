-- PostgREST 14 retries SQLSTATE 40001 inside the request. A confirmed stale
-- input cannot succeed on replay. Keep the existing message as the error key.
BEGIN;
SET LOCAL lock_timeout = '3s';
DO $migration$
DECLARE
  fn record;
  definition text;
BEGIN
  -- Preserve installation-specific grants, timeouts, owners and search paths.
  -- Only rewrite explicit raises in these business functions. No handler for
  -- real serialization errors or deadlocks is changed.
  FOR fn IN SELECT p.oid, p.proname FROM pg_proc p
    WHERE p.pronamespace='public'::regnamespace AND p.prokind='f'
      AND p.proname IN ('account_revision_inverse','commit_account_data_workbench',
        'commit_account_data_workbench_workspace','commit_official_import_records',
        'delete_pool_catalog_checked','mutate_account_data_workbench_entry',
        'revert_account_data_revision','save_file_history_rows','save_pool_catalog_checked',
        'update_history_record_controlled','validate_account_data_workbench_workspace',
        'stage_file_import_part','renew_file_import','commit_file_import_batch')
      AND p.prosrc LIKE '%40001%'
  LOOP
    definition := regexp_replace(pg_get_functiondef(fn.oid),
      $pattern$ERRCODE\s*=\s*'40001'$pattern$, $replacement$ERRCODE = 'PT409'$replacement$, 'gi');
    IF position('40001' in definition)>0 THEN RAISE EXCEPTION 'Review conflict handling in %',fn.proname; END IF;
    EXECUTE definition;
  END LOOP;
END $migration$;

CREATE OR REPLACE FUNCTION public.update_history_server_label_atomic(
  p_user_id uuid, p_game_uid text, p_source_scope text, p_source_region text,
  p_server_id text, p_region text, p_merge boolean
) RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog, public AS $$
DECLARE
  source_ids bigint[];
  deleted_count integer := 0;
  updated_count integer := 0;
  locked_count integer;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended(p_user_id::text,8612));
  -- Reject stale previews before taking potentially thousands of tuple locks.
  IF NOT EXISTS (SELECT 1 FROM public.history WHERE user_id=p_user_id AND game_uid=p_game_uid
    AND server_scope=p_source_scope AND (p_source_scope<>'legacy' OR coalesce(region,'')=p_source_region)) THEN
    RAISE EXCEPTION USING ERRCODE='PT409',MESSAGE='history_server_scope_changed';
  END IF;
  SELECT array_agg(h.id) INTO source_ids FROM (
    SELECT id FROM public.history WHERE user_id=p_user_id AND game_uid=p_game_uid
      AND (p_merge OR (server_scope=p_source_scope AND (p_source_scope<>'legacy' OR coalesce(region,'')=p_source_region)))
    ORDER BY id FOR UPDATE
  ) h;
  locked_count := cardinality(source_ids);
  IF source_ids IS NULL OR NOT EXISTS (SELECT 1 FROM public.history WHERE id=ANY(source_ids)
    AND server_scope=p_source_scope AND (p_source_scope<>'legacy' OR coalesce(region,'')=p_source_region)) THEN
    RAISE EXCEPTION USING ERRCODE='PT409',MESSAGE='history_server_scope_changed';
  END IF;
  IF p_merge THEN
    IF EXISTS (SELECT 1 FROM public.history h WHERE h.id=ANY(source_ids) AND h.seq_id IS NOT NULL
      GROUP BY h.pool_id,h.seq_id HAVING count(DISTINCT jsonb_build_array(
        h.timestamp,h.rarity,coalesce(nullif(h.character_id,''),nullif(h.character_name,''),h.item_name),
        h.is_free IS TRUE,h.is_info_book IS TRUE,h.special_type,h.pool_version,h.statistics_excluded,h.edit_version))>1) THEN
      RAISE EXCEPTION USING ERRCODE='PT409',MESSAGE='history_server_merge_record_conflict';
    END IF;
    DELETE FROM public.history h USING (
      SELECT id,row_number() OVER (PARTITION BY pool_id,seq_id ORDER BY (server_scope=p_server_id) DESC,id) AS pos
      FROM public.history WHERE id=ANY(source_ids) AND seq_id IS NOT NULL
    ) d WHERE h.id=d.id AND d.pos>1;
    GET DIAGNOSTICS deleted_count=ROW_COUNT;
  END IF;
  IF EXISTS (SELECT 1 FROM public.history WHERE id=ANY(source_ids)
    AND (server_id,region) IS DISTINCT FROM (p_server_id,p_region)) THEN
    UPDATE public.history SET server_id=p_server_id,region=p_region,updated_at=now()
      WHERE id=ANY(source_ids) AND (server_id,region) IS DISTINCT FROM (p_server_id,p_region);
    GET DIAGNOSTICS updated_count=ROW_COUNT;
  END IF;
  RETURN jsonb_build_object('updated',updated_count,'deletedDuplicates',deleted_count,
    'unchanged',locked_count-deleted_count-updated_count);
END $$;
REVOKE ALL ON FUNCTION public.update_history_server_label_atomic(uuid,text,text,text,text,text,boolean) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.update_history_server_label_atomic(uuid,text,text,text,text,text,boolean) TO service_role;
NOTIFY pgrst,'reload schema';
COMMIT;
