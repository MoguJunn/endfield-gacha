BEGIN;
SET LOCAL lock_timeout='3s';

DO $migration$
DECLARE definition text;
BEGIN
  definition:=pg_get_functiondef('public.claim_statistics_job(uuid)'::regprocedure);
  definition:=replace(definition,
    'lease_until=now()+interval ''5 minutes'',refresh_minutes=cadence',
    'lease_until=now()+CASE WHEN dependency_name=''characters'' THEN interval ''8 minutes'' ELSE interval ''5 minutes'' END,refresh_minutes=cadence');
  IF strpos(definition,'dependency_name=''characters'' THEN interval ''8 minutes''')=0 THEN
    RAISE EXCEPTION 'Review character statistics lease';
  END IF;
  EXECUTE definition;
END $migration$;
NOTIFY pgrst,'reload schema';
COMMIT;
