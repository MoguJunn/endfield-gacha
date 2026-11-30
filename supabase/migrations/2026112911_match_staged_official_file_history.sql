BEGIN;

CREATE INDEX history_weak_sequence_candidates ON public.history
  (user_id, game_uid, server_scope, pool_id, timestamp, rarity)
  WHERE seq_id IS NULL OR seq_id ~ '^(endgacha|xlsx):';

-- Assign an official identity to a compatible existing file row. The original
-- staged UPSERT then writes its complete payload to the same physical record.
CREATE FUNCTION public.match_staged_official_file_history(p_owner uuid, p_history jsonb)
RETURNS void LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog, public AS $$
DECLARE
  incoming record;
  candidate bigint;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended(p_owner::text, 8612));
  IF NOT EXISTS (SELECT 1 FROM public.history WHERE user_id = p_owner
    AND (seq_id IS NULL OR seq_id ~ '^(endgacha|xlsx):')) THEN RETURN; END IF;

  FOR incoming IN
    SELECT r.*, coalesce(nullif(btrim(r.server_id), ''), 'legacy') AS scope
    FROM jsonb_to_recordset(p_history) r(game_uid text, server_id text, region text, pool_id text, seq_id text,
      timestamp timestamptz, rarity integer, character_id text, character_name text, item_name text,
      is_free boolean, is_info_book boolean, special_type text)
    WHERE r.special_type IS DISTINCT FROM 'gift' AND r.seq_id IS NOT NULL AND r.seq_id !~ '^(endgacha|xlsx):'
      AND NOT EXISTS (SELECT 1 FROM public.history h WHERE h.user_id = p_owner AND h.game_uid = r.game_uid
        AND h.server_scope = coalesce(nullif(btrim(r.server_id), ''), 'legacy') AND h.pool_id = r.pool_id AND h.seq_id = r.seq_id)
    ORDER BY r.game_uid, r.server_id, r.pool_id, r.seq_id
  LOOP
    SELECT h.id INTO candidate FROM public.history h WHERE h.user_id = p_owner AND h.game_uid = incoming.game_uid
      AND h.server_scope = incoming.scope AND h.pool_id = incoming.pool_id
      AND (incoming.scope <> 'legacy' OR coalesce(h.region, '') = coalesce(incoming.region, ''))
      AND (h.seq_id IS NULL OR h.seq_id ~ '^(endgacha|xlsx):')
      AND h.timestamp = incoming.timestamp AND h.rarity = incoming.rarity
      AND CASE WHEN h.character_id IS NOT NULL AND incoming.character_id IS NOT NULL THEN h.character_id = incoming.character_id
        ELSE coalesce(h.character_name, h.item_name) = coalesce(incoming.character_name, incoming.item_name) END
      AND (NOT h.import_free_status_known OR (h.is_free IS TRUE) = (incoming.is_free IS TRUE))
      AND (h.is_info_book IS TRUE) = (incoming.is_info_book IS TRUE)
      AND h.special_type IS DISTINCT FROM 'gift'
      AND (h.special_type IS NOT DISTINCT FROM incoming.special_type OR (h.special_type IS NULL AND
        (h.seq_id LIKE 'endgacha:%' OR h.record_id LIKE 'endgacha:%' OR h.batch_id LIKE 'endgacha:%')))
    ORDER BY h.import_free_status_known DESC, (h.special_type IS NOT DISTINCT FROM incoming.special_type) DESC, h.id
    LIMIT 1 FOR UPDATE;
    IF FOUND THEN
      UPDATE public.history SET seq_id = incoming.seq_id WHERE id = candidate;
    END IF;
  END LOOP;
END;
$$;
REVOKE ALL ON FUNCTION public.match_staged_official_file_history(uuid,jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.match_staged_official_file_history(uuid,jsonb) TO service_role;

-- Preserve the installed staging, credential, pool-version and task receipt guards.
DO $$
DECLARE
  definition text := pg_get_functiondef('public.commit_official_import_records(uuid,uuid,jsonb,jsonb)'::regprocedure);
  pool_guard text := '  IF EXISTS (' || chr(10) || '    SELECT 1 FROM jsonb_array_elements(v_pools) AS candidate(value)';
  free_update text := 'is_free = EXCLUDED.is_free,';
BEGIN
  definition := replace(definition, chr(13), '');
  IF strpos(definition, pool_guard) = 0 OR strpos(definition, free_update) = 0 THEN
    RAISE EXCEPTION 'Unrecognized official import commit definition';
  END IF;
  definition := replace(definition, pool_guard,
    '  PERFORM public.match_staged_official_file_history(p_user_id, v_history);' || chr(10) || pool_guard);
  EXECUTE replace(definition, free_update, free_update || ' import_free_status_known = true,');
END;
$$;
COMMIT;
