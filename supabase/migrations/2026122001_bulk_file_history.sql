BEGIN;

-- Keep the original public signature and receipt fingerprint for previews already in flight.
-- Extend the original fresh-install constraint for LCX. Preserve any additional
-- types permitted by an existing installation, including its NULL semantics.
DO $$
DECLARE rule text;
BEGIN
  SELECT pg_get_expr(conbin,conrelid) INTO rule FROM pg_constraint
    WHERE conrelid='public.history'::regclass AND conname='history_special_type_check' AND contype='c';
  IF rule IS NOT NULL AND position('lcx_unknown_four_star' IN rule)=0 AND position('NULL::text' IN rule)=0 THEN
    ALTER TABLE public.history DROP CONSTRAINT history_special_type_check;
    EXECUTE format($ddl$ALTER TABLE public.history ADD CONSTRAINT history_special_type_check
      CHECK ((%s) OR (rarity=4 AND character_id IS NULL AND special_type IN
        ('lcx_unknown_four_star','lcx_unknown_four_star_excess'))) NOT VALID$ddl$,rule);
  END IF;
END $$;

CREATE OR REPLACE FUNCTION public.save_file_history_rows(p_user_id uuid, p_rows jsonb, p_upload_id uuid, p_batch_no integer)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog, public AS $$
DECLARE
  prior public.file_history_import_batches;
  fingerprint_value text;
  items public.history[];
  selected_ids bigint[];
  reserved bigint[] := '{}';
  changes integer[] := '{}';
  additions integer[] := '{}';
  new_ids bigint[] := '{}';
  matched public.history;
  incoming public.history;
  hit record;
  idx integer;
  conflict_count integer := 0;
  existing_count integer := 0;
  batch_result jsonb;
BEGIN
  IF p_user_id IS NULL OR jsonb_typeof(p_rows) IS DISTINCT FROM 'array' THEN
    RAISE EXCEPTION USING ERRCODE='22023', MESSAGE='invalid_file_history_batch';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(p_user_id::text,8612));
  IF p_upload_id IS NOT NULL THEN
    SELECT md5(jsonb_agg(value - 'updated_at' ORDER BY ord)::text) INTO fingerprint_value
    FROM jsonb_array_elements(p_rows) WITH ORDINALITY e(value,ord);
    SELECT * INTO prior FROM public.file_history_import_batches
    WHERE (user_id,upload_id,batch_no)=(p_user_id,p_upload_id,p_batch_no);
    IF FOUND THEN
      IF prior.invalidated OR prior.fingerprint IS DISTINCT FROM fingerprint_value THEN
        RAISE EXCEPTION USING ERRCODE='40001', MESSAGE='file_import_batch_changed';
      END IF;
      RETURN prior.receipt;
    END IF;
  END IF;

  -- One typed input array. Real sequences and known free flags have first claim.
  SELECT array_agg(jsonb_populate_record(NULL::public.history, e.value || jsonb_build_object(
      'game_uid',nullif(btrim(value->>'game_uid'),''), 'seq_id',nullif(btrim(value->>'seq_id'),''),
      'server_scope',coalesce(nullif(btrim(value->>'server_id'),''),'legacy'),
      'import_free_status_known',coalesce((value->>'import_free_status_known')::boolean,true)))
    ORDER BY p_upload_id IS NOT NULL AND (nullif(btrim(value->>'seq_id'),'') IS NULL OR btrim(value->>'seq_id') ~ '^(endgacha|xlsx):'),
      p_upload_id IS NOT NULL AND coalesce(value->>'import_free_status_known','true')='false',ord)
  INTO items FROM jsonb_array_elements(p_rows) WITH ORDINALITY e(value,ord);
  selected_ids := array_fill(NULL::bigint,ARRAY[coalesce(cardinality(items),0)]);

  -- Lock exact matches as a set before content matching. No matching by character alone.
  FOR hit IN
    WITH inputs AS MATERIALIZED (SELECT * FROM unnest(items) WITH ORDINALITY),
    hits AS (
      SELECT r.ordinality AS i,h AS saved FROM inputs r JOIN public.history h
        ON h.user_id=p_user_id AND h.game_uid=r.game_uid AND h.server_scope=r.server_scope
          AND h.pool_id=r.pool_id AND h.seq_id=r.seq_id
        WHERE r.game_uid IS NOT NULL AND r.seq_id IS NOT NULL FOR UPDATE OF h
    ), legacy AS (
      SELECT r.ordinality AS i,h AS saved FROM inputs r JOIN public.history h
        ON h.user_id=p_user_id AND h.game_uid IS NOT DISTINCT FROM r.game_uid AND h.server_scope=r.server_scope
          AND h.pool_id=r.pool_id AND (h.seq_id=r.seq_id OR (r.seq_id IS NULL AND h.seq_id IS NULL AND h.record_id=r.record_id))
          AND (r.server_scope<>'legacy' OR coalesce(h.region,'')=coalesce(r.region,''))
        WHERE r.game_uid IS NULL OR r.seq_id IS NULL FOR UPDATE OF h
    )
    SELECT * FROM hits UNION ALL (SELECT DISTINCT ON (i) * FROM legacy ORDER BY i,(saved).id)
  LOOP
    idx := hit.i; incoming := items[idx]; matched := hit.saved;
    selected_ids[idx] := matched.id;
    reserved := array_append(reserved,matched.id);
    IF matched.timestamp IS DISTINCT FROM incoming.timestamp OR matched.rarity IS DISTINCT FROM incoming.rarity
      OR (matched.character_id IS NOT NULL AND incoming.character_id IS NOT NULL AND matched.character_id<>incoming.character_id)
      OR ((matched.character_id IS NULL OR incoming.character_id IS NULL)
        AND coalesce(matched.character_name,matched.item_name)<>coalesce(incoming.character_name,incoming.item_name))
      OR ((incoming.special_type IS NOT NULL OR NOT (coalesce(incoming.seq_id,'') LIKE 'endgacha:%'
        OR coalesce(incoming.record_id,'') LIKE 'endgacha:%' OR coalesce(incoming.batch_id,'') LIKE 'endgacha:%'))
        AND matched.special_type IS DISTINCT FROM incoming.special_type)
      OR (incoming.import_free_status_known AND matched.import_free_status_known AND (matched.is_free IS TRUE)<>(incoming.is_free IS TRUE))
      OR (matched.is_info_book IS TRUE)<>(incoming.is_info_book IS TRUE) THEN
      conflict_count := conflict_count + 1;
    ELSE
      existing_count := existing_count + 1;
      IF incoming.import_free_status_known AND NOT matched.import_free_status_known THEN
        changes := array_append(changes,idx);
      END IF;
    END IF;
  END LOOP;

  -- Only ambiguous legacy matches need ordered allocation. Read candidates in one
  -- query, consuming a physical row at most once, including across batch boundaries.
  IF p_upload_id IS NOT NULL THEN
    FOR hit IN
      WITH missing AS MATERIALIZED (
        SELECT s.ordinality AS i,s.*,s.seq_id IS NULL OR s.seq_id ~ '^(endgacha|xlsx):' AS weak,
          coalesce(s.seq_id,'') LIKE 'endgacha:%' OR coalesce(s.record_id,'') LIKE 'endgacha:%'
          OR coalesce(s.batch_id,'') LIKE 'endgacha:%' AS kwer
        FROM unnest(items) WITH ORDINALITY s WHERE selected_ids[s.ordinality] IS NULL
      )
      SELECT r.i, h.id, h.seq_id, h.special_type, h.import_free_status_known, r.kwer
      FROM missing r JOIN public.history h ON h.user_id=p_user_id AND h.pool_id=r.pool_id
        AND h.game_uid IS NOT DISTINCT FROM r.game_uid AND h.server_scope=r.server_scope
        AND h.timestamp=r.timestamp AND h.rarity=r.rarity
      WHERE (r.server_scope<>'legacy' OR coalesce(h.region,'')=coalesce(r.region,''))
        AND ((r.weak AND (h.seq_id !~ '^(endgacha|xlsx):' OR (r.kwer AND (h.seq_id LIKE 'endgacha:%' OR h.record_id LIKE 'endgacha:%'))))
          OR (NOT r.weak AND (h.seq_id IS NULL OR h.seq_id ~ '^(endgacha|xlsx):')))
        AND CASE WHEN h.character_id IS NOT NULL AND r.character_id IS NOT NULL THEN h.character_id=r.character_id
          ELSE coalesce(h.character_name,h.item_name)=coalesce(r.character_name,r.item_name) END
        AND (NOT r.import_free_status_known OR NOT h.import_free_status_known OR (h.is_free IS TRUE)=(r.is_free IS TRUE))
        AND ((r.kwer AND r.special_type IS NULL) OR h.special_type IS NOT DISTINCT FROM r.special_type
          OR (h.special_type IS NULL AND (h.seq_id LIKE 'endgacha:%' OR h.record_id LIKE 'endgacha:%' OR h.batch_id LIKE 'endgacha:%')))
        AND h.special_type IS DISTINCT FROM 'gift' AND r.special_type IS DISTINCT FROM 'gift'
        AND (h.is_info_book IS TRUE)=(r.is_info_book IS TRUE) AND h.id<>ALL(reserved)
        AND NOT EXISTS (SELECT 1 FROM public.file_history_import_matches m WHERE m.user_id=p_user_id
          AND m.upload_id=p_upload_id AND m.history_id=h.id)
      ORDER BY r.i,(h.import_free_status_known AND r.import_free_status_known) DESC,h.id FOR UPDATE OF h
    LOOP
      idx := hit.i;
      CONTINUE WHEN selected_ids[idx] IS NOT NULL OR hit.id=ANY(reserved);
      selected_ids[idx] := hit.id; reserved := array_append(reserved,hit.id);
      existing_count := existing_count+1;
      incoming := items[idx];
      IF hit.seq_id IS NOT NULL AND hit.seq_id !~ '^(endgacha|xlsx):' OR incoming.seq_id IS NULL THEN incoming.seq_id := hit.seq_id; END IF;
      IF hit.kwer AND incoming.special_type IS NULL THEN incoming.special_type := hit.special_type; END IF;
      IF incoming.seq_id IS DISTINCT FROM hit.seq_id OR incoming.special_type IS DISTINCT FROM hit.special_type
          OR (incoming.import_free_status_known AND NOT hit.import_free_status_known) THEN
        items[idx] := incoming; changes := array_append(changes,idx);
      END IF;
    END LOOP;
  END IF;

  IF cardinality(changes)>0 THEN
    UPDATE public.history h SET seq_id=(items[i]).seq_id,
      is_free=CASE WHEN (items[i]).import_free_status_known THEN (items[i]).is_free ELSE h.is_free END,
      import_free_status_known=h.import_free_status_known OR (items[i]).import_free_status_known,
      special_type=coalesce((items[i]).special_type,h.special_type), updated_at=now()
    FROM unnest(changes) c(i) WHERE h.user_id=p_user_id AND h.id=selected_ids[i];
  END IF;
  SELECT ARRAY(SELECT i FROM generate_subscripts(items,1) g(i) WHERE selected_ids[i] IS NULL) INTO additions;
  IF cardinality(additions)>0 THEN
    WITH written AS (
      INSERT INTO public.history(user_id,record_id,pool_id,pool_version,seq_id,game_uid,nick_name,rarity,
        character_name,item_name,character_id,timestamp,pity,is_free,import_free_status_known,is_info_book,
        is_new,is_standard,target_status_explicit,server_id,region,batch_id,special_type,updated_at)
      SELECT p_user_id,r.record_id,r.pool_id,r.pool_version,r.seq_id,r.game_uid,r.nick_name,r.rarity,
        r.character_name,r.item_name,r.character_id,r.timestamp,r.pity,r.is_free IS TRUE,r.import_free_status_known,
        r.is_info_book IS TRUE,r.is_new IS TRUE,r.is_standard,coalesce(r.target_status_explicit,false),
        r.server_id,r.region,r.batch_id,r.special_type,now()
      FROM unnest(items) WITH ORDINALITY r WHERE selected_ids[r.ordinality] IS NULL ORDER BY r.ordinality
      ON CONFLICT DO NOTHING RETURNING id
    ) SELECT ARRAY(SELECT id FROM written) INTO new_ids;
  END IF;
  conflict_count := conflict_count + cardinality(additions)-cardinality(new_ids);
  batch_result := jsonb_build_object('inserted',cardinality(new_ids),'existing',existing_count,'conflicts',conflict_count);
  IF p_upload_id IS NOT NULL THEN
    INSERT INTO public.file_history_import_matches(user_id,upload_id,history_id)
      SELECT p_user_id,p_upload_id,id FROM unnest(reserved || new_ids) u(id) ON CONFLICT DO NOTHING;
    INSERT INTO public.file_history_import_batches(user_id,upload_id,batch_no,fingerprint,receipt)
      VALUES(p_user_id,p_upload_id,p_batch_no,fingerprint_value,batch_result);
  END IF;
  RETURN batch_result;
END;
$$;
REVOKE ALL ON FUNCTION public.save_file_history_rows(uuid,jsonb,uuid,integer) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.save_file_history_rows(uuid,jsonb,uuid,integer) TO service_role;
COMMIT;
