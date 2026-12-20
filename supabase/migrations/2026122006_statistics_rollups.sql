BEGIN;
SET LOCAL lock_timeout='3s';
SET LOCAL search_path=pg_catalog,public;

-- Use the installed v6 projections (also the reference for regression tests).
-- Only the worker uses these private routines. Fail the migration on an unknown
-- projection instead of silently using a different denominator.
CREATE FUNCTION statistics_internal.section(body text,first_marker text,last_marker text,replacement text)
RETURNS text LANGUAGE plpgsql AS $$
DECLARE a integer:=strpos(body,first_marker); b integer:=strpos(body,last_marker);
BEGIN
  IF a=0 OR b<=a THEN RAISE EXCEPTION 'Review statistics projection % / %',first_marker,last_marker; END IF;
  RETURN left(body,a-1)||replacement||substr(body,b);
END $$;
DO $migration$
DECLARE body text; fn text;
BEGIN
  SELECT prosrc INTO STRICT body FROM pg_proc WHERE oid='public.get_global_stats()'::regprocedure;
  body:=statistics_internal.section(body,'WITH trusted_pity','contributor_regions AS', $sql$
    WITH valid_pulls AS MATERIALIZED (
      SELECT * FROM statistics_internal.facts WHERE special_type IS DISTINCT FROM 'gift' AND is_free IS NOT TRUE
    ), $sql$);
  body:=replace(body,'COUNT(*) AS paid_pull_count','sum(vp.n) AS paid_pull_count');
  body:=statistics_internal.section(body,'history_counts AS','valid_counts AS', $sql$
    history_counts AS (
      SELECT sum(n) FILTER (WHERE special_type IS DISTINCT FROM 'gift') AS total_pulls_with_free,
        sum(n) FILTER (WHERE special_type IS DISTINCT FROM 'gift' AND is_free) AS free_pull_count,
        sum(n) FILTER (WHERE special_type='gift') AS gift_total,
        sum(n) FILTER (WHERE special_type='gift' AND rarity=6 AND classified_pool_type='limited') AS char_gift,
        sum(n) FILTER (WHERE special_type='gift' AND rarity=6 AND classified_pool_type='weapon' AND NOT is_standard_calc) AS weapon_gift_limited,
        sum(n) FILTER (WHERE special_type='gift' AND rarity=6 AND classified_pool_type='weapon' AND is_standard_calc) AS weapon_gift_standard
      FROM statistics_internal.facts
    ), type_counts AS MATERIALIZED (
      SELECT classified_pool_type,sum(n) AS total, sum(n) FILTER (WHERE rarity=6) AS six,
        sum(n) FILTER (WHERE rarity=6 AND NOT is_standard_calc) AS six_star_limited,
        sum(n) FILTER (WHERE rarity=6 AND is_standard_calc) AS six_star_standard,
        sum(n) FILTER (WHERE rarity=5) AS five,sum(n) FILTER (WHERE rarity<=4) AS four
      FROM valid_pulls GROUP BY classified_pool_type
    ), $sql$);
  body:=statistics_internal.section(body,'six_star_numbered AS','target_hit_rows AS', $sql$
    six_star_pity AS MATERIALIZED (
      SELECT pool_id,user_id,is_standard_calc,is_target_calc,classified_pool_type,rn,six_star_pity AS pity
      FROM valid_pulls WHERE rarity=6
    ), $sql$);
  body:=statistics_internal.section(body,'(SELECT count(*) FROM trusted_pity', $marker$'avgPity', gap.avg_pity$marker$,
    '(SELECT count(*) FROM valid_pulls WHERE rarity=6 AND has_interval AND six_star_pity IS NULL)), ');
  IF strpos(body,'sum(vp.n)')=0 THEN RAISE EXCEPTION 'Check paid pull counts'; END IF;
  EXECUTE format('CREATE FUNCTION statistics_internal.get_global_stats() RETURNS json LANGUAGE sql AS %L',body);

  SELECT prosrc INTO STRICT body FROM pg_proc WHERE oid='public.get_pool_type_quota_stats()'::regprocedure;
  body:=statistics_internal.section(body,'WITH history_base','character_quota_by_type AS', $sql$
    WITH character_copies AS (
      SELECT classified_pool_type,user_id,item_key,max(rarity) AS rarity,sum(copies)::bigint AS copies
      FROM statistics_internal.copies WHERE item_type NOT IN ('ignored','weapon') GROUP BY 1,2,3
    ), $sql$);
  body:=statistics_internal.section(body,'weapon_quota_by_type AS','pool_types AS', $sql$
    weapon_quota_by_type AS (
      SELECT classified_pool_type,sum(copies*CASE WHEN rarity>=6 THEN 50 WHEN rarity=5 THEN 10 ELSE 0 END) AS aic_quota_direct
      FROM statistics_internal.copies WHERE item_type='weapon' GROUP BY 1
    ), extra_pull_quota_by_type AS (
      SELECT 'extra'::text AS classified_pool_type,sum(copies) AS bond_quota_direct
      FROM statistics_internal.copies WHERE classified_pool_type='extra'
    ), $sql$);
  EXECUTE format('CREATE FUNCTION statistics_internal.get_pool_type_quota_stats() RETURNS json LANGUAGE sql AS %L',body);

  SELECT prosrc INTO STRICT body FROM pg_proc WHERE oid='public.get_contributor_activity_stats(integer)'::regprocedure;
  body:=replace(body,'public.statistics_history','statistics_internal.facts');
  EXECUTE format('CREATE FUNCTION statistics_internal.get_contributor_activity_stats(p_window_days int) RETURNS jsonb LANGUAGE plpgsql AS %L',body);

  SELECT prosrc INTO STRICT body FROM pg_proc WHERE oid='public.get_character_catalog_stats()'::regprocedure;
  body:=statistics_internal.section(body,'valid_history AS','contributors AS','valid_history AS (SELECT * FROM statistics_internal.catalog_items), ');
  body:=replace(body,'COUNT(*)::BIGINT AS copies','sum(h.n)::bigint AS copies');
  body:=replace(body,'WHEN h.rarity >= 6 THEN 50','WHEN h.rarity >= 6 THEN 50*h.n');
  body:=replace(body,'WHEN h.rarity = 5 THEN 10','WHEN h.rarity = 5 THEN 10*h.n');
  body:=replace(body,'COUNT(*)::BIGINT AS bond_quota_direct','coalesce(sum(h.n),0)::bigint AS bond_quota_direct');
  IF strpos(body,'sum(h.n)::bigint AS copies')=0 OR strpos(body,'50*h.n')=0 OR strpos(body,'10*h.n')=0
    OR strpos(body,'coalesce(sum(h.n),0)')=0 THEN RAISE EXCEPTION 'Check catalog copy weights'; END IF;
  EXECUTE format('CREATE FUNCTION statistics_internal.get_character_catalog_stats() RETURNS json LANGUAGE plpgsql AS %L',body);

  SELECT prosrc INTO STRICT body FROM pg_proc WHERE oid='public.get_character_ranking_stats()'::regprocedure;
  body:=replace(body,'public.statistics_history','statistics_internal.ranking_items');
  EXECUTE format('CREATE FUNCTION statistics_internal.get_character_ranking_stats() RETURNS json LANGUAGE plpgsql AS %L',body);

  FOREACH fn IN ARRAY ARRAY['get_global_stats','get_character_ranking_stats','get_character_catalog_stats'] LOOP
    SELECT prosrc INTO STRICT body FROM pg_proc WHERE oid=('public.'||fn||'_cached(integer)')::regprocedure;
    body:=regexp_replace(body,'SELECT count\(\*\) INTO v_current_count FROM public.statistics_history;',
      'SELECT coalesce(sum(n),0) INTO v_current_count FROM statistics_internal.facts;','i');
    body:=replace(body,'public.statistics_history','statistics_internal.facts');
    body:=replace(body,'public.get_','statistics_internal.get_');
    body:=regexp_replace(body,'EXCEPTION WHEN query_canceled THEN','EXCEPTION WHEN query_canceled THEN RAISE;','gi');
    IF strpos(body,'statistics_internal.'||fn||'()')=0 OR strpos(body,'coalesce(sum(n),0)')=0 THEN
      RAISE EXCEPTION 'Review % cache',fn;
    END IF;
    EXECUTE format('CREATE FUNCTION statistics_internal.%I(p_buffer_seconds int) RETURNS json LANGUAGE plpgsql AS %L',fn||'_cached',body);
  END LOOP;

  SELECT prosrc INTO STRICT body FROM pg_proc WHERE oid='public.refresh_public_pool_analytics_cache()'::regprocedure;
  body:=statistics_internal.section(body,'TRUNCATE public.public_pool_analytics_cache','pity_ranges AS', $sql$
    DELETE FROM public.public_pool_analytics_cache;
    WITH visible_history AS MATERIALIZED (
      SELECT * FROM statistics_internal.facts WHERE special_type IS DISTINCT FROM 'gift'
    ), paid_history AS MATERIALIZED (
      SELECT * FROM visible_history WHERE is_free IS NOT TRUE
    ), six_star_pity AS (
      SELECT pool_id,pool_standard AS is_standard_calc,six_star_pity AS pity FROM paid_history WHERE rarity=6
    ), $sql$);
  body:=statistics_internal.section(body,'pool_counts AS','INSERT INTO public.public_pool_analytics_cache', $sql$
    pool_counts AS (
      SELECT pool_id,max(pool_type) AS pool_type,sum(n) AS total_pulls,
        sum(n) FILTER (WHERE rarity<=4) AS four_star,sum(n) FILTER (WHERE rarity=5) AS five_star,
        sum(n) FILTER (WHERE rarity=6) AS six_star,sum(n) FILTER (WHERE rarity=6 AND pool_target) AS target_six_star,
        sum(n) FILTER (WHERE rarity=6 AND pool_standard) AS offrate_six_star,
        min(first_at) AS first_pull_at,max(timestamp) AS last_pull_at,max(updated_at) AS latest_history_update
      FROM paid_history GROUP BY 1
    ), pool_free_counts AS (
      SELECT pool_id,sum(n) AS total_pulls_with_free,sum(n) FILTER (WHERE is_free) AS free_pull_count
      FROM visible_history GROUP BY 1
    ), six_star_avg AS (
      SELECT pool_id,round(avg(pity),2) AS avg_pity_six_star FROM six_star_pity GROUP BY 1
    ), five_star_avg AS (
      SELECT pool_id,round(sum(five_sum)/nullif(sum(five_count),0),2) AS avg_pity_five_star
      FROM paid_history WHERE rarity=5 GROUP BY 1
    ) $sql$);
  EXECUTE format('CREATE FUNCTION statistics_internal.refresh_pools() RETURNS jsonb LANGUAGE plpgsql AS %L',body);

  SELECT prosrc INTO STRICT body FROM pg_proc WHERE oid='public.refresh_public_pool_trend_cache()'::regprocedure;
  body:=statistics_internal.section(body,'WITH daily AS','scopes AS (', $sql$
    WITH daily AS MATERIALIZED (
      SELECT timestamp::date AS day,pool_id,pool_type,sum(n) AS pulls,
        coalesce(sum(n) FILTER (WHERE rarity=6),0) AS six_star,
        coalesce(sum(n) FILTER (WHERE rarity=5),0) AS five_star,max(updated_at) AS latest_update
      FROM statistics_internal.facts WHERE timestamp IS NOT NULL AND special_type IS DISTINCT FROM 'gift' AND is_free IS NOT TRUE
      GROUP BY 1,2,3
    ), $sql$);
  EXECUTE format('CREATE FUNCTION statistics_internal.refresh_trends() RETURNS jsonb LANGUAGE plpgsql AS %L',body);
END $migration$;
DROP FUNCTION statistics_internal.section(text,text,text,text);
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA statistics_internal FROM PUBLIC,anon,authenticated,service_role;
COMMIT;
