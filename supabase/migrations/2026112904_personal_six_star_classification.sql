BEGIN;

UPDATE public.personal_analysis_owner_state
SET history_revision = history_revision + 1, analysis_schema_version = 7,
    dirty_since = coalesce(dirty_since, now()), last_error = NULL, next_attempt_at = NULL
WHERE analysis_schema_version < 7;

UPDATE public.personal_analysis_scope_state
SET history_revision = history_revision + 1, analysis_schema_version = 7,
    dirty_since = coalesce(dirty_since, now()), last_error = NULL, next_attempt_at = NULL
WHERE analysis_schema_version < 7;

ALTER TABLE public.personal_analysis_owner_state ALTER COLUMN analysis_schema_version SET DEFAULT 7;
ALTER TABLE public.personal_analysis_scope_state ALTER COLUMN analysis_schema_version SET DEFAULT 7;

CREATE OR REPLACE FUNCTION public.enforce_personal_analysis_schema_v6() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  NEW.analysis_schema_version := greatest(coalesce(NEW.analysis_schema_version, 7), 7);
  RETURN NEW;
END;
$$;

NOTIFY pgrst, 'reload schema';
COMMIT;
