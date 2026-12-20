BEGIN;
SET LOCAL lock_timeout = '3s';

-- The reconciler counts all accepted rows, including an identical re-import.
-- Compare the actual assignments, including flags and the retained pool version.
DO $migration$
DECLARE
  original text := pg_get_functiondef('public.commit_official_import_records(uuid,uuid,jsonb,jsonb)'::regprocedure);
  revised text;
BEGIN
  revised := regexp_replace(original,
    'special_type = EXCLUDED.special_type,\s+updated_at = NOW\(\);\s+GET DIAGNOSTICS v_history_count = ROW_COUNT;',
    $change$special_type = EXCLUDED.special_type,
    updated_at = NOW()
  WHERE (history.record_id, history.pool_version, history.nick_name, history.rarity,
    history.character_name, history.item_name, history.character_id, history.timestamp,
    history.pity, history.is_free, history.import_free_status_known, history.is_info_book,
    history.is_new, history.is_standard, history.server_id, history.region, history.batch_id, history.special_type)
  IS DISTINCT FROM (EXCLUDED.record_id, COALESCE(EXCLUDED.pool_version,history.pool_version),
    EXCLUDED.nick_name, EXCLUDED.rarity, EXCLUDED.character_name, EXCLUDED.item_name,
    EXCLUDED.character_id, EXCLUDED.timestamp, EXCLUDED.pity, EXCLUDED.is_free, true,
    EXCLUDED.is_info_book, EXCLUDED.is_new, EXCLUDED.is_standard, EXCLUDED.server_id,
    EXCLUDED.region, EXCLUDED.batch_id, EXCLUDED.special_type);
  v_history_count := jsonb_array_length(v_history);$change$);
  IF revised=original OR position('import_free_status_known = true' IN original)=0 THEN
    RAISE EXCEPTION 'Unexpected official history upsert';
  END IF;
  EXECUTE revised;
END $migration$;

-- On busy installations remove the redundant index concurrently before this
-- transaction. Never drop the unique task/ordinal constraint or its index.
DO $$
BEGIN
  IF to_regclass('public.idx_official_import_staged_task') IS NOT NULL THEN
    IF NOT EXISTS (
      SELECT FROM pg_index i JOIN pg_index u ON u.indrelid=i.indrelid
        AND (i.indkey,i.indclass,i.indcollation,i.indoption)=(u.indkey,u.indclass,u.indcollation,u.indoption)
      WHERE i.indexrelid='public.idx_official_import_staged_task'::regclass
        AND i.indrelid='public.official_import_staged_records'::regclass
        AND NOT i.indisunique AND NOT i.indisreplident AND u.indisunique AND u.indisvalid AND u.indisready
        AND i.indpred IS NULL AND u.indpred IS NULL AND i.indexprs IS NULL AND u.indexprs IS NULL
    ) THEN RAISE EXCEPTION 'Verify staged task index coverage'; END IF;
    DROP INDEX public.idx_official_import_staged_task;
  END IF;
END $$;

ALTER TABLE public.history SET (autovacuum_analyze_scale_factor=0.01,autovacuum_vacuum_scale_factor=0.04);
ALTER TABLE public.history ALTER COLUMN pool_id SET STATISTICS 500;
NOTIFY pgrst,'reload schema';
COMMIT;
