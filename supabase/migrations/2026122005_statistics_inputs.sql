BEGIN;
SET LOCAL lock_timeout='3s';
SET LOCAL search_path=pg_catalog,public;

-- Each owner is an independent unit for pity, copy count and history gaps.
-- Only the source versions are durable. A crash empties the unlogged derived
-- tables together and the missing receipts cause a rebuild before publication.
CREATE SCHEMA statistics_internal;
REVOKE ALL ON SCHEMA statistics_internal FROM PUBLIC,anon,authenticated,service_role;
CREATE TABLE statistics_internal.sources (
  user_id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  revision bigint NOT NULL DEFAULT 1
);
CREATE UNLOGGED TABLE statistics_internal.receipts (
  user_id uuid PRIMARY KEY REFERENCES statistics_internal.sources ON DELETE CASCADE,
  revision bigint NOT NULL, catalog text NOT NULL
);
CREATE UNLOGGED TABLE statistics_internal.blocks (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES statistics_internal.receipts ON DELETE CASCADE,
  game_uid text, server_scope text, pool_id text NOT NULL, size integer NOT NULL, tuples json NOT NULL
);
CREATE INDEX blocks_owner ON statistics_internal.blocks(user_id,game_uid,server_scope);
CREATE INDEX blocks_pool ON statistics_internal.blocks(pool_id);
CREATE UNLOGGED TABLE statistics_internal.facts (
  user_id uuid NOT NULL REFERENCES statistics_internal.receipts ON DELETE CASCADE,
  pool_id text NOT NULL, server_id text, region text, rarity integer, special_type text, is_free boolean,
  classified_pool_type text, is_standard_calc boolean, is_target_calc boolean,
  pool_type text, pool_standard boolean, pool_target boolean, rn bigint,
  has_interval boolean, six_star_pity bigint, five_sum bigint, five_count bigint,
  n bigint, first_at timestamptz, timestamp timestamptz, updated_at timestamptz, created_at timestamptz
);
CREATE INDEX facts_owner ON statistics_internal.facts(user_id);
CREATE UNLOGGED TABLE statistics_internal.copies (
  user_id uuid NOT NULL REFERENCES statistics_internal.receipts ON DELETE CASCADE,
  classified_pool_type text, item_key text, item_type text, rarity integer, copies bigint
);
CREATE INDEX copies_owner ON statistics_internal.copies(user_id);
CREATE UNLOGGED TABLE statistics_internal.catalog_items (
  user_id uuid NOT NULL REFERENCES statistics_internal.receipts ON DELETE CASCADE,
  pool_id text, item_name text, rarity integer, n bigint
);
CREATE INDEX catalog_items_owner ON statistics_internal.catalog_items(user_id);
CREATE UNLOGGED TABLE statistics_internal.ranking_items (
  user_id uuid NOT NULL REFERENCES statistics_internal.receipts ON DELETE CASCADE,
  pool_id text, item_name text, character_name text, rarity integer, is_free boolean, special_type text
);
CREATE INDEX ranking_items_owner ON statistics_internal.ranking_items(user_id);

-- The work table exists only to run the same trusted window and interruption
-- rules on a bounded set. The writer truncates it before committing each batch.
CREATE UNLOGGED TABLE statistics_internal.batch AS
  SELECT * FROM public.statistics_history WITH NO DATA;
DO $$
DECLARE name text; definition text;
BEGIN
  FOREACH name IN ARRAY ARRAY['statistics_pity_intervals','statistics_copy_history'] LOOP
    definition := pg_get_viewdef(('public.'||name)::regclass);
    IF position('statistics_history' IN definition)=0 THEN RAISE EXCEPTION 'Verify %',name; END IF;
    EXECUTE format('CREATE VIEW statistics_internal.%I AS %s',name,
      regexp_replace(definition,'(public\.)?statistics_history\M','statistics_internal.batch','g'));
  END LOOP;
END $$;

CREATE FUNCTION statistics_internal.invalidate() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,statistics_internal AS $$
DECLARE changes text;
BEGIN
  changes := CASE TG_OP WHEN 'INSERT' THEN 'SELECT user_id FROM incoming'
    WHEN 'DELETE' THEN 'SELECT user_id FROM outgoing'
    ELSE 'SELECT user_id FROM incoming UNION SELECT user_id FROM outgoing' END;
  EXECUTE 'INSERT INTO statistics_internal.sources AS s(user_id)
    SELECT DISTINCT c.user_id FROM ('||changes||') c JOIN auth.users u ON u.id=c.user_id ORDER BY 1
    ON CONFLICT (user_id) DO UPDATE SET revision=s.revision+1';
  -- Do not retain cached tuples of removed records or newly excluded accounts.
  IF TG_OP<>'INSERT' OR TG_TABLE_NAME='account_statistics_exclusions' THEN
    EXECUTE 'DELETE FROM statistics_internal.receipts WHERE user_id IN ('||changes||')';
  END IF;
  RETURN NULL;
END $$;
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['history','account_statistics_exclusions'] LOOP
    EXECUTE format('CREATE TRIGGER statistics_input_insert AFTER INSERT ON public.%I REFERENCING NEW TABLE AS incoming FOR EACH STATEMENT EXECUTE FUNCTION statistics_internal.invalidate()',t);
    EXECUTE format('CREATE TRIGGER statistics_input_update AFTER UPDATE ON public.%I REFERENCING OLD TABLE AS outgoing NEW TABLE AS incoming FOR EACH STATEMENT EXECUTE FUNCTION statistics_internal.invalidate()',t);
    EXECUTE format('CREATE TRIGGER statistics_input_delete AFTER DELETE ON public.%I REFERENCING OLD TABLE AS outgoing FOR EACH STATEMENT EXECUTE FUNCTION statistics_internal.invalidate()',t);
  END LOOP;
END $$;
INSERT INTO statistics_internal.sources(user_id) SELECT id FROM auth.users;

CREATE FUNCTION statistics_internal.catalog_version() RETURNS text
LANGUAGE sql STABLE SET search_path=pg_catalog,public SET timezone='UTC' AS $$
  SELECT md5(jsonb_build_array(
    (SELECT jsonb_agg(jsonb_build_array(pool_id,type,up_character,extra_rule_profile,extra_series_key,start_time,end_time) ORDER BY pool_id) FROM public.pools),
    (SELECT jsonb_agg(jsonb_build_array(id,name,type) ORDER BY id) FROM public.characters))::text);
$$;
CREATE VIEW statistics_internal.pending AS
  SELECT s.user_id,s.revision FROM statistics_internal.sources s
    LEFT JOIN statistics_internal.receipts r USING(user_id)
    WHERE r.revision IS DISTINCT FROM s.revision OR r.catalog IS DISTINCT FROM (SELECT statistics_internal.catalog_version());

CREATE FUNCTION public.prepare_statistics_inputs(p_limit integer DEFAULT 48) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public SET jit=off SET timezone='UTC'
SET max_parallel_workers_per_gather=0 SET statement_timeout='30s' SET plan_cache_mode=force_custom_plan AS $$
DECLARE owners uuid[]; versions bigint[]; signature text; n integer;
BEGIN
  IF p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 128 THEN RAISE EXCEPTION 'Invalid statistics batch'; END IF;
  IF NOT pg_try_advisory_xact_lock(7616039103) THEN RETURN jsonb_build_object('busy',true); END IF;
  SELECT statistics_internal.catalog_version() INTO signature;
  SELECT array_agg(user_id ORDER BY user_id),array_agg(revision ORDER BY user_id) INTO owners,versions
    FROM (SELECT user_id,revision FROM statistics_internal.pending ORDER BY user_id LIMIT p_limit) q;
  IF owners IS NULL THEN RETURN jsonb_build_object('owners',0,'rows',0); END IF;
  TRUNCATE statistics_internal.batch;
  INSERT INTO statistics_internal.batch SELECT * FROM public.statistics_history h WHERE h.user_id=ANY(owners);
  GET DIAGNOSTICS n=ROW_COUNT;
  ANALYZE statistics_internal.batch;
  DELETE FROM statistics_internal.receipts WHERE user_id=ANY(owners);
  INSERT INTO statistics_internal.receipts SELECT u,v,signature FROM unnest(owners,versions) s(u,v);

  -- The id order and all 16 fields match read_statistics_history_compact_page.
  INSERT INTO statistics_internal.blocks(user_id,game_uid,server_scope,pool_id,size,tuples)
  SELECT user_id,uid,scope,pool_id,count(*),json_agg(json_build_array(id,record_id,user_id,game_uid,
    scope,pool_id,pool_version,character_id,CASE WHEN coalesce(character_id,'')<>'' THEN '' ELSE character_name END,
    rarity,timestamp,seq_id,is_new,is_free,is_info_book,special_type) ORDER BY id)
  FROM (SELECT h.*,nullif(btrim(game_uid),'') AS uid,coalesce(server_scope,server_id,region,'unknown') AS scope,
    (row_number() OVER (PARTITION BY user_id,btrim(game_uid),server_scope,pool_id ORDER BY id)-1)/5000 AS part
    FROM statistics_internal.batch h) b
  GROUP BY user_id,uid,scope,pool_id,part;

  -- Keep the existing global and per-pool classifications distinct. Only
  -- six-star events need their original paid position for the 120-pull rule.
  INSERT INTO statistics_internal.facts
  WITH base AS MATERIALIZED (
    SELECT h.*,p.type,p.up_character,
      p.type IN ('standard','beginner') OR h.pool_id IN ('standard','beginner') AS standard,
      p.type='extra' OR h.pool_id LIKE 'joint_%' OR h.pool_id LIKE 'extra_%' AS extra,
      lower(trim(coalesce(nullif(h.character_name,''),nullif(h.item_name,''),''))) AS label,
      lower(trim(p.up_character)) AS target,
      count(*) FILTER (WHERE special_type IS DISTINCT FROM 'gift' AND is_free IS NOT TRUE) OVER
        (PARTITION BY h.pool_id,h.user_id ORDER BY h.record_id ROWS UNBOUNDED PRECEDING) AS paid_position
    FROM statistics_internal.batch h LEFT JOIN public.pools p ON p.pool_id=h.pool_id
  ), classified AS (
    SELECT b.*,coalesce(label<>'' AND (label LIKE '%'||target||'%' OR target LIKE '%'||label||'%'),false) AS hit,
      CASE WHEN extra THEN 'extra' WHEN type IN ('limited','limited_character') THEN 'limited'
        WHEN type IN ('weapon','limited_weapon') THEN 'weapon' WHEN standard THEN 'standard'
        WHEN split_part(pool_id,'_',1)='special' THEN 'limited'
        WHEN split_part(pool_id,'_',1) IN ('weaponbox','weponbox') THEN 'weapon'
        WHEN is_standard THEN 'standard' ELSE 'limited' END AS kind
    FROM base b
  )
  SELECT h.user_id,h.pool_id,h.server_id,h.region,h.rarity,h.special_type,h.is_free,h.kind,
    CASE WHEN standard THEN true WHEN rarity=6 AND extra THEN false
      WHEN rarity=6 AND up_character<>'' THEN NOT hit ELSE coalesce(is_standard,false) END,
    CASE WHEN rarity<>6 OR standard THEN false WHEN extra THEN true ELSE up_character<>'' AND hit END,
    CASE WHEN extra THEN 'extra' WHEN type IN ('limited','limited_character') OR h.pool_id LIKE 'special_%' THEN 'limited'
      WHEN type IN ('weapon','limited_weapon') OR h.pool_id LIKE 'weapon%' OR h.pool_id LIKE 'wepon%' THEN 'weapon'
      WHEN standard OR is_standard THEN 'standard' ELSE 'limited' END,
    CASE WHEN standard THEN true WHEN rarity=6 AND extra THEN false
      WHEN rarity=6 AND up_character<>'' AND label<>'' THEN NOT hit ELSE coalesce(is_standard,false) END,
    CASE WHEN rarity<>6 OR standard THEN false WHEN extra THEN true
      WHEN up_character<>'' AND label<>'' THEN hit ELSE is_standard IS NOT TRUE END,
    CASE WHEN rarity=6 THEN paid_position END,ti.id IS NOT NULL,ti.six_star_pity,
    sum(ti.five_star_pity)::bigint,count(ti.five_star_pity),count(*),min(h.timestamp),max(h.timestamp),max(h.updated_at),max(h.created_at)
  FROM classified h LEFT JOIN statistics_internal.statistics_pity_intervals ti ON ti.id=h.id AND ti.user_id=h.user_id
  GROUP BY 1,2,3,4,5,6,7,8,9,10,11,12,13,14,15,16,h.timestamp::date;

  INSERT INTO statistics_internal.ranking_items
    SELECT user_id,pool_id,item_name,character_name,rarity,is_free,special_type
    FROM statistics_internal.batch WHERE rarity>=5 AND special_type IS DISTINCT FROM 'gift';
  INSERT INTO statistics_internal.catalog_items
    SELECT user_id,pool_id,item_name,rarity,count(*) FROM statistics_internal.statistics_copy_history
    WHERE special_type IS DISTINCT FROM 'gift' AND item_name<>'' GROUP BY 1,2,3,4;

  INSERT INTO statistics_internal.copies
  WITH items AS (
    SELECT h.user_id,h.rarity,coalesce(nullif(h.character_name,''),nullif(h.item_name,''),'') AS label,
      CASE WHEN p.type='extra' OR h.pool_id LIKE 'joint_%' OR h.pool_id LIKE 'extra_%' THEN 'extra'
        WHEN p.type IN ('limited','limited_character') THEN 'limited' WHEN p.type IN ('weapon','limited_weapon') THEN 'weapon'
        WHEN p.type IN ('standard','beginner') OR h.pool_id IN ('standard','beginner') THEN 'standard'
        WHEN split_part(h.pool_id,'_',1)='special' THEN 'limited'
        WHEN split_part(h.pool_id,'_',1) IN ('weaponbox','weponbox') THEN 'weapon' ELSE 'standard' END AS kind
    FROM statistics_internal.statistics_copy_history h LEFT JOIN public.pools p ON h.pool_id=p.pool_id
    WHERE h.special_type IS DISTINCT FROM 'gift'
  )
  SELECT i.user_id,i.kind,coalesce(c.id::text,lower(trim(label))),
    CASE WHEN label='' OR i.rarity<4 THEN 'ignored' ELSE coalesce(c.type,CASE WHEN kind='weapon' THEN 'weapon' ELSE 'character' END) END,
    i.rarity,count(*) FROM items i LEFT JOIN public.characters c ON lower(c.name)=lower(trim(label))
    GROUP BY 1,2,3,4,5;
  TRUNCATE statistics_internal.batch;
  -- Discard work if a concurrent change has already invalidated its source.
  DELETE FROM statistics_internal.receipts r USING statistics_internal.sources s
    WHERE s.user_id=r.user_id AND r.user_id=ANY(owners) AND s.revision<>r.revision;
  RETURN jsonb_build_object('owners',cardinality(owners),'rows',n);
END $$;
REVOKE ALL ON FUNCTION public.prepare_statistics_inputs(integer) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.prepare_statistics_inputs(integer) TO service_role;

CREATE FUNCTION public.statistics_context_manifest(p_members text[],p_context text[]) RETURNS json
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,statistics_internal SET jit=off AS $$
BEGIN
  IF EXISTS(SELECT FROM pending) THEN RAISE EXCEPTION USING ERRCODE='PT409',MESSAGE='statistics_inputs_changed'; END IF;
  RETURN (WITH contributors AS MATERIALIZED (
    SELECT DISTINCT user_id,game_uid,server_scope FROM blocks WHERE pool_id=ANY(p_members) AND game_uid IS NOT NULL
  ) SELECT coalesce(json_agg(json_build_array(b.id,b.size) ORDER BY b.id),'[]'::json)
    FROM blocks b LEFT JOIN contributors c USING(user_id,game_uid,server_scope)
    WHERE b.pool_id=ANY(p_members) OR (b.pool_id=ANY(p_context) AND c.user_id IS NOT NULL));
END $$;
CREATE FUNCTION public.read_statistics_context_blocks(p_ids bigint[]) RETURNS json
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,statistics_internal SET jit=off AS $$
  SELECT json_agg(json_build_array(b.id,b.tuples) ORDER BY b.id) FROM blocks b
    JOIN receipts r USING(user_id) JOIN sources s USING(user_id)
    WHERE b.id=ANY(p_ids) AND r.revision=s.revision AND cardinality(p_ids) BETWEEN 1 AND 512;
$$;
REVOKE ALL ON FUNCTION public.statistics_context_manifest(text[],text[]),public.read_statistics_context_blocks(bigint[]) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.statistics_context_manifest(text[],text[]),public.read_statistics_context_blocks(bigint[]) TO service_role;
NOTIFY pgrst,'reload schema';
COMMIT;
