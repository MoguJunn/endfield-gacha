BEGIN;

CREATE OR REPLACE FUNCTION public.refresh_public_pool_trend_cache()
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public
SET statement_timeout = '120s'
AS $$
DECLARE
  refreshed_count integer;
  refreshed_at timestamptz := now();
BEGIN
  PERFORM pg_advisory_xact_lock(7616039101);

  CREATE TEMP TABLE public_trend_refresh ON COMMIT DROP AS
  WITH daily AS MATERIALIZED (
    SELECT h.timestamp::date AS day, h.pool_id,
      CASE
        WHEN p.type = 'extra' OR h.pool_id LIKE 'joint_%' OR h.pool_id LIKE 'extra_%' THEN 'extra'
        WHEN p.type IN ('limited', 'limited_character') OR h.pool_id LIKE 'special_%' THEN 'limited'
        WHEN p.type IN ('weapon', 'limited_weapon') OR h.pool_id LIKE 'weapon%' OR h.pool_id LIKE 'wepon%' THEN 'weapon'
        WHEN p.type IN ('standard', 'beginner') OR h.pool_id IN ('standard', 'beginner') THEN 'standard'
        WHEN coalesce(h.is_standard, false) THEN 'standard'
        ELSE 'limited'
      END AS pool_type,
      count(*) AS pulls, count(*) FILTER (WHERE h.rarity = 6) AS six_star,
      count(*) FILTER (WHERE h.rarity = 5) AS five_star, max(h.updated_at) AS latest_update
    FROM public.statistics_history h LEFT JOIN public.pools p ON p.pool_id = h.pool_id
    WHERE h.pool_id IS NOT NULL AND h.timestamp IS NOT NULL
      AND h.special_type IS DISTINCT FROM 'gift' AND h.is_free IS NOT TRUE
    GROUP BY 1, 2, 3
  ), scopes AS (
    SELECT time_bucket.granularity, time_bucket.period_start,
      coalesce(d.pool_type, 'all') AS pool_type, coalesce(d.pool_id, 'all') AS pool_id,
      sum(d.pulls)::bigint AS pulls, sum(d.six_star)::bigint AS six_star,
      sum(d.five_star)::bigint AS five_star, max(d.latest_update) AS latest_update
    FROM daily d CROSS JOIN LATERAL (VALUES
      ('day', d.day), ('week', date_trunc('week', d.day::timestamp)::date)
    ) time_bucket(granularity, period_start)
    GROUP BY time_bucket.granularity, time_bucket.period_start, ROLLUP(d.pool_type, d.pool_id)
  )
  SELECT m.metric, s.granularity, s.period_start, s.pool_type, s.pool_id, m.value,
    md5(concat_ws(':', m.metric, s.granularity, s.period_start::text, s.pool_type, s.pool_id,
      m.value::text, coalesce(s.latest_update::text, ''))) AS source_version
  FROM scopes s CROSS JOIN LATERAL (VALUES
    ('pulls', s.pulls), ('six_star', s.six_star), ('five_star', s.five_star)
  ) m(metric, value);

  -- Row-level writes keep the last complete generation visible to readers until commit.
  DELETE FROM public.public_pool_trend_cache;
  INSERT INTO public.public_pool_trend_cache (metric, granularity, period_start, pool_type, pool_id, value, source_version, updated_at)
  SELECT metric, granularity, period_start, pool_type, pool_id, value, source_version, refreshed_at
  FROM pg_temp.public_trend_refresh;
  GET DIAGNOSTICS refreshed_count = ROW_COUNT;
  DROP TABLE pg_temp.public_trend_refresh;

  RETURN jsonb_build_object('success', true, 'refreshedTrendRows', refreshed_count, 'updatedAt', refreshed_at);
END;
$$;

COMMIT;
