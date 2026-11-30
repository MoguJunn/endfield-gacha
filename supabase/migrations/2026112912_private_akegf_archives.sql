BEGIN;

CREATE TABLE public.akegf_archives (
  user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  digest text NOT NULL CHECK (digest ~ '^[0-9a-f]{64}$'),
  provider text NOT NULL CHECK (provider <> 'akegf-example'),
  kid text NOT NULL,
  archive_text text NOT NULL CHECK (octet_length(archive_text) BETWEEN 1 AND 2097152),
  account_count integer NOT NULL CHECK (account_count > 0),
  record_count integer NOT NULL CHECK (record_count >= 0),
  saved_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, digest)
);
CREATE INDEX akegf_archives_owner_latest ON public.akegf_archives (user_id, saved_at DESC, digest);
ALTER TABLE public.akegf_archives ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.akegf_archives FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, DELETE ON public.akegf_archives TO service_role;

CREATE FUNCTION public.save_akegf_archive(
  p_user_id uuid, p_digest text, p_provider text, p_kid text, p_archive_text text,
  p_account_count integer, p_record_count integer
) RETURNS jsonb
LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog, public AS $$
DECLARE
  saved public.akegf_archives;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended(p_user_id::text, 8612));
  SELECT * INTO saved FROM public.akegf_archives WHERE user_id = p_user_id AND digest = p_digest;
  IF NOT FOUND THEN
    IF (SELECT count(*) FROM public.akegf_archives WHERE user_id = p_user_id) >= 20 THEN
      RAISE EXCEPTION 'akegf_archive_limit' USING ERRCODE = 'P0001';
    END IF;
    INSERT INTO public.akegf_archives (user_id, digest, provider, kid, archive_text, account_count, record_count)
    VALUES (p_user_id, p_digest, p_provider, p_kid, p_archive_text, p_account_count, p_record_count)
    RETURNING * INTO saved;
  END IF;
  RETURN jsonb_build_object('digest', saved.digest, 'provider', saved.provider, 'saved_at', saved.saved_at,
    'account_count', saved.account_count, 'record_count', saved.record_count);
END;
$$;

REVOKE ALL ON FUNCTION public.save_akegf_archive(uuid,text,text,text,text,integer,integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.save_akegf_archive(uuid,text,text,text,text,integer,integer) TO service_role;

COMMIT;
