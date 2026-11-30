BEGIN;

CREATE INDEX official_import_staged_akegf_match ON public.official_import_staged_records (task_id, pool_id, seq_id, timestamp)
  WHERE selected_action = 'keep';

-- A current row qualifies only when the exported values agree with a kept,
-- committed official import for the same owner, game account and server.
CREATE FUNCTION public.get_akegf_official_history_evidence(p_owner uuid, p_ids bigint[])
RETURNS TABLE (history_id text, item_type text, raw_min jsonb, history_record jsonb)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog AS $$
  SELECT DISTINCT ON (h.id) h.id::text, s.item_type, s.raw_min, jsonb_build_object(
    'pool_id', h.pool_id, 'seq_id', h.seq_id, 'game_uid', h.game_uid, 'server_scope', h.server_scope,
    'region', h.region, 'timestamp', h.timestamp, 'rarity', h.rarity, 'character_id', h.character_id,
    'item_name', h.item_name, 'character_name', h.character_name, 'special_type', h.special_type,
    'is_free', h.is_free, 'is_new', h.is_new
  )
  FROM public.history h
  JOIN public.official_import_tasks t ON t.user_id = h.user_id AND t.game_uid = h.game_uid
    AND t.status = 'committed'
  JOIN public.official_import_staged_records s ON s.task_id = t.id
    AND s.selected_action = 'keep' AND s.pool_id = h.pool_id AND s.seq_id = h.seq_id
    AND s.timestamp = h.timestamp
  CROSS JOIN LATERAL jsonb_to_record(s.normalized_record->'history') source(
    game_uid text, server_id text, region text, rarity integer,
    character_id text, item_name text, character_name text, special_type text,
    is_free boolean, is_new boolean
  )
  WHERE h.user_id = p_owner AND h.id = ANY(p_ids)
    AND h.game_uid = source.game_uid AND h.server_scope = source.server_id
    AND t.server_id = source.server_id
    AND h.region IS NOT DISTINCT FROM source.region
    AND h.rarity IS NOT DISTINCT FROM source.rarity
    AND h.character_id IS NOT DISTINCT FROM source.character_id
    AND h.item_name IS NOT DISTINCT FROM source.item_name
    AND h.character_name IS NOT DISTINCT FROM source.character_name
    AND h.special_type IS NOT DISTINCT FROM source.special_type
    AND h.is_free = coalesce(source.is_free, false)
    AND h.is_new = coalesce(source.is_new, false)
    AND NOT h.statistics_excluded AND h.edit_version = 1
    AND (h.special_type = 'gift' OR s.raw_min->>'quality' = h.rarity::text)
  ORDER BY h.id, t.committed_at DESC NULLS LAST, s.id DESC;
$$;

REVOKE ALL ON FUNCTION public.get_akegf_official_history_evidence(uuid, bigint[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_akegf_official_history_evidence(uuid, bigint[]) TO service_role;
NOTIFY pgrst, 'reload schema';
COMMIT;
