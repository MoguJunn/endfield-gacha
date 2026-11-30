-- pool_id is unique. Creator attribution and the edit lock do not limit public reads.
CREATE OR REPLACE FUNCTION public.get_app_visible_pools()
RETURNS TABLE (
  pool_id text, name text, name_en text, type text, extra_subtype text,
  extra_rule_profile text, extra_series_key text, extra_series_phase integer,
  locked boolean, is_limited_weapon boolean, created_at timestamptz, updated_at timestamptz,
  up_character text, description text, banner_url text, start_time timestamptz,
  end_time timestamptz, featured_characters text[], roster_status text
)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
  SELECT p.pool_id, p.name, p.name_en, p.type, p.extra_subtype,
    p.extra_rule_profile, p.extra_series_key, p.extra_series_phase,
    p.locked, p.is_limited_weapon, p.created_at, p.updated_at,
    p.up_character, p.description, p.banner_url, p.start_time,
    p.end_time, p.featured_characters, p.roster_status
  FROM public.pools p
  ORDER BY coalesce(p.start_time, p.created_at, p.updated_at, to_timestamp(0)) DESC, p.pool_id;
$$;
