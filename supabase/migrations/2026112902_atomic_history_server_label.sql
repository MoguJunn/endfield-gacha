BEGIN;

CREATE FUNCTION public.update_history_server_label_atomic(
  p_user_id uuid, p_game_uid text, p_source_scope text, p_source_region text,
  p_server_id text, p_region text, p_merge boolean
) RETURNS jsonb
LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog, public
AS $$
DECLARE
  source_ids bigint[];
  deleted_count integer := 0;
  updated_count integer := 0;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended(p_user_id::text, 8612));

  SELECT array_agg(h.id) INTO source_ids FROM (
    SELECT id FROM public.history
    WHERE user_id = p_user_id AND game_uid = p_game_uid AND (
      p_merge OR (server_scope = p_source_scope AND
        (p_source_scope <> 'legacy' OR coalesce(region, '') = p_source_region))
    )
    ORDER BY id FOR UPDATE
  ) h;

  IF source_ids IS NULL OR NOT EXISTS (
    SELECT 1 FROM public.history WHERE id = ANY(source_ids) AND server_scope = p_source_scope
      AND (p_source_scope <> 'legacy' OR coalesce(region, '') = p_source_region)
  ) THEN
    RAISE EXCEPTION USING ERRCODE = '40001', MESSAGE = 'history_server_scope_changed';
  END IF;

  IF p_merge THEN
    -- Equal sequences with different contents require a decision before any rows can be removed.
    IF EXISTS (
      SELECT 1 FROM public.history h WHERE h.id = ANY(source_ids) AND h.seq_id IS NOT NULL
      GROUP BY h.pool_id, h.seq_id HAVING COUNT(DISTINCT jsonb_build_array(
        h.timestamp, h.rarity, COALESCE(NULLIF(h.character_id, ''), NULLIF(h.character_name, ''), h.item_name),
        h.is_free IS TRUE, h.is_info_book IS TRUE, h.special_type, h.pool_version,
        h.statistics_excluded, h.edit_version
      )) > 1
    ) THEN
      RAISE EXCEPTION USING ERRCODE = '40001', MESSAGE = 'history_server_merge_record_conflict';
    END IF;

    DELETE FROM public.history h USING (
      SELECT id, row_number() OVER (PARTITION BY pool_id, seq_id ORDER BY (server_scope = p_server_id) DESC, id) AS position
      FROM public.history WHERE id = ANY(source_ids) AND seq_id IS NOT NULL
    ) duplicates WHERE h.id = duplicates.id AND duplicates.position > 1;
    GET DIAGNOSTICS deleted_count = ROW_COUNT;
  END IF;

  UPDATE public.history SET server_id = p_server_id, region = p_region, updated_at = now()
  WHERE id = ANY(source_ids);
  GET DIAGNOSTICS updated_count = ROW_COUNT;
  RETURN jsonb_build_object('updated', updated_count, 'deletedDuplicates', deleted_count);
END;
$$;

REVOKE ALL ON FUNCTION public.update_history_server_label_atomic(uuid, text, text, text, text, text, boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.update_history_server_label_atomic(uuid, text, text, text, text, text, boolean) TO service_role;

COMMIT;
