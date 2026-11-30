BEGIN;

ALTER TABLE public.history ADD COLUMN target_status_explicit boolean NOT NULL DEFAULT false;
ALTER TABLE public.history ADD COLUMN import_free_status_known boolean NOT NULL DEFAULT true;

-- The original primary key can survive migration 053 on a fresh schema.
-- Keep the database row ID as the primary key and let the scoped sequence constraint enforce pull identity.
DO $$
DECLARE prior record;
BEGIN
  FOR prior IN
    SELECT conname FROM pg_constraint WHERE conrelid = 'public.history'::regclass AND contype IN ('p', 'u')
      AND conkey = ARRAY[(SELECT attnum FROM pg_attribute WHERE attrelid = 'public.history'::regclass AND attname = 'user_id'),
        (SELECT attnum FROM pg_attribute WHERE attrelid = 'public.history'::regclass AND attname = 'record_id')]
  LOOP
    EXECUTE format('ALTER TABLE public.history DROP CONSTRAINT %I', prior.conname);
  END LOOP;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.history'::regclass AND contype = 'p') THEN
    ALTER TABLE public.history ADD PRIMARY KEY (id);
  END IF;
END;
$$;

CREATE INDEX history_file_import_candidates ON public.history (user_id, game_uid, server_scope, pool_id, timestamp, rarity);
CREATE INDEX history_legacy_import_identity ON public.history (user_id, record_id)
  WHERE game_uid IS NULL OR seq_id IS NULL;

CREATE TABLE public.file_history_import_batches (
  user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  upload_id uuid NOT NULL,
  batch_no integer NOT NULL,
  fingerprint text NOT NULL,
  receipt jsonb NOT NULL,
  invalidated boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, upload_id, batch_no)
);

CREATE TABLE public.file_history_import_matches (
  user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  upload_id uuid NOT NULL,
  history_id bigint NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, upload_id, history_id)
);
CREATE INDEX file_history_import_matches_by_record ON public.file_history_import_matches (user_id, history_id);

ALTER TABLE public.file_history_import_batches ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.file_history_import_matches ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.file_history_import_batches, public.file_history_import_matches FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, DELETE ON public.file_history_import_batches, public.file_history_import_matches TO service_role;

CREATE FUNCTION public.invalidate_file_history_import_receipts() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
BEGIN
  UPDATE public.file_history_import_batches b SET invalidated = true
  WHERE NOT b.invalidated AND EXISTS (
    SELECT 1 FROM removed_history h JOIN public.file_history_import_matches m
      ON m.user_id = h.user_id AND m.history_id = h.id
    WHERE m.user_id = b.user_id AND m.upload_id = b.upload_id
  );
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION public.invalidate_file_history_import_receipts() FROM PUBLIC, anon, authenticated;

CREATE TRIGGER invalidate_file_history_import_receipts
AFTER DELETE ON public.history REFERENCING OLD TABLE AS removed_history
FOR EACH STATEMENT EXECUTE FUNCTION public.invalidate_file_history_import_receipts();

CREATE FUNCTION public.save_file_history_rows(p_user_id uuid, p_rows jsonb, p_upload_id uuid, p_batch_no integer)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog, public
AS $$
DECLARE
  incoming public.history;
  matched public.history;
  raw jsonb;
  inserted integer := 0;
  existing integer := 0;
  conflicts integer := 0;
  changed integer;
  scope text;
  incoming_id bigint;
  weak_sequence boolean;
  next_sequence text;
  kwer_source boolean;
  known_free boolean;
  known_special boolean;
  prior_batch public.file_history_import_batches;
  reserved_ids bigint[];
  result jsonb;
  input_fingerprint text := md5((SELECT jsonb_agg(value - 'updated_at') FROM jsonb_array_elements(p_rows))::text);
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended(p_user_id::text, 8612));
  IF p_upload_id IS NOT NULL THEN
    DELETE FROM public.file_history_import_batches WHERE user_id = p_user_id AND created_at < now() - interval '1 day';
    DELETE FROM public.file_history_import_matches WHERE user_id = p_user_id AND created_at < now() - interval '1 day';
    SELECT * INTO prior_batch FROM public.file_history_import_batches
    WHERE user_id = p_user_id AND upload_id = p_upload_id AND batch_no = p_batch_no;
    IF FOUND THEN
      IF prior_batch.invalidated OR prior_batch.fingerprint IS DISTINCT FROM input_fingerprint THEN
        RAISE EXCEPTION USING ERRCODE = '40001', MESSAGE = 'file_import_batch_changed';
      END IF;
      RETURN prior_batch.receipt;
    END IF;

    SELECT coalesce(array_agg(h.id), '{}') INTO reserved_ids
    FROM jsonb_to_recordset(p_rows) r (game_uid text, server_id text, pool_id text, seq_id text, record_id text, region text)
    CROSS JOIN LATERAL (SELECT nullif(btrim(r.game_uid), '') AS uid,
      coalesce(nullif(btrim(r.server_id), ''), 'legacy') AS scope,
      nullif(btrim(r.seq_id), '') AS seq) input
    JOIN public.history h ON h.user_id = p_user_id AND h.pool_id = r.pool_id AND h.server_scope = input.scope
      AND (h.game_uid = input.uid OR (h.game_uid IS NULL AND input.uid IS NULL))
      AND (h.seq_id = input.seq OR (input.seq IS NULL AND h.seq_id IS NULL AND h.record_id = r.record_id))
      AND (input.scope <> 'legacy' OR (input.uid IS NOT NULL AND input.seq IS NOT NULL) OR coalesce(h.region, '') = coalesce(r.region, ''));
  END IF;
  -- Reserve official identities before a legacy content match can consume them.
  FOR raw IN
    SELECT entry.value FROM jsonb_array_elements(p_rows) WITH ORDINALITY entry(value, position)
    ORDER BY CASE WHEN p_upload_id IS NULL THEN 0
      WHEN nullif(btrim(entry.value->>'seq_id'), '') IS NULL OR btrim(entry.value->>'seq_id') ~ '^(endgacha|xlsx):' THEN 1
      ELSE 0 END,
      CASE WHEN p_upload_id IS NOT NULL AND entry.value->>'import_free_status_known' = 'false' THEN 1 ELSE 0 END,
      entry.position
  LOOP
    incoming := jsonb_populate_record(NULL::public.history, raw);
    incoming.seq_id := nullif(btrim(incoming.seq_id), '');
    incoming.game_uid := nullif(btrim(incoming.game_uid), '');
    scope := coalesce(nullif(btrim(incoming.server_id), ''), 'legacy');
    weak_sequence := incoming.seq_id IS NULL OR incoming.seq_id ~ '^(endgacha|xlsx):';
    kwer_source := coalesce(incoming.seq_id LIKE 'endgacha:%', false)
      OR coalesce(incoming.record_id LIKE 'endgacha:%', false)
      OR coalesce(incoming.batch_id LIKE 'endgacha:%', false);
    known_free := coalesce(incoming.import_free_status_known, true);
    known_special := NOT kwer_source OR incoming.special_type IS NOT NULL;

    IF incoming.seq_id IS NOT NULL THEN
      SELECT h.* INTO matched FROM public.history h WHERE h.user_id = p_user_id
        AND (h.game_uid = incoming.game_uid OR (incoming.game_uid IS NULL AND h.game_uid IS NULL))
        AND h.server_scope = scope
        AND h.pool_id = incoming.pool_id AND h.seq_id = incoming.seq_id
        AND (incoming.game_uid IS NOT NULL OR scope <> 'legacy' OR coalesce(h.region, '') = coalesce(incoming.region, ''))
        ORDER BY h.id LIMIT 1 FOR UPDATE;
    ELSE
      SELECT h.* INTO matched FROM public.history h WHERE h.user_id = p_user_id
        AND h.seq_id IS NULL AND h.record_id = incoming.record_id AND h.pool_id = incoming.pool_id
        AND (h.game_uid = incoming.game_uid OR (incoming.game_uid IS NULL AND h.game_uid IS NULL))
        AND h.server_scope = scope
        AND (scope <> 'legacy' OR coalesce(h.region, '') = coalesce(incoming.region, ''))
        ORDER BY h.id LIMIT 1 FOR UPDATE;
    END IF;

    IF matched.id IS NOT NULL THEN
      IF p_upload_id IS NOT NULL THEN
        INSERT INTO public.file_history_import_matches (user_id, upload_id, history_id)
        VALUES (p_user_id, p_upload_id, matched.id) ON CONFLICT DO NOTHING;
      END IF;
      IF matched.timestamp IS DISTINCT FROM incoming.timestamp
        OR matched.rarity IS DISTINCT FROM incoming.rarity
        OR (matched.character_id IS NOT NULL AND incoming.character_id IS NOT NULL
          AND matched.character_id IS DISTINCT FROM incoming.character_id)
        OR ((matched.character_id IS NULL OR incoming.character_id IS NULL)
          AND coalesce(matched.character_name, matched.item_name) IS NOT NULL
          AND coalesce(incoming.character_name, incoming.item_name) IS NOT NULL
          AND coalesce(matched.character_name, matched.item_name) <> coalesce(incoming.character_name, incoming.item_name))
        OR (known_special AND matched.special_type IS DISTINCT FROM incoming.special_type)
        OR (known_free AND matched.import_free_status_known AND (matched.is_free IS TRUE) <> (incoming.is_free IS TRUE))
        OR (matched.is_info_book IS TRUE) <> (incoming.is_info_book IS TRUE) THEN
        conflicts := conflicts + 1;
      ELSE
        existing := existing + 1;
        IF known_free AND NOT matched.import_free_status_known THEN
          UPDATE public.history SET is_free = incoming.is_free, import_free_status_known = true, updated_at = now()
          WHERE id = matched.id;
        END IF;
      END IF;
      CONTINUE;
    END IF;

    IF p_upload_id IS NOT NULL AND incoming.timestamp IS NOT NULL THEN
      SELECT h.* INTO matched FROM public.history h WHERE h.user_id = p_user_id
        AND (h.game_uid = incoming.game_uid OR (incoming.game_uid IS NULL AND h.game_uid IS NULL))
        AND h.server_scope = scope AND h.pool_id = incoming.pool_id
        AND (scope <> 'legacy' OR coalesce(h.region, '') = coalesce(incoming.region, ''))
        AND ((weak_sequence AND (h.seq_id !~ '^(endgacha|xlsx):'
            OR (kwer_source AND (h.seq_id LIKE 'endgacha:%' OR h.record_id LIKE 'endgacha:%'))))
          OR (NOT weak_sequence AND (h.seq_id IS NULL OR h.seq_id ~ '^(endgacha|xlsx):')))
        AND h.timestamp = incoming.timestamp AND h.rarity = incoming.rarity
        AND CASE WHEN h.character_id IS NOT NULL AND incoming.character_id IS NOT NULL THEN h.character_id = incoming.character_id
          ELSE coalesce(h.character_name, h.item_name) = coalesce(incoming.character_name, incoming.item_name) END
        AND (NOT known_free OR NOT h.import_free_status_known OR (h.is_free IS TRUE) = (incoming.is_free IS TRUE))
        AND (NOT known_special OR h.special_type IS NOT DISTINCT FROM incoming.special_type
          OR (h.special_type IS NULL AND (h.seq_id LIKE 'endgacha:%' OR h.record_id LIKE 'endgacha:%' OR h.batch_id LIKE 'endgacha:%')))
        AND h.special_type IS DISTINCT FROM 'gift'
        AND incoming.special_type IS DISTINCT FROM 'gift'
        AND (h.is_info_book IS TRUE) = (incoming.is_info_book IS TRUE)
        AND h.id <> ALL(reserved_ids)
        AND NOT EXISTS (SELECT 1 FROM public.file_history_import_matches m WHERE m.user_id = p_user_id
          AND m.upload_id = p_upload_id AND m.history_id = h.id)
      ORDER BY (h.import_free_status_known AND known_free) DESC, h.id LIMIT 1 FOR UPDATE;

      IF FOUND THEN
        -- Keep a real sequence. Assign a matched synthetic row to this occurrence
        -- so a different occurrence in a later batch cannot also claim it by ID.
        next_sequence := CASE WHEN matched.seq_id IS NULL OR matched.seq_id ~ '^(endgacha|xlsx):'
          THEN coalesce(incoming.seq_id, matched.seq_id) ELSE matched.seq_id END;
        IF next_sequence IS DISTINCT FROM matched.seq_id OR (known_free AND NOT matched.import_free_status_known)
          OR (known_special AND incoming.special_type IS DISTINCT FROM matched.special_type) THEN
          UPDATE public.history
          SET seq_id = next_sequence,
            is_free = CASE WHEN known_free THEN incoming.is_free ELSE matched.is_free END,
            import_free_status_known = known_free OR matched.import_free_status_known,
            special_type = CASE WHEN known_special THEN incoming.special_type ELSE matched.special_type END,
            updated_at = now()
          WHERE id = matched.id;
        END IF;
        INSERT INTO public.file_history_import_matches (user_id, upload_id, history_id)
        VALUES (p_user_id, p_upload_id, matched.id);
        existing := existing + 1;
        CONTINUE;
      END IF;
    END IF;

    INSERT INTO public.history (
      user_id, record_id, pool_id, pool_version, seq_id, game_uid, nick_name, rarity,
      character_name, item_name, character_id, timestamp, pity, is_free, import_free_status_known, is_info_book,
      is_new, is_standard, target_status_explicit, server_id, region, batch_id, special_type, updated_at
    ) VALUES (
      p_user_id, incoming.record_id, incoming.pool_id, incoming.pool_version, incoming.seq_id,
      incoming.game_uid, incoming.nick_name, incoming.rarity, incoming.character_name, incoming.item_name,
      incoming.character_id, incoming.timestamp, incoming.pity, incoming.is_free IS TRUE, known_free, incoming.is_info_book IS TRUE,
      incoming.is_new IS TRUE, incoming.is_standard, coalesce(incoming.target_status_explicit, false), incoming.server_id, incoming.region, incoming.batch_id,
      incoming.special_type, now()
    ) ON CONFLICT DO NOTHING RETURNING id INTO incoming_id;
    GET DIAGNOSTICS changed = ROW_COUNT;
    inserted := inserted + changed;
    conflicts := conflicts + (1 - changed);
    IF changed = 1 AND p_upload_id IS NOT NULL THEN
      INSERT INTO public.file_history_import_matches (user_id, upload_id, history_id) VALUES (p_user_id, p_upload_id, incoming_id);
    END IF;
  END LOOP;

  result := jsonb_build_object('inserted', inserted, 'existing', existing, 'conflicts', conflicts);
  IF p_upload_id IS NOT NULL THEN
    INSERT INTO public.file_history_import_batches (user_id, upload_id, batch_no, fingerprint, receipt)
    VALUES (p_user_id, p_upload_id, p_batch_no, input_fingerprint, result);
  END IF;
  RETURN result;
END;
$$;

REVOKE ALL ON FUNCTION public.save_file_history_rows(uuid, jsonb, uuid, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.save_file_history_rows(uuid, jsonb, uuid, integer) TO service_role;

COMMIT;
