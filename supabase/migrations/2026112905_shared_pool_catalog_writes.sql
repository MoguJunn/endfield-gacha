BEGIN;

ALTER TABLE public.pools ALTER COLUMN user_id DROP NOT NULL;
ALTER TABLE public.pools DROP CONSTRAINT IF EXISTS pools_user_id_fkey;
ALTER TABLE public.pools ADD CONSTRAINT pools_user_id_fkey
  FOREIGN KEY (user_id) REFERENCES public.profiles(id) ON DELETE SET NULL;
REVOKE DELETE ON public.pools FROM anon, authenticated;

CREATE FUNCTION public.save_shared_pool_metadata(p_user_id uuid, p_rows jsonb)
RETURNS integer LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog, public AS $$
DECLARE
  item public.pools;
  changed integer;
  saved integer := 0;
BEGIN
  FOR item IN SELECT r.* FROM jsonb_populate_recordset(NULL::public.pools, p_rows) r ORDER BY r.pool_id LOOP
    INSERT INTO public.pools (user_id, pool_id, name, name_en, type, extra_subtype, extra_rule_profile,
      extra_series_key, extra_series_phase, locked, is_limited_weapon, up_character, description,
      banner_url, start_time, end_time, featured_characters, updated_at)
    VALUES (p_user_id, item.pool_id, item.name, item.name_en, item.type, item.extra_subtype, item.extra_rule_profile,
      item.extra_series_key, item.extra_series_phase, item.locked, item.is_limited_weapon, item.up_character,
      item.description, item.banner_url, item.start_time, item.end_time, item.featured_characters, now())
    ON CONFLICT (pool_id) DO UPDATE SET
      name = EXCLUDED.name, name_en = EXCLUDED.name_en, type = EXCLUDED.type,
      extra_subtype = EXCLUDED.extra_subtype, extra_rule_profile = EXCLUDED.extra_rule_profile,
      extra_series_key = EXCLUDED.extra_series_key, extra_series_phase = EXCLUDED.extra_series_phase,
      locked = CASE WHEN public.pools.user_id = p_user_id THEN EXCLUDED.locked ELSE public.pools.locked END,
      is_limited_weapon = EXCLUDED.is_limited_weapon, up_character = EXCLUDED.up_character,
      description = EXCLUDED.description, banner_url = EXCLUDED.banner_url,
      start_time = EXCLUDED.start_time, end_time = EXCLUDED.end_time,
      featured_characters = EXCLUDED.featured_characters, updated_at = now()
    WHERE public.pools.locked IS NOT TRUE OR public.pools.user_id = p_user_id;
    GET DIAGNOSTICS changed = ROW_COUNT;
    saved := saved + changed;
  END LOOP;
  RETURN saved;
END;
$$;

CREATE FUNCTION public.save_pool_catalog_checked(
  p_pool_id text, p_insert_payload jsonb, p_update_payload jsonb, p_alias_rows jsonb,
  p_pool_character_rows jsonb, p_actor_user_id uuid, p_expected_updated_at timestamptz
) RETURNS void LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog, public AS $$
DECLARE
  current_version timestamptz;
BEGIN
  LOCK TABLE public.pool_id_aliases IN SHARE ROW EXCLUSIVE MODE;
  SELECT updated_at INTO current_version FROM public.pools WHERE pool_id = p_pool_id FOR UPDATE;
  IF FOUND THEN
    IF p_expected_updated_at IS NULL OR current_version IS DISTINCT FROM p_expected_updated_at THEN
      RAISE EXCEPTION USING ERRCODE = '40001', MESSAGE = 'pool_catalog_edit_conflict';
    END IF;
  ELSIF p_expected_updated_at IS NOT NULL THEN
    RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'pool_not_found';
  END IF;

  PERFORM public.admin_save_pool_catalog(p_pool_id, p_insert_payload, p_update_payload,
    p_alias_rows, p_pool_character_rows, p_actor_user_id);
END;
$$;

CREATE FUNCTION public.delete_pool_catalog_checked(p_pool_id text, p_expected_updated_at timestamptz)
RETURNS void LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog, public AS $$
DECLARE
  current_version timestamptz;
BEGIN
  LOCK TABLE public.pool_id_aliases IN SHARE ROW EXCLUSIVE MODE;
  SELECT updated_at INTO current_version FROM public.pools WHERE pool_id = p_pool_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'pool_not_found'; END IF;
  IF current_version IS DISTINCT FROM p_expected_updated_at THEN
    RAISE EXCEPTION USING ERRCODE = '40001', MESSAGE = 'pool_catalog_edit_conflict';
  END IF;
  DELETE FROM public.pool_characters WHERE pool_id = p_pool_id;
  DELETE FROM public.pools WHERE pool_id = p_pool_id;
  PERFORM public.admin_pool_catalog_bump_cache();
END;
$$;

REVOKE ALL ON FUNCTION public.save_pool_catalog_checked(text, jsonb, jsonb, jsonb, jsonb, uuid, timestamptz),
  public.delete_pool_catalog_checked(text, timestamptz), public.save_shared_pool_metadata(uuid, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.save_pool_catalog_checked(text, jsonb, jsonb, jsonb, jsonb, uuid, timestamptz),
  public.delete_pool_catalog_checked(text, timestamptz), public.save_shared_pool_metadata(uuid, jsonb) TO service_role;

COMMIT;
