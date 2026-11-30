BEGIN;

CREATE FUNCTION public.merge_ops_automation_schedule(p_operator_id uuid, p_patch jsonb)
RETURNS public.site_config
LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog, public
AS $$
DECLARE
  saved public.site_config;
BEGIN
  INSERT INTO public.site_config AS config (key, value, label, category, updated_by)
  VALUES ('ops_automation_schedule_config', p_patch::text, '运营自动化执行时机', 'automation', p_operator_id)
  ON CONFLICT (key) DO UPDATE SET
    value = (
      (config.value::jsonb - 'jobs') || (p_patch - 'jobs') || jsonb_build_object(
        'jobs', coalesce(config.value::jsonb->'jobs', '{}'::jsonb) || coalesce(p_patch->'jobs', '{}'::jsonb)
      )
    )::text,
    updated_at = now(),
    updated_by = p_operator_id
  RETURNING * INTO saved;
  RETURN saved;
END;
$$;

REVOKE ALL ON FUNCTION public.merge_ops_automation_schedule(uuid, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.merge_ops_automation_schedule(uuid, jsonb) TO service_role;

COMMIT;
