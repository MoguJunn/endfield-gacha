BEGIN;
SET LOCAL lock_timeout='3s';

DO $migration$
DECLARE definition text;
BEGIN
  definition:=pg_get_functiondef('public.claim_statistics_job(uuid)'::regprocedure);
  definition:=replace(definition,
    'dependency_name=''characters'' THEN interval ''8 minutes''',
    'dependency_name=''characters'' THEN interval ''15 minutes''');
  IF strpos(definition,'dependency_name=''characters'' THEN interval ''15 minutes''')=0 THEN
    RAISE EXCEPTION 'Review character statistics lease window';
  END IF;
  EXECUTE definition;
END $migration$;
NOTIFY pgrst,'reload schema';
COMMIT;
