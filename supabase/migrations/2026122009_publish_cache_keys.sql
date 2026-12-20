BEGIN;
SET LOCAL lock_timeout='3s';

-- The production gateway preloads safeupdate. Publish each complete generation
-- by its actual key and remove only keys absent from this calculation.
DO $migration$
DECLARE definition text;
BEGIN
  definition:=pg_get_functiondef('statistics_internal.refresh_pools()'::regprocedure);
  definition:=replace(definition,'DELETE FROM public.public_pool_analytics_cache;',
    'PERFORM pg_advisory_xact_lock(7616039104);');
  definition:=replace(definition,'ON pd.pool_id = pc.pool_id;', $sql$ON pd.pool_id = pc.pool_id
  ON CONFLICT (pool_id) DO UPDATE SET
    pool_type=EXCLUDED.pool_type,total_pulls=EXCLUDED.total_pulls,
    total_pulls_with_free=EXCLUDED.total_pulls_with_free,free_pull_count=EXCLUDED.free_pull_count,
    rarity_counts=EXCLUDED.rarity_counts,target_six_star=EXCLUDED.target_six_star,
    offrate_six_star=EXCLUDED.offrate_six_star,avg_pity_six_star=EXCLUDED.avg_pity_six_star,
    avg_pity_five_star=EXCLUDED.avg_pity_five_star,avg_pity_target_six_star=EXCLUDED.avg_pity_target_six_star,
    distribution=EXCLUDED.distribution,first_pull_at=EXCLUDED.first_pull_at,last_pull_at=EXCLUDED.last_pull_at,
    source_version=EXCLUDED.source_version,updated_at=EXCLUDED.updated_at;$sql$);
  definition:=replace(definition,'GET DIAGNOSTICS v_refreshed_count = ROW_COUNT;', $sql$GET DIAGNOSTICS v_refreshed_count = ROW_COUNT;
  DELETE FROM public.public_pool_analytics_cache a WHERE NOT EXISTS (
    SELECT FROM statistics_internal.facts f WHERE f.pool_id=a.pool_id
      AND f.special_type IS DISTINCT FROM 'gift' AND f.is_free IS NOT TRUE
  );$sql$);
  IF strpos(definition,'ON CONFLICT (pool_id)')=0 OR strpos(definition,'a WHERE NOT EXISTS')=0
    OR strpos(definition,'DELETE FROM public.public_pool_analytics_cache;')>0 THEN RAISE EXCEPTION 'Review pool publication'; END IF;
  EXECUTE definition;

  definition:=pg_get_functiondef('statistics_internal.refresh_trends()'::regprocedure);
  definition:=replace(definition,'DELETE FROM public.public_pool_trend_cache;', $sql$DELETE FROM public.public_pool_trend_cache t
    WHERE NOT EXISTS (SELECT FROM pg_temp.public_trend_refresh f
      WHERE (f.metric,f.granularity,f.period_start,f.pool_type,f.pool_id)=
        (t.metric,t.granularity,t.period_start,t.pool_type,t.pool_id));$sql$);
  definition:=replace(definition,'FROM pg_temp.public_trend_refresh;', $sql$FROM pg_temp.public_trend_refresh
  ON CONFLICT (metric,granularity,period_start,pool_type,pool_id) DO UPDATE SET
    value=EXCLUDED.value,source_version=EXCLUDED.source_version,updated_at=EXCLUDED.updated_at;$sql$);
  IF strpos(definition,'ON CONFLICT (metric,')=0 OR strpos(definition,'WHERE NOT EXISTS')=0 THEN RAISE EXCEPTION 'Review trend publication'; END IF;
  EXECUTE definition;
END $migration$;
NOTIFY pgrst,'reload schema';
COMMIT;
