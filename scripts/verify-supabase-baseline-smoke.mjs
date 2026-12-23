import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import assert from 'node:assert/strict';
import { PERSONAL_ANALYSIS_SCHEMA_VERSION } from '../shared/personalAnalysisVersion.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const projectRoot = path.resolve(__dirname, '..');
const baselinePath = path.join(projectRoot, 'supabase', 'baseline', '000_complete_schema.sql');
const postgresImage = process.env.BASELINE_SMOKE_POSTGRES_IMAGE || 'postgres:16-alpine';
const containerName = `endfield-baseline-smoke-${Date.now()}`;
const postgresPassword = 'postgres';
const databaseName = 'postgres';

function run(command, args, options = {}) {
  const { input, allowFailure = false } = options;

  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      stdio: ['pipe', 'pipe', 'pipe'],
      shell: process.platform === 'win32',
    });

    let stdout = '';
    let stderr = '';

    child.stdout.on('data', (chunk) => {
      stdout += chunk.toString();
    });

    child.stderr.on('data', (chunk) => {
      stderr += chunk.toString();
    });

    child.on('error', reject);

    child.on('close', (code) => {
      if (code === 0 || allowFailure) {
        resolve({ code, stdout, stderr });
        return;
      }

      reject(new Error(`${command} ${args.join(' ')} failed with code ${code}\n${stderr || stdout}`));
    });

    if (input) {
      child.stdin.write(input);
    }
    child.stdin.end();
  });
}

async function waitForPostgres() {
  for (let i = 0; i < 30; i += 1) {
    // The image starts a temporary socket-only server during initialization.
    // Wait for TCP so readiness cannot succeed just before that server exits.
    const result = await run('docker', ['exec', containerName, 'pg_isready', '-h', '127.0.0.1', '-U', 'postgres'], { allowFailure: true });
    if (result.code === 0) {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }

  throw new Error('Timed out waiting for postgres container to become ready.');
}

async function cleanupContainer() {
  await run('docker', ['rm', '-f', containerName], { allowFailure: true });
}

function buildSupabaseStubSql() {
  return `
CREATE EXTENSION IF NOT EXISTS pgcrypto;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    CREATE ROLE anon;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    CREATE ROLE authenticated;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
    CREATE ROLE service_role;
  END IF;
END $$;

CREATE SCHEMA IF NOT EXISTS auth;
CREATE SCHEMA IF NOT EXISTS storage;
GRANT USAGE ON SCHEMA auth TO anon, authenticated, service_role;

CREATE TABLE IF NOT EXISTS auth.users (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  email TEXT,
  email_confirmed_at TIMESTAMPTZ,
  encrypted_password TEXT,
  raw_app_meta_data JSONB DEFAULT '{}'::jsonb,
  raw_user_meta_data JSONB DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ DEFAULT now(),
  updated_at TIMESTAMPTZ DEFAULT now(),
  last_sign_in_at TIMESTAMPTZ,
  banned_until TIMESTAMPTZ,
  deleted_at TIMESTAMPTZ,
  is_sso_user BOOLEAN DEFAULT false
);

CREATE TABLE IF NOT EXISTS auth.sessions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS storage.objects (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  bucket_id TEXT NOT NULL,
  name TEXT NOT NULL DEFAULT '',
  owner UUID,
  metadata JSONB DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

ALTER TABLE storage.objects ENABLE ROW LEVEL SECURITY;

CREATE OR REPLACE FUNCTION auth.uid()
RETURNS UUID
LANGUAGE sql
STABLE
AS $$
  SELECT COALESCE(NULLIF(current_setting('request.jwt.claim.sub', TRUE), ''),
    NULLIF(current_setting('request.jwt.claims', TRUE), '')::JSONB ->> 'sub')::UUID
$$;

-- Mirror the real Supabase helper: the role comes from the request JWT claim,
-- so migrations and fixtures that set request.jwt.claim.role behave like production.
CREATE OR REPLACE FUNCTION auth.role()
RETURNS TEXT
LANGUAGE sql
STABLE
AS $q$
  SELECT COALESCE(
    NULLIF(current_setting('request.jwt.claim.role', TRUE), ''),
    NULLIF(current_setting('request.jwt.claims', TRUE), '')::JSONB ->> 'role'
  )::TEXT
$q$;
`.trim();
}

function buildVerificationSql() {
  return `
SELECT to_regclass('public.profiles') AS profiles_table;
SELECT to_regclass('public.account_recovery_requests') AS recovery_table;
SELECT to_regclass('public.public_profile_cache') AS profile_cache_table;
SELECT column_name
FROM information_schema.columns
WHERE table_schema = 'public'
  AND table_name = 'history'
  AND column_name IN ('server_id', 'region')
ORDER BY column_name;
SELECT proname
FROM pg_proc
WHERE proname IN ('get_global_stats', 'get_app_visible_pools', 'resolve_character_alias')
ORDER BY proname;
SELECT 'service_profiles_select=' || has_table_privilege('service_role', 'public.profiles', 'SELECT');
SELECT 'service_profiles_update=' || has_table_privilege('service_role', 'public.profiles', 'UPDATE');
SELECT 'service_revocation_select=' || has_table_privilege('service_role', 'public.app_session_revocation_states', 'SELECT');
SELECT 'anon_revocation_select=' || has_table_privilege('anon', 'public.app_session_revocation_states', 'SELECT');
SELECT 'anon_pool_id_select=' || has_column_privilege('anon', 'public.pools', 'pool_id', 'SELECT');
SELECT 'anon_pool_owner_select=' || has_column_privilege('anon', 'public.pools', 'user_id', 'SELECT');
SELECT ((public.get_global_stats())::jsonb ? 'contributorsByRegion')::text AS has_contributor_regions;
SELECT (((public.get_global_stats())::jsonb -> 'byType' -> 'limited') ? 'avgPityTarget')::text AS has_limited_avg_pity_target;
SELECT (((public.get_global_stats())::jsonb -> 'byType' -> 'weapon') ? 'avgPityTarget')::text AS has_weapon_avg_pity_target;
SELECT 'limited_avg_target=' || COALESCE(((public.get_global_stats())::jsonb -> 'byType' -> 'limited' ->> 'avgPityTarget'), 'null');
SELECT 'weapon_avg_target=' || COALESCE(((public.get_global_stats())::jsonb -> 'byType' -> 'weapon' ->> 'avgPityTarget'), 'null');
`.trim();
}

function buildTargetIntervalFixtureSql() {
  return `
INSERT INTO auth.users (id, email)
VALUES ('00000000-0000-0000-0000-000000000001', 'baseline-smoke@example.com')
ON CONFLICT (id) DO NOTHING;

INSERT INTO public.pools (user_id, pool_id, name, type, up_character, is_limited_weapon)
VALUES
  ('00000000-0000-0000-0000-000000000001', 'limited_pool', '限定池', 'limited', '目标A', true),
  ('00000000-0000-0000-0000-000000000001', 'weapon_pool', '武器池', 'weapon', '目标武器', true)
ON CONFLICT (pool_id) DO NOTHING;

INSERT INTO public.history (user_id, record_id, pool_id, rarity, is_standard, item_name)
VALUES
  ('00000000-0000-0000-0000-000000000001', 'limited-001', 'limited_pool', 4, false, '填充1'),
  ('00000000-0000-0000-0000-000000000001', 'limited-002', 'limited_pool', 4, false, '填充2'),
  ('00000000-0000-0000-0000-000000000001', 'limited-003', 'limited_pool', 4, false, '填充3'),
  ('00000000-0000-0000-0000-000000000001', 'limited-004', 'limited_pool', 4, false, '填充4'),
  ('00000000-0000-0000-0000-000000000001', 'limited-005', 'limited_pool', 4, false, '填充5'),
  ('00000000-0000-0000-0000-000000000001', 'limited-006', 'limited_pool', 4, false, '填充6'),
  ('00000000-0000-0000-0000-000000000001', 'limited-007', 'limited_pool', 4, false, '填充7'),
  ('00000000-0000-0000-0000-000000000001', 'limited-008', 'limited_pool', 4, false, '填充8'),
  ('00000000-0000-0000-0000-000000000001', 'limited-009', 'limited_pool', 4, false, '填充9'),
  ('00000000-0000-0000-0000-000000000001', 'limited-010', 'limited_pool', 4, false, '填充10'),
  ('00000000-0000-0000-0000-000000000001', 'limited-011', 'limited_pool', 6, false, '目标A'),
  ('00000000-0000-0000-0000-000000000001', 'limited-012', 'limited_pool', 4, false, '填充12'),
  ('00000000-0000-0000-0000-000000000001', 'limited-013', 'limited_pool', 4, false, '填充13'),
  ('00000000-0000-0000-0000-000000000001', 'limited-014', 'limited_pool', 4, false, '填充14'),
  ('00000000-0000-0000-0000-000000000001', 'limited-015', 'limited_pool', 4, false, '填充15'),
  ('00000000-0000-0000-0000-000000000001', 'limited-016', 'limited_pool', 4, false, '填充16'),
  ('00000000-0000-0000-0000-000000000001', 'limited-017', 'limited_pool', 4, false, '填充17'),
  ('00000000-0000-0000-0000-000000000001', 'limited-018', 'limited_pool', 4, false, '填充18'),
  ('00000000-0000-0000-0000-000000000001', 'limited-019', 'limited_pool', 4, false, '填充19'),
  ('00000000-0000-0000-0000-000000000001', 'limited-020', 'limited_pool', 4, false, '填充20'),
  ('00000000-0000-0000-0000-000000000001', 'limited-021', 'limited_pool', 6, true, '常驻角色'),
  ('00000000-0000-0000-0000-000000000001', 'limited-022', 'limited_pool', 4, false, '填充22'),
  ('00000000-0000-0000-0000-000000000001', 'limited-023', 'limited_pool', 4, false, '填充23'),
  ('00000000-0000-0000-0000-000000000001', 'limited-024', 'limited_pool', 4, false, '填充24'),
  ('00000000-0000-0000-0000-000000000001', 'limited-025', 'limited_pool', 4, false, '填充25'),
  ('00000000-0000-0000-0000-000000000001', 'limited-026', 'limited_pool', 4, false, '填充26'),
  ('00000000-0000-0000-0000-000000000001', 'limited-027', 'limited_pool', 4, false, '填充27'),
  ('00000000-0000-0000-0000-000000000001', 'limited-028', 'limited_pool', 4, false, '填充28'),
  ('00000000-0000-0000-0000-000000000001', 'limited-029', 'limited_pool', 4, false, '填充29'),
  ('00000000-0000-0000-0000-000000000001', 'limited-030', 'limited_pool', 4, false, '填充30'),
  ('00000000-0000-0000-0000-000000000001', 'limited-031', 'limited_pool', 6, false, '目标A'),
  ('00000000-0000-0000-0000-000000000001', 'weapon-001', 'weapon_pool', 4, false, '武器填充1'),
  ('00000000-0000-0000-0000-000000000001', 'weapon-002', 'weapon_pool', 4, false, '武器填充2'),
  ('00000000-0000-0000-0000-000000000001', 'weapon-003', 'weapon_pool', 4, false, '武器填充3'),
  ('00000000-0000-0000-0000-000000000001', 'weapon-004', 'weapon_pool', 4, false, '武器填充4'),
  ('00000000-0000-0000-0000-000000000001', 'weapon-005', 'weapon_pool', 4, false, '武器填充5'),
  ('00000000-0000-0000-0000-000000000001', 'weapon-006', 'weapon_pool', 6, false, '目标武器'),
  ('00000000-0000-0000-0000-000000000001', 'weapon-007', 'weapon_pool', 4, false, '武器填充7'),
  ('00000000-0000-0000-0000-000000000001', 'weapon-008', 'weapon_pool', 4, false, '武器填充8'),
  ('00000000-0000-0000-0000-000000000001', 'weapon-009', 'weapon_pool', 4, false, '武器填充9'),
  ('00000000-0000-0000-0000-000000000001', 'weapon-010', 'weapon_pool', 6, true, '常驻武器'),
  ('00000000-0000-0000-0000-000000000001', 'weapon-011', 'weapon_pool', 4, false, '武器填充11'),
  ('00000000-0000-0000-0000-000000000001', 'weapon-012', 'weapon_pool', 4, false, '武器填充12'),
  ('00000000-0000-0000-0000-000000000001', 'weapon-013', 'weapon_pool', 4, false, '武器填充13'),
  ('00000000-0000-0000-0000-000000000001', 'weapon-014', 'weapon_pool', 4, false, '武器填充14'),
  ('00000000-0000-0000-0000-000000000001', 'weapon-015', 'weapon_pool', 4, false, '武器填充15'),
  ('00000000-0000-0000-0000-000000000001', 'weapon-016', 'weapon_pool', 6, false, '目标武器');

SELECT 'limited_avg_target=' || COALESCE(((public.get_global_stats())::jsonb -> 'byType' -> 'limited' ->> 'avgPityTarget'), 'null');
SELECT 'weapon_avg_target=' || COALESCE(((public.get_global_stats())::jsonb -> 'byType' -> 'weapon' ->> 'avgPityTarget'), 'null');
`.trim();
}

function buildPersonalAnalysisScopeRevisionFixtureSql() {
  return `
DO $fixture$
DECLARE
  v_user_id UUID := '00000000-0000-0000-0000-000000000001';
  v_cascade_user_id UUID := '00000000-0000-0000-0000-000000000002';
  v_revision BIGINT;
  v_revision_before BIGINT;
BEGIN
  INSERT INTO public.history (
    user_id,
    record_id,
    pool_id,
    rarity,
    is_standard,
    item_name,
    timestamp,
    game_uid,
    seq_id,
    server_id,
    region,
    pity,
    batch_id
  ) VALUES
    (
      v_user_id,
      'revision-record-1',
      'revision-pool',
      4,
      FALSE,
      'Revision fixture 1',
      '2026-08-04T12:00:00.000Z',
      'revision-game',
      '1',
      '1',
      'cn',
      1,
      'revision-batch-1'
    ),
    (
      v_user_id,
      'revision-record-2',
      'revision-pool',
      4,
      FALSE,
      'Revision fixture 2',
      '2026-08-04T12:01:00.000Z',
      'revision-game',
      '2',
      '1',
      'cn',
      2,
      'revision-batch-1'
    );

  SELECT history_revision
  INTO v_revision
  FROM public.personal_analysis_scope_state
  WHERE user_id = v_user_id
    AND scope_game_uid = 'revision-game'
    AND server_scope = '1';

  IF v_revision <> 1 THEN
    RAISE EXCEPTION 'analysis_scope_insert_revision_expected_1_got_%', v_revision;
  END IF;

  UPDATE public.history
  SET
    batch_id = 'revision-derived-only'
  WHERE user_id = v_user_id
    AND game_uid = 'revision-game'
    AND server_scope = '1';

  SELECT history_revision
  INTO v_revision
  FROM public.personal_analysis_scope_state
  WHERE user_id = v_user_id
    AND scope_game_uid = 'revision-game'
    AND server_scope = '1';

  IF v_revision <> 1 THEN
    RAISE EXCEPTION 'analysis_scope_derived_update_changed_revision_%', v_revision;
  END IF;

  UPDATE public.history
  SET pity = pity + 1
  WHERE user_id = v_user_id
    AND game_uid = 'revision-game'
    AND server_scope = '1';

  SELECT history_revision
  INTO v_revision
  FROM public.personal_analysis_scope_state
  WHERE user_id = v_user_id
    AND scope_game_uid = 'revision-game'
    AND server_scope = '1';

  IF v_revision <> 2 THEN
    RAISE EXCEPTION 'analysis_scope_pity_update_revision_expected_2_got_%', v_revision;
  END IF;

  UPDATE public.history
  SET rarity = 5
  WHERE user_id = v_user_id
    AND record_id = 'revision-record-1';

  SELECT history_revision
  INTO v_revision
  FROM public.personal_analysis_scope_state
  WHERE user_id = v_user_id
    AND scope_game_uid = 'revision-game'
    AND server_scope = '1';

  IF v_revision <> 3 THEN
    RAISE EXCEPTION 'analysis_scope_input_update_revision_expected_3_got_%', v_revision;
  END IF;

  UPDATE public.history
  SET
    server_id = '2',
    region = 'intl'
  WHERE user_id = v_user_id
    AND record_id = 'revision-record-1';

  IF NOT EXISTS (
    SELECT 1
    FROM public.personal_analysis_scope_state
    WHERE user_id = v_user_id
      AND scope_game_uid = 'revision-game'
      AND server_scope = '1'
      AND history_revision = 4
  ) OR NOT EXISTS (
    SELECT 1
    FROM public.personal_analysis_scope_state
    WHERE user_id = v_user_id
      AND scope_game_uid = 'revision-game'
      AND server_scope = '2'
      AND history_revision = 1
  ) THEN
    RAISE EXCEPTION 'analysis_scope_move_did_not_invalidate_old_and_new_scopes';
  END IF;

  DELETE FROM public.history
  WHERE user_id = v_user_id
    AND record_id = 'revision-record-1';

  IF NOT EXISTS (
    SELECT 1
    FROM public.personal_analysis_scope_state
    WHERE user_id = v_user_id
      AND scope_game_uid = 'revision-game'
      AND server_scope = '2'
      AND history_revision = 2
  ) THEN
    RAISE EXCEPTION 'analysis_scope_delete_revision_not_incremented';
  END IF;

  SELECT history_revision
  INTO v_revision_before
  FROM public.personal_analysis_scope_state
  WHERE user_id = v_user_id
    AND scope_game_uid = 'revision-game'
    AND server_scope = '1';

  INSERT INTO public.history (
    user_id,
    record_id,
    pool_id,
    rarity,
    is_standard,
    item_name,
    timestamp,
    game_uid,
    seq_id,
    server_id,
    region
  ) VALUES
    (
      v_user_id,
      'revision-record-2',
      'revision-pool',
      5,
      FALSE,
      'Revision fixture 2 updated',
      '2026-08-04T12:01:00.000Z',
      'revision-game',
      '2',
      '1',
      'cn'
    ),
    (
      v_user_id,
      'revision-record-3',
      'revision-pool',
      4,
      FALSE,
      'Revision fixture 3',
      '2026-08-04T12:02:00.000Z',
      'revision-game',
      '3',
      '1',
      'cn'
    )
  ON CONFLICT ON CONSTRAINT history_user_game_server_scope_pool_seq_unique
  DO UPDATE SET
    rarity = EXCLUDED.rarity,
    item_name = EXCLUDED.item_name;

  SELECT history_revision
  INTO v_revision
  FROM public.personal_analysis_scope_state
  WHERE user_id = v_user_id
    AND scope_game_uid = 'revision-game'
    AND server_scope = '1';

  IF v_revision <= v_revision_before THEN
    RAISE EXCEPTION 'analysis_scope_mixed_upsert_did_not_advance_revision';
  END IF;

  INSERT INTO auth.users (id, email)
  VALUES (v_cascade_user_id, 'scope-cascade@example.com');

  INSERT INTO public.history (
    user_id,
    record_id,
    pool_id,
    rarity,
    game_uid,
    seq_id,
    server_id
  ) VALUES (
    v_cascade_user_id,
    'cascade-record-1',
    'cascade-pool',
    4,
    'cascade-game',
    '1',
    '1'
  );

  IF NOT EXISTS (
    SELECT 1
    FROM public.personal_analysis_scope_state
    WHERE user_id = v_cascade_user_id
      AND scope_game_uid = 'cascade-game'
      AND server_scope = '1'
  ) THEN
    RAISE EXCEPTION 'analysis_scope_cascade_fixture_state_missing';
  END IF;

  DELETE FROM auth.users
  WHERE id = v_cascade_user_id;

  IF EXISTS (
    SELECT 1
    FROM public.profiles
    WHERE id = v_cascade_user_id
  ) OR EXISTS (
    SELECT 1
    FROM public.history
    WHERE user_id = v_cascade_user_id
  ) OR EXISTS (
    SELECT 1
    FROM public.personal_analysis_scope_state
    WHERE user_id = v_cascade_user_id
  ) OR EXISTS (
    SELECT 1
    FROM public.personal_analysis_owner_state
    WHERE user_id = v_cascade_user_id
  ) THEN
    RAISE EXCEPTION 'analysis_scope_cascade_delete_left_rows';
  END IF;

  IF NOT has_table_privilege(
    'authenticated',
    'public.personal_analysis_scope_state',
    'SELECT'
  ) OR has_table_privilege(
    'authenticated',
    'public.personal_analysis_scope_state',
    'INSERT'
  ) OR has_table_privilege(
    'anon',
    'public.personal_analysis_scope_state',
    'SELECT'
  ) OR NOT has_table_privilege(
    'service_role',
    'public.personal_analysis_scope_state',
    'UPDATE'
  ) THEN
    RAISE EXCEPTION 'analysis_scope_state_privileges_invalid';
  END IF;
END;
$fixture$;

SELECT 'personal_analysis_scope_revisions=ok';
`.trim();
}

function buildPersonalAnalysisSnapshotQueueFixtureSql() {
  return `
DO $fixture$
DECLARE
  v_user_id UUID := '00000000-0000-0000-0000-000000000001';
  v_lease_id UUID := '00000000-0000-0000-0000-000000000174';
  v_backfill JSONB;
  v_claimed JSONB;
  v_owner_revision BIGINT;
  v_scope_revision BIGINT;
  v_published BOOLEAN;
  v_failed BOOLEAN;
  v_retry_state JSONB;
BEGIN
  DELETE FROM public.personal_analysis_owner_state
  WHERE user_id = v_user_id;

  DELETE FROM public.personal_analysis_scope_state
  WHERE user_id = v_user_id
    AND scope_game_uid = 'revision-game'
    AND server_scope = '1';

  SELECT public.enqueue_personal_analysis_backfill(NULL, 100)
  INTO v_backfill;

  IF (v_backfill ->> 'processedUsers')::INTEGER < 1
    OR NOT EXISTS (
      SELECT 1
      FROM public.personal_analysis_owner_state
      WHERE user_id = v_user_id
        AND history_revision = 1
        AND snapshot_revision = -1
    )
    OR NOT EXISTS (
      SELECT 1
      FROM public.personal_analysis_scope_state
      WHERE user_id = v_user_id
        AND scope_game_uid = 'revision-game'
        AND server_scope = '1'
        AND history_revision = 1
        AND snapshot_revision = -1
    )
  THEN
    RAISE EXCEPTION 'personal_analysis_backfill_failed: %', v_backfill;
  END IF;

  SELECT public.claim_personal_analysis_jobs(v_lease_id, 50, 180)
  INTO v_claimed;

  IF jsonb_array_length(v_claimed -> 'ownerJobs') < 1
    OR jsonb_array_length(v_claimed -> 'scopeJobs') < 1
  THEN
    RAISE EXCEPTION 'personal_analysis_claim_failed: %', v_claimed;
  END IF;

  SELECT history_revision
  INTO v_owner_revision
  FROM public.personal_analysis_owner_state
  WHERE user_id = v_user_id;

  IF public.publish_personal_analysis_owner_snapshot(v_user_id, v_owner_revision,
    ${PERSONAL_ANALYSIS_SCHEMA_VERSION}, '{}', gen_random_uuid()) IS DISTINCT FROM false
    OR NOT EXISTS (SELECT 1 FROM public.personal_analysis_owner_state WHERE user_id = v_user_id AND lease_id = v_lease_id) THEN
    RAISE EXCEPTION 'A stale personal worker changed another worker lease';
  END IF;
  IF public.publish_personal_analysis_owner_snapshot(v_user_id, v_owner_revision,
    ${PERSONAL_ANALYSIS_SCHEMA_VERSION} - 1, '{}', v_lease_id) IS DISTINCT FROM false THEN
    RAISE EXCEPTION 'A personal worker published an obsolete schema';
  END IF;
  IF EXISTS (SELECT 1 FROM public.personal_analysis_owner_state WHERE user_id = v_user_id AND lease_id IS NOT NULL) THEN
    RAISE EXCEPTION 'A version mismatch retained its lease';
  END IF;
  PERFORM public.claim_personal_analysis_jobs(v_lease_id, 50, 180);
  SELECT public.publish_personal_analysis_owner_snapshot(
    v_user_id,
    v_owner_revision,
    ${PERSONAL_ANALYSIS_SCHEMA_VERSION},
    jsonb_build_object(
      'defaultAccountKey', 'revision-game::server:1',
      'accounts', jsonb_build_array(jsonb_build_object(
        'accountKey', 'revision-game::server:1'
      )),
      'summary', jsonb_build_object('total', 3)
    ),
    v_lease_id
  )
  INTO v_published;

  IF v_published IS NOT TRUE THEN
    RAISE EXCEPTION 'personal_analysis_owner_publish_failed';
  END IF;

  SELECT history_revision
  INTO v_scope_revision
  FROM public.personal_analysis_scope_state
  WHERE user_id = v_user_id
    AND scope_game_uid = 'revision-game'
    AND server_scope = '1';

  SELECT public.publish_personal_analysis_scope_snapshots(
    v_user_id,
    'revision-game',
    '1',
    v_scope_revision,
    ${PERSONAL_ANALYSIS_SCHEMA_VERSION},
    jsonb_build_array(jsonb_build_object(
      'scopeKey', 'revision-game::server:1',
      'payload', jsonb_build_object(
        'account', jsonb_build_object('accountKey', 'revision-game::server:1'),
        'selector', jsonb_build_object('totalPulls', 3),
        'dashboard', jsonb_build_object('views', '{}'::JSONB)
      )
    )),
    v_lease_id
  )
  INTO v_published;

  IF v_published IS NOT TRUE
    OR NOT EXISTS (
      SELECT 1
      FROM public.personal_analysis_snapshots
      WHERE user_id = v_user_id
        AND scope_kind = 'owner'
        AND scope_key = 'owner'
        AND input_revision = v_owner_revision
    )
    OR NOT EXISTS (
      SELECT 1
      FROM public.personal_analysis_snapshots
      WHERE user_id = v_user_id
        AND scope_kind = 'account'
        AND scope_key = 'revision-game::server:1'
        AND source_game_uid = 'revision-game'
        AND source_server_scope = '1'
        AND input_revision = v_scope_revision
    )
  THEN
    RAISE EXCEPTION 'personal_analysis_revision_safe_publish_failed';
  END IF;

  SELECT history_revision
  INTO v_scope_revision
  FROM public.personal_analysis_scope_state
  WHERE user_id = v_user_id
    AND scope_game_uid = 'revision-game'
    AND server_scope = '2';

  INSERT INTO public.history (
    user_id,
    record_id,
    pool_id,
    rarity,
    game_uid,
    seq_id,
    server_id,
    region
  ) VALUES (
    v_user_id,
    'revision-stale-publish',
    'revision-pool',
    4,
    'revision-game',
    '99',
    '2',
    'intl'
  );

  SELECT public.publish_personal_analysis_scope_snapshots(
    v_user_id,
    'revision-game',
    '2',
    v_scope_revision,
    ${PERSONAL_ANALYSIS_SCHEMA_VERSION},
    jsonb_build_array(jsonb_build_object(
      'scopeKey', 'revision-game::server:2',
      'payload', jsonb_build_object('selector', jsonb_build_object('totalPulls', 1))
    )),
    v_lease_id
  )
  INTO v_published;

  IF v_published IS NOT FALSE
    OR EXISTS (
      SELECT 1
      FROM public.personal_analysis_snapshots
      WHERE user_id = v_user_id
        AND scope_kind = 'account'
        AND scope_key = 'revision-game::server:2'
    )
  THEN
    RAISE EXCEPTION 'personal_analysis_stale_publish_was_not_rejected';
  END IF;

  UPDATE public.personal_analysis_scope_state
  SET
    lease_id = v_lease_id,
    lease_expires_at = statement_timestamp() + INTERVAL '50 seconds'
  WHERE user_id = v_user_id
    AND scope_game_uid = 'revision-game'
    AND server_scope = '2';

  SELECT public.fail_personal_analysis_job(
    'scope',
    v_user_id,
    'revision-game',
    '2',
    v_lease_id,
    'fixture_failure'
  ) INTO v_failed;

  SELECT to_jsonb(state_row)
  INTO v_retry_state
  FROM public.personal_analysis_scope_state AS state_row
  WHERE user_id = v_user_id
    AND scope_game_uid = 'revision-game'
    AND server_scope = '2';

  IF v_failed IS NOT TRUE OR NOT (
    SELECT
      attempt_count = 1
      AND next_attempt_at > statement_timestamp()
      AND lease_id IS NULL
    FROM public.personal_analysis_scope_state
    WHERE user_id = v_user_id
      AND scope_game_uid = 'revision-game'
      AND server_scope = '2'
  ) THEN
    RAISE EXCEPTION 'personal_analysis_failure_backoff_not_recorded: failed=%, state=%',
      v_failed,
      v_retry_state;
  END IF;

  UPDATE public.personal_analysis_scope_state
  SET history_revision = history_revision + 1
  WHERE user_id = v_user_id
    AND scope_game_uid = 'revision-game'
    AND server_scope = '2';

  IF NOT EXISTS (
    SELECT 1
    FROM public.personal_analysis_scope_state
    WHERE user_id = v_user_id
      AND scope_game_uid = 'revision-game'
      AND server_scope = '2'
      AND attempt_count = 0
      AND next_attempt_at IS NULL
  ) THEN
    RAISE EXCEPTION 'personal_analysis_new_revision_did_not_reset_backoff';
  END IF;

  IF NOT has_table_privilege(
    'authenticated',
    'public.personal_analysis_snapshots',
    'SELECT'
  ) OR has_table_privilege(
    'authenticated',
    'public.personal_analysis_snapshots',
    'INSERT'
  ) OR has_table_privilege(
    'anon',
    'public.personal_analysis_snapshots',
    'SELECT'
  ) OR has_function_privilege(
    'authenticated',
    'public.claim_personal_analysis_jobs(uuid,integer,integer)',
    'EXECUTE'
  ) OR NOT has_function_privilege(
    'service_role',
    'public.claim_personal_analysis_jobs(uuid,integer,integer)',
    'EXECUTE'
  ) THEN
    RAISE EXCEPTION 'personal_analysis_snapshot_privileges_invalid';
  END IF;

  -- Keep this fixture isolated from the legacy global-stat assertions that
  -- run after it. Snapshot/state rows may remain; only raw history affects
  -- those aggregate expectations.
  DELETE FROM public.history
  WHERE user_id = v_user_id
    AND pool_id = 'revision-pool';
END;
$fixture$;

SELECT 'personal_analysis_snapshot_queue=ok';
`.trim();
}

function buildPersonalAnalysisCatalogInvalidationFixtureSql() {
  return `
DO $fixture$
DECLARE
  v_user_id UUID := '00000000-0000-0000-0000-000000000001';
  v_scope_before BIGINT;
  v_owner_before BIGINT;
  v_scope_after BIGINT;
  v_owner_after BIGINT;
BEGIN
  SELECT history_revision
  INTO v_scope_before
  FROM public.personal_analysis_scope_state
  WHERE user_id = v_user_id
    AND scope_game_uid = 'legacy'
    AND server_scope = 'legacy';

  SELECT history_revision
  INTO v_owner_before
  FROM public.personal_analysis_owner_state
  WHERE user_id = v_user_id;

  UPDATE public.pools
  SET up_character = '目录失效测试目标'
  WHERE pool_id = 'limited_pool';

  SELECT history_revision
  INTO v_scope_after
  FROM public.personal_analysis_scope_state
  WHERE user_id = v_user_id
    AND scope_game_uid = 'legacy'
    AND server_scope = 'legacy';

  SELECT history_revision
  INTO v_owner_after
  FROM public.personal_analysis_owner_state
  WHERE user_id = v_user_id;

  IF v_scope_after <> v_scope_before + 1
    OR v_owner_after <> v_owner_before + 1
  THEN
    RAISE EXCEPTION 'personal_analysis_pool_catalog_invalidation_failed';
  END IF;

  UPDATE public.pools
  SET up_character = '目标A'
  WHERE pool_id = 'limited_pool';

  INSERT INTO public.characters (
    id,
    name,
    rarity,
    type,
    aliases,
    is_limited
  ) VALUES (
    'catalog-invalidation-character',
    '目录失效测试角色',
    4,
    'character',
    ARRAY[]::TEXT[],
    FALSE
  );

  UPDATE public.history
  SET
    character_id = 'catalog-invalidation-character',
    character_name = '目录失效测试角色'
  WHERE user_id = v_user_id
    AND record_id = 'limited-001';

  SELECT history_revision
  INTO v_scope_before
  FROM public.personal_analysis_scope_state
  WHERE user_id = v_user_id
    AND scope_game_uid = 'legacy'
    AND server_scope = 'legacy';

  SELECT history_revision
  INTO v_owner_before
  FROM public.personal_analysis_owner_state
  WHERE user_id = v_user_id;

  UPDATE public.characters
  SET is_limited = TRUE
  WHERE id = 'catalog-invalidation-character';

  SELECT history_revision
  INTO v_scope_after
  FROM public.personal_analysis_scope_state
  WHERE user_id = v_user_id
    AND scope_game_uid = 'legacy'
    AND server_scope = 'legacy';

  SELECT history_revision
  INTO v_owner_after
  FROM public.personal_analysis_owner_state
  WHERE user_id = v_user_id;

  IF v_scope_after <> v_scope_before + 1
    OR v_owner_after <> v_owner_before + 1
  THEN
    RAISE EXCEPTION 'personal_analysis_character_catalog_invalidation_failed';
  END IF;

  UPDATE public.history
  SET
    character_id = NULL,
    character_name = NULL
  WHERE user_id = v_user_id
    AND record_id = 'limited-001';

  DELETE FROM public.characters
  WHERE id = 'catalog-invalidation-character';

  IF has_function_privilege(
    'authenticated',
    'public.invalidate_personal_analysis_dependencies(text[],text[],text[])',
    'EXECUTE'
  ) OR has_function_privilege(
    'anon',
    'public.invalidate_personal_analysis_dependencies(text[],text[],text[])',
    'EXECUTE'
  ) THEN
    RAISE EXCEPTION 'personal_analysis_catalog_invalidation_privileges_invalid';
  END IF;
END;
$fixture$;

SELECT 'personal_analysis_catalog_invalidation=ok';
`.trim();
}

function buildOfficialImportCommitFixtureSql() {
  return `
DO $fixture$
DECLARE
  v_result JSONB;
  v_user_id UUID := '00000000-0000-0000-0000-000000000001';
BEGIN
  INSERT INTO public.official_import_tasks (
    id,
    user_id,
    source,
    import_mode,
    game_uid,
    server_id,
    status,
    access_key_hash,
    summary
  ) VALUES (
    '00000000-0000-0000-0000-000000000101',
    v_user_id,
    'cn',
    'incremental',
    'rpc-game-1',
    '1',
    'confirming',
    'fixture-access-key-hash-1',
    '{"newRecords":1}'::JSONB
  );
  INSERT INTO public.official_import_staged_records (task_id, ordinal, normalized_record)
  VALUES ('00000000-0000-0000-0000-000000000101', 0,
    '{"history":{"game_uid":"rpc-game-1","server_id":"1","pool_id":"rpc_pool","seq_id":"rpc-seq-1"}}');

  SELECT public.commit_official_import_records(
    '00000000-0000-0000-0000-000000000101',
    v_user_id,
    jsonb_build_array(jsonb_build_object(
      'pool_id', 'rpc_pool',
      'name', 'RPC fixture pool',
      'type', 'limited'
    )),
    jsonb_build_array(jsonb_build_object(
      'record_id', 'rpc-record-1',
      'pool_id', 'rpc_pool',
      'pool_version', 1,
      'seq_id', 'rpc-seq-1',
      'game_uid', 'rpc-game-1',
      'nick_name', 'RPC fixture user',
      'rarity', 6,
      'character_name', 'RPC fixture character',
      'item_name', 'RPC fixture character',
      'character_id', 'rpc-character-1',
      'timestamp', '2026-08-03T12:00:00.000Z',
      'pity', 99,
      'is_free', TRUE,
      'is_info_book', TRUE,
      'is_new', TRUE,
      'is_standard', FALSE,
      'server_id', '1',
      'region', 'cn',
      'batch_id', 'rpc-batch-1',
      'special_type', 'guaranteed'
    ))
  ) INTO v_result;

  IF (v_result ->> 'savedRecords')::INTEGER <> 1
    OR (v_result ->> 'atomicCommit')::BOOLEAN IS NOT TRUE
  THEN
    RAISE EXCEPTION 'official_import_fixture_first_commit_failed: %', v_result;
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM public.history
    WHERE user_id = v_user_id
      AND game_uid = 'rpc-game-1'
      AND server_scope = '1'
      AND pool_id = 'rpc_pool'
      AND seq_id = 'rpc-seq-1'
      AND record_id = 'rpc-record-1'
      AND pool_version = 1
      AND nick_name = 'RPC fixture user'
      AND character_name = 'RPC fixture character'
      AND character_id = 'rpc-character-1'
      AND pity = 80
      AND is_free IS TRUE
      AND is_info_book IS TRUE
      AND is_new IS TRUE
      AND region = 'cn'
      AND batch_id = 'rpc-batch-1'
      AND special_type = 'guaranteed'
  ) THEN
    RAISE EXCEPTION 'official_import_fixture_full_payload_missing';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM public.official_import_tasks
    WHERE id = '00000000-0000-0000-0000-000000000101'
      AND status = 'committed'
      AND committed_at IS NOT NULL
  ) THEN
    RAISE EXCEPTION 'official_import_fixture_task_not_committed';
  END IF;

  INSERT INTO public.official_import_tasks (
    id,
    user_id,
    source,
    import_mode,
    game_uid,
    server_id,
    status,
    access_key_hash,
    summary
  ) VALUES (
    '00000000-0000-0000-0000-000000000102',
    v_user_id,
    'cn',
    'incremental',
    'rpc-game-1',
    '1',
    'confirming',
    'fixture-access-key-hash-2',
    '{"newRecords":1}'::JSONB
  );
  INSERT INTO public.official_import_staged_records (task_id, ordinal, normalized_record)
  VALUES ('00000000-0000-0000-0000-000000000102', 0,
    '{"history":{"game_uid":"rpc-game-1","server_id":"1","pool_id":"rpc_pool","seq_id":"rpc-seq-1"}}');

  PERFORM public.commit_official_import_records(
    '00000000-0000-0000-0000-000000000102',
    v_user_id,
    '[]'::JSONB,
    jsonb_build_array(jsonb_build_object(
      'record_id', 'rpc-record-2',
      'pool_id', 'rpc_pool',
      'pool_version', 2,
      'seq_id', 'rpc-seq-1',
      'game_uid', 'rpc-game-1',
      'nick_name', 'RPC fixture updated',
      'rarity', 5,
      'character_name', 'RPC fixture updated character',
      'item_name', 'RPC fixture updated character',
      'character_id', 'rpc-character-2',
      'timestamp', '2026-08-03T12:01:00.000Z',
      'pity', 7,
      'is_free', FALSE,
      'is_info_book', FALSE,
      'is_new', FALSE,
      'is_standard', TRUE,
      'server_id', '1',
      'region', 'cn',
      'batch_id', 'rpc-batch-2',
      'special_type', 'gift'
    ))
  );

  IF (SELECT COUNT(*) FROM public.history
      WHERE user_id = v_user_id
        AND game_uid = 'rpc-game-1'
        AND server_scope = '1'
        AND pool_id = 'rpc_pool'
        AND seq_id = 'rpc-seq-1') <> 1
  THEN
    RAISE EXCEPTION 'official_import_fixture_conflict_created_duplicate';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM public.history
    WHERE user_id = v_user_id
      AND game_uid = 'rpc-game-1'
      AND server_scope = '1'
      AND pool_id = 'rpc_pool'
      AND seq_id = 'rpc-seq-1'
      AND record_id = 'rpc-record-2'
      AND pool_version = 2
      AND nick_name = 'RPC fixture updated'
      AND character_name = 'RPC fixture updated character'
      AND character_id = 'rpc-character-2'
      AND pity = 7
      AND is_standard IS TRUE
      AND batch_id = 'rpc-batch-2'
      AND special_type = 'gift'
  ) THEN
    RAISE EXCEPTION 'official_import_fixture_conflict_update_incomplete';
  END IF;

  IF has_function_privilege(
    'anon',
    'public.commit_official_import_records(uuid,uuid,jsonb,jsonb)',
    'EXECUTE'
  ) OR has_function_privilege(
    'authenticated',
    'public.commit_official_import_records(uuid,uuid,jsonb,jsonb)',
    'EXECUTE'
  ) OR NOT has_function_privilege(
    'service_role',
    'public.commit_official_import_records(uuid,uuid,jsonb,jsonb)',
    'EXECUTE'
  ) THEN
    RAISE EXCEPTION 'official_import_fixture_function_privileges_invalid';
  END IF;
END;
$fixture$;

SELECT 'official_import_rpc=ok';
`.trim();
}

function buildExtraPoolSubtypeContractSql() {
  return `
CREATE OR REPLACE FUNCTION auth.uid()
RETURNS UUID
LANGUAGE sql
STABLE
AS $$
  SELECT NULLIF(current_setting('request.jwt.claim.sub', true), '')::UUID
$$;

CREATE OR REPLACE FUNCTION auth.role()
RETURNS TEXT
LANGUAGE sql
STABLE
AS $$
  SELECT COALESCE(NULLIF(current_setting('request.jwt.claim.role', true), ''), 'authenticated')
$$;

INSERT INTO auth.users (id, email)
VALUES ('00000000-0000-0000-0000-000000000201', 'extra-pool-admin@example.com')
ON CONFLICT (id) DO NOTHING;

UPDATE public.profiles
SET role = 'super_admin'
WHERE id = '00000000-0000-0000-0000-000000000201';

DO $contract$
DECLARE
  v_actor_id UUID := '00000000-0000-0000-0000-000000000201';
  v_json_signature REGPROCEDURE :=
    'public.admin_upsert_pool_with_aliases(text,jsonb,jsonb,jsonb,jsonb,uuid)'::REGPROCEDURE;
  v_legacy_signature REGPROCEDURE :=
    'public.admin_upsert_pool_with_aliases(text,text,text,text,timestamp with time zone,timestamp with time zone,text,text[],text,jsonb,jsonb,uuid)'::REGPROCEDURE;
BEGIN
  IF NOT has_function_privilege('authenticated', v_json_signature, 'EXECUTE')
    OR NOT has_function_privilege('authenticated', v_legacy_signature, 'EXECUTE')
    OR NOT has_function_privilege('service_role', v_json_signature, 'EXECUTE')
    OR NOT has_function_privilege('service_role', v_legacy_signature, 'EXECUTE')
  THEN
    RAISE EXCEPTION 'extra_pool_rpc_privileges_invalid';
  END IF;

  INSERT INTO public.pools (user_id, pool_id, name, type)
  VALUES (v_actor_id, 'contract_extra_uncategorized', 'Uncategorized extra', 'extra');

  INSERT INTO public.pools (
    user_id, pool_id, name, type,
    extra_subtype, extra_rule_profile
  ) VALUES (
    v_actor_id, 'contract_extra_special', 'Special extra', 'extra',
    'special', 'brilliance_festival_v1'
  );

  INSERT INTO public.pools (
    user_id, pool_id, name, type,
    extra_subtype, extra_rule_profile, extra_series_key, extra_series_phase
  ) VALUES
    (
      v_actor_id, 'contract_extra_reconstruction_character', 'Character reconstruction', 'extra',
      'reconstruction', 'reconstruction_character_v1', 'contract_character_series', 1
    ),
    (
      v_actor_id, 'contract_extra_reconstruction_weapon', 'Weapon reconstruction', 'extra',
      'reconstruction', 'reconstruction_weapon_v1', 'contract_weapon_series', 2
    );

  BEGIN
    INSERT INTO public.pools (
      user_id, pool_id, name, type,
      extra_subtype, extra_rule_profile
    ) VALUES (
      v_actor_id, 'contract_invalid_special_null_profile', 'Invalid special', 'extra',
      'special', NULL
    );
    RAISE EXCEPTION 'special_with_null_profile_was_accepted';
  EXCEPTION
    WHEN check_violation THEN NULL;
  END;

  BEGIN
    INSERT INTO public.pools (
      user_id, pool_id, name, type,
      extra_subtype, extra_rule_profile, extra_series_key, extra_series_phase
    ) VALUES (
      v_actor_id, 'contract_invalid_reconstruction_null_phase', 'Invalid reconstruction', 'extra',
      'reconstruction', 'reconstruction_character_v1', 'contract_invalid_series', NULL
    );
    RAISE EXCEPTION 'reconstruction_with_null_phase_was_accepted';
  EXCEPTION
    WHEN check_violation THEN NULL;
  END;

  BEGIN
    INSERT INTO public.pools (
      user_id, pool_id, name, type,
      extra_subtype, extra_rule_profile, extra_series_key, extra_series_phase
    ) VALUES (
      v_actor_id, 'contract_invalid_claim_character_profile', 'Invalid reconstruction claim', 'extra',
      'reconstruction_claim', 'reconstruction_character_v1', 'contract_invalid_claim_series', 1
    );
    RAISE EXCEPTION 'reconstruction_claim_with_character_profile_was_accepted';
  EXCEPTION
    WHEN check_violation THEN NULL;
  END;

  BEGIN
    INSERT INTO public.pools (
      user_id, pool_id, name, type,
      extra_subtype, extra_rule_profile
    ) VALUES (
      v_actor_id, 'contract_invalid_null_subtype_profile', 'Invalid null subtype', 'extra',
      NULL, 'brilliance_festival_v1'
    );
    RAISE EXCEPTION 'null_subtype_with_profile_was_accepted';
  EXCEPTION
    WHEN check_violation THEN NULL;
  END;

  BEGIN
    INSERT INTO public.pools (
      user_id, pool_id, name, type,
      extra_subtype, extra_rule_profile
    ) VALUES (
      v_actor_id, 'contract_invalid_non_extra_metadata', 'Invalid limited metadata', 'limited',
      'special', 'brilliance_festival_v1'
    );
    RAISE EXCEPTION 'non_extra_metadata_was_accepted';
  EXCEPTION
    WHEN check_violation THEN NULL;
  END;

  INSERT INTO public.pools (
    user_id, pool_id, name, type,
    extra_subtype, extra_rule_profile
  ) VALUES (
    v_actor_id, 'joint_1_2_2', 'Joint contract fixture', 'extra',
    'special', 'brilliance_festival_v1'
  );
END;
$contract$;

SELECT set_config('request.jwt.claim.role', 'authenticated', false);
SELECT set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-000000000201', false);
SET ROLE authenticated;

SELECT public.admin_upsert_pool_with_aliases(
  'contract_legacy_authenticated_extra',
  'Legacy authenticated extra',
  'extra',
  NULL::TEXT,
  NULL::TIMESTAMPTZ,
  NULL::TIMESTAMPTZ,
  NULL::TEXT,
  NULL::TEXT[],
  NULL::TEXT,
  '[]'::JSONB,
  '[]'::JSONB,
  NULL::UUID
);

SELECT public.admin_upsert_pool_with_aliases(
  'joint_1_2_2',
  'Joint updated by legacy overload',
  'extra',
  NULL::TEXT,
  NULL::TIMESTAMPTZ,
  NULL::TIMESTAMPTZ,
  NULL::TEXT,
  NULL::TEXT[],
  NULL::TEXT,
  '[]'::JSONB,
  '[]'::JSONB,
  NULL::UUID
);

DO $contract$
BEGIN
  BEGIN
    PERFORM public.admin_upsert_pool_with_aliases(
      'contract_json_missing_template',
      '{"name":"Strict JSON extra","type":"extra"}'::JSONB,
      '{"name":"Strict JSON extra","type":"extra"}'::JSONB,
      '[]'::JSONB,
      '[]'::JSONB,
      NULL::UUID
    );
    RAISE EXCEPTION 'json_extra_without_template_was_accepted';
  EXCEPTION
    WHEN SQLSTATE '22023' THEN
      IF SQLERRM <> 'extra_pool_template_required' THEN
        RAISE;
      END IF;
  END;
END;
$contract$;

SELECT public.admin_upsert_pool_with_aliases(
  'contract_json_authenticated_special',
  '{"name":"JSON authenticated special","type":"extra","extra_subtype":"special","extra_rule_profile":"brilliance_festival_v1"}'::JSONB,
  '{"name":"JSON authenticated special","type":"extra","extra_subtype":"special","extra_rule_profile":"brilliance_festival_v1"}'::JSONB,
  '[]'::JSONB,
  '[]'::JSONB,
  NULL::UUID
);

RESET ROLE;
SELECT set_config('request.jwt.claim.role', 'service_role', false);
SELECT set_config('request.jwt.claim.sub', '', false);
SET ROLE service_role;

SELECT public.admin_upsert_pool_with_aliases(
  'contract_legacy_service_extra',
  'Legacy service extra',
  'extra',
  NULL::TEXT,
  NULL::TIMESTAMPTZ,
  NULL::TIMESTAMPTZ,
  NULL::TEXT,
  NULL::TEXT[],
  NULL::TEXT,
  '[]'::JSONB,
  '[]'::JSONB,
  '00000000-0000-0000-0000-000000000201'::UUID
);

SELECT public.admin_upsert_pool_with_aliases(
  'contract_json_service_reconstruction',
  '{"name":"JSON service reconstruction","type":"extra","extra_subtype":"reconstruction","extra_rule_profile":"reconstruction_weapon_v1","extra_series_key":"contract_service_series","extra_series_phase":1}'::JSONB,
  '{"name":"JSON service reconstruction","type":"extra","extra_subtype":"reconstruction","extra_rule_profile":"reconstruction_weapon_v1","extra_series_key":"contract_service_series","extra_series_phase":1}'::JSONB,
  '[]'::JSONB,
  '[]'::JSONB,
  '00000000-0000-0000-0000-000000000201'::UUID
);

RESET ROLE;

DO $contract$
BEGIN
  IF (
    SELECT COUNT(*)
    FROM public.pools
    WHERE pool_id IN ('contract_legacy_authenticated_extra', 'contract_legacy_service_extra')
      AND type = 'extra'
      AND extra_subtype IS NULL
      AND extra_rule_profile IS NULL
      AND extra_series_key IS NULL
      AND extra_series_phase IS NULL
  ) <> 2 THEN
    RAISE EXCEPTION 'legacy_extra_was_not_saved_uncategorized';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM public.pools
    WHERE pool_id = 'joint_1_2_2'
      AND type = 'extra'
      AND extra_subtype = 'special'
      AND extra_rule_profile = 'brilliance_festival_v1'
      AND extra_series_key IS NULL
      AND extra_series_phase IS NULL
  ) OR (SELECT COUNT(*) FROM public.pools WHERE pool_id = 'joint_1_2_2') <> 1 THEN
    RAISE EXCEPTION 'joint_1_2_2_identity_or_classification_changed';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM public.pools
    WHERE pool_id = 'contract_json_authenticated_special'
      AND extra_subtype = 'special'
      AND extra_rule_profile = 'brilliance_festival_v1'
  ) OR NOT EXISTS (
    SELECT 1
    FROM public.pools
    WHERE pool_id = 'contract_json_service_reconstruction'
      AND extra_subtype = 'reconstruction_claim'
      AND extra_rule_profile = 'reconstruction_weapon_v1'
      AND extra_series_key = 'contract_service_series'
      AND extra_series_phase = 1
  ) THEN
    RAISE EXCEPTION 'json_overload_explicit_classification_missing';
  END IF;
END;
$contract$;

SELECT 'extra_pool_subtypes_contract=ok';
`.trim();
}

function buildReconstructionPromotionContractSql() {
  return `
CREATE OR REPLACE FUNCTION auth.role()
RETURNS TEXT
LANGUAGE sql
STABLE
AS $$
  SELECT COALESCE(NULLIF(current_setting('request.jwt.claim.role', true), ''), 'authenticated')
$$;

DO $contract$
DECLARE
  v_timeline JSONB;
  v_version JSONB;
BEGIN
  IF (
    SELECT COUNT(*)
    FROM public.pools
    WHERE pool_id IN (
      'joint_manual_extra_reconstruction_yvonne_p1',
      'joint_manual_extra_reconstruction_arttyrant_p1'
    )
      AND user_id IS NULL
      AND type = 'extra'
      AND (
        (pool_id = 'joint_manual_extra_reconstruction_yvonne_p1' AND extra_subtype = 'reconstruction')
        OR (pool_id = 'joint_manual_extra_reconstruction_arttyrant_p1' AND extra_subtype = 'reconstruction_claim')
      )
      AND extra_series_key = 'reconstruction-xuesong-youmeng'
      AND extra_series_phase = 1
      AND locked = TRUE
      AND banner_url IS NULL
      AND start_time = '2026-09-24T12:00:00+08:00'::TIMESTAMPTZ
      AND end_time IS NULL
      AND description LIKE '%版本更新维护前%'
  ) <> 2 THEN
    RAISE EXCEPTION 'reconstruction_seed_pool_contract_invalid';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM public.pools
    WHERE pool_id = 'joint_manual_extra_reconstruction_yvonne_p1'
      AND name = '绚丽异彩'
      AND extra_rule_profile = 'reconstruction_character_v1'
      AND up_character = '伊冯'
      AND featured_characters = ARRAY['chr_0017_yvonne']::TEXT[]
  ) OR NOT EXISTS (
    SELECT 1
    FROM public.pools
    WHERE pool_id = 'joint_manual_extra_reconstruction_arttyrant_p1'
      AND name = '点绘申领'
      AND extra_rule_profile = 'reconstruction_weapon_v1'
      AND up_character = '艺术暴君'
      AND featured_characters = ARRAY['wpn_pistol_0010']::TEXT[]
  ) THEN
    RAISE EXCEPTION 'reconstruction_seed_pool_profile_invalid';
  END IF;

  IF (
    SELECT COUNT(*)
    FROM public.pool_characters
    WHERE pool_id = 'joint_manual_extra_reconstruction_yvonne_p1'
      AND character_id IN (
        'chr_0017_yvonne',
        'chr_0009_azrila',
        'chr_0015_lifeng',
        'chr_0025_ardelia',
        'chr_0026_lastrite',
        'chr_0029_pograni'
      )
  ) <> 6 OR NOT EXISTS (
    SELECT 1
    FROM public.pool_characters
    WHERE pool_id = 'joint_manual_extra_reconstruction_yvonne_p1'
      AND character_id = 'chr_0017_yvonne'
      AND is_up = TRUE
  ) OR EXISTS (
    SELECT 1
    FROM public.pool_characters
    WHERE pool_id = 'joint_manual_extra_reconstruction_yvonne_p1'
      AND character_id <> 'chr_0017_yvonne'
      AND is_up = TRUE
  ) OR NOT EXISTS (
    SELECT 1
    FROM public.pool_characters
    WHERE pool_id = 'joint_manual_extra_reconstruction_arttyrant_p1'
      AND character_id = 'wpn_pistol_0010'
      AND is_up = TRUE
  ) THEN
    RAISE EXCEPTION 'reconstruction_seed_roster_invalid';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM public.version_content_snapshots
    WHERE version_key = 'version-6'
      AND revision = 1
      AND title = '雪凇幽梦'
      AND starts_at = '2026-09-02T06:00:00+08:00'::TIMESTAMPTZ
      AND ends_at IS NULL
      AND pool_bindings->>'reconstruction-xuesong-youmeng-character-p1' = 'joint_manual_extra_reconstruction_yvonne_p1'
      AND pool_bindings->>'reconstruction-xuesong-youmeng-weapon-p1' = 'joint_manual_extra_reconstruction_arttyrant_p1'
      AND jsonb_array_length(content->'events') >= 2
  ) THEN
    RAISE EXCEPTION 'reconstruction_version_snapshot_invalid';
  END IF;

  SELECT value::JSONB
  INTO v_timeline
  FROM public.site_config
  WHERE key = 'home_version_timeline';

  SELECT version_row
  INTO v_version
  FROM jsonb_array_elements(v_timeline->'versions') AS version_row
  WHERE version_row->>'id' = 'version-6';

  IF v_version->>'name' <> '雪凇幽梦'
    OR v_version->'ends_at' <> 'null'::JSONB
    OR (v_version->>'enabled')::BOOLEAN IS NOT TRUE
    OR (v_version->>'order')::INTEGER <> 60
    OR NOT (v_version->'pool_ids' @> '["joint_manual_extra_reconstruction_yvonne_p1","joint_manual_extra_reconstruction_arttyrant_p1"]'::JSONB)
  THEN
    RAISE EXCEPTION 'reconstruction_home_timeline_invalid';
  END IF;

  IF NOT has_function_privilege(
    'service_role',
    'public.promote_manual_pool_to_official_id(text,jsonb)'::REGPROCEDURE,
    'EXECUTE'
  ) OR has_function_privilege(
    'authenticated',
    'public.promote_manual_pool_to_official_id(text,jsonb)'::REGPROCEDURE,
    'EXECUTE'
  ) THEN
    RAISE EXCEPTION 'reconstruction_promotion_privileges_invalid';
  END IF;
END;
$contract$;

UPDATE public.pools
SET
  description = 'promotion-preserved-description',
  banner_url = '/banners/promotion-preserved.webp',
  locked = TRUE
WHERE pool_id = 'joint_manual_extra_reconstruction_arttyrant_p1';

INSERT INTO public.pools (pool_id, user_id, name, type, locked)
VALUES ('joint_9_0_2', NULL, 'Imported reconstruction claim', 'extra', FALSE)
ON CONFLICT (pool_id) DO NOTHING;

INSERT INTO public.pool_characters (pool_id, character_id, is_up)
VALUES ('joint_9_0_2', 'wpn_pistol_0010', FALSE)
ON CONFLICT (pool_id, character_id) DO UPDATE SET is_up = FALSE;

INSERT INTO public.history (
  user_id,
  record_id,
  pool_id,
  rarity,
  game_uid,
  seq_id,
  server_id,
  item_name
)
VALUES
  (
    '00000000-0000-0000-0000-000000000001',
    'promotion-conflict-manual',
    'joint_manual_extra_reconstruction_arttyrant_p1',
    6,
    'promotion-game',
    'promotion-conflict-seq',
    '1',
    '艺术暴君'
  ),
  (
    '00000000-0000-0000-0000-000000000001',
    'promotion-conflict-official',
    'joint_9_0_2',
    6,
    'promotion-game',
    'promotion-conflict-seq',
    '1',
    '艺术暴君'
  ),
  (
    '00000000-0000-0000-0000-000000000001',
    'promotion-migrate-manual',
    'joint_manual_extra_reconstruction_arttyrant_p1',
    6,
    'promotion-game',
    'promotion-migrate-seq',
    '1',
    '艺术暴君'
  );

SELECT set_config('request.jwt.claim.role', 'service_role', false);
SET ROLE service_role;
SELECT public.promote_manual_pool_to_official_id(
  'joint_manual_extra_reconstruction_arttyrant_p1',
  '{"pool_id":"joint_9_0_2","name":"点绘申领","type":"extra","start_time":"2026-09-24T12:00:00+08:00","up_character":"艺术暴君","featured_characters":["wpn_pistol_0010"]}'::JSONB
);
RESET ROLE;

DO $contract$
DECLARE
  v_timeline JSONB;
BEGIN
  IF EXISTS (
    SELECT 1 FROM public.pools
    WHERE pool_id = 'joint_manual_extra_reconstruction_arttyrant_p1'
  ) OR NOT EXISTS (
    SELECT 1
    FROM public.pools
    WHERE pool_id = 'joint_9_0_2'
      AND type = 'extra'
      AND extra_subtype = 'reconstruction_claim'
      AND extra_rule_profile = 'reconstruction_weapon_v1'
      AND extra_series_key = 'reconstruction-xuesong-youmeng'
      AND extra_series_phase = 1
      AND description = 'promotion-preserved-description'
      AND banner_url = '/banners/promotion-preserved.webp'
      AND locked = TRUE
  ) THEN
    RAISE EXCEPTION 'reconstruction_promoted_pool_invalid';
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.history
    WHERE pool_id = 'joint_manual_extra_reconstruction_arttyrant_p1'
  ) OR (
    SELECT COUNT(*) FROM public.history
    WHERE pool_id = 'joint_9_0_2'
      AND game_uid = 'promotion-game'
  ) <> 2 THEN
    RAISE EXCEPTION 'reconstruction_promoted_history_invalid';
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.pool_characters
    WHERE pool_id = 'joint_manual_extra_reconstruction_arttyrant_p1'
  ) OR NOT EXISTS (
    SELECT 1 FROM public.pool_characters
    WHERE pool_id = 'joint_9_0_2'
      AND character_id = 'wpn_pistol_0010'
      AND is_up = TRUE
  ) THEN
    RAISE EXCEPTION 'reconstruction_promoted_roster_invalid';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.pool_id_aliases
    WHERE source = 'manual_placeholder'
      AND alias_id = 'joint_manual_extra_reconstruction_arttyrant_p1'
      AND pool_id = 'joint_9_0_2'
  ) OR NOT EXISTS (
    SELECT 1 FROM public.pool_id_aliases
    WHERE source = 'official_api'
      AND alias_id = 'joint_9_0_2'
      AND pool_id = 'joint_9_0_2'
  ) THEN
    RAISE EXCEPTION 'reconstruction_promoted_aliases_invalid';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM public.version_content_snapshots
    WHERE EXISTS (
      SELECT 1 FROM jsonb_each(pool_bindings) AS binding(binding_key, binding_value)
      WHERE binding_value = to_jsonb('joint_manual_extra_reconstruction_arttyrant_p1'::TEXT)
    )
  ) OR NOT EXISTS (
    SELECT 1
    FROM public.version_content_snapshots
    WHERE version_key = 'version-6'
      AND pool_bindings->>'reconstruction-xuesong-youmeng-weapon-p1' = 'joint_9_0_2'
  ) THEN
    RAISE EXCEPTION 'reconstruction_promoted_bindings_invalid';
  END IF;

  SELECT value::JSONB
  INTO v_timeline
  FROM public.site_config
  WHERE key = 'home_version_timeline';

  IF v_timeline::TEXT LIKE '%joint_manual_extra_reconstruction_arttyrant_p1%'
    OR v_timeline::TEXT NOT LIKE '%joint_9_0_2%'
  THEN
    RAISE EXCEPTION 'reconstruction_promoted_timeline_invalid';
  END IF;
END;
$contract$;

SELECT 'reconstruction_promotion_contract=ok';
`.trim();
}

async function main() {
  const historyPeriodOnly = process.argv.includes('--history-pool-version');
  const auditRepairOnly = process.argv.includes('--audit-repair');
  const upgrade = auditRepairOnly && process.argv.includes('--upgrade');
  let baselineSql = await readFile(baselinePath, 'utf8');
  const repairMarker = '-- >>> BEGIN MIGRATION: active/2026112901_admin_user_history_pools.sql';
  const repairStart = baselineSql.indexOf(repairMarker);
  if (auditRepairOnly && repairStart === -1) throw new Error('Regenerate the baseline before running the audit repair checks.');
  const repairSql = upgrade ? baselineSql.slice(repairStart) : '';
  if (upgrade) baselineSql = baselineSql.slice(0, repairStart);
  if (historyPeriodOnly) {
    // Exercise the historical schema through 189 plus the period and rerun fixes.
    baselineSql = baselineSql.replace(
      /-- >>> BEGIN MIGRATION: ([^\n]+)\n[\s\S]*?-- <<< END MIGRATION: \1/g,
      (block, name) => {
        const number = Number(path.basename(name).match(/^\d+/)?.[0]);
        return name.startsWith('open-lottery/') || (number >= 190 && ![194, 195, 196, 197, 198].includes(number)) ? '' : block;
      }
    );
  }

  const dockerVersion = await run('docker', ['version', '--format', '{{.Server.Version}}'], { allowFailure: true });
  if (dockerVersion.code !== 0) {
    throw new Error(
      'Docker daemon is not available. Start Docker Desktop or another Docker engine before running this smoke test.'
    );
  }

  try {
    await run('docker', [
      'run',
      '--name',
      containerName,
      '--rm',
      '-d',
      '-e',
      `POSTGRES_PASSWORD=${postgresPassword}`,
      '-e',
      'POSTGRES_HOST_AUTH_METHOD=trust',
      postgresImage,
    ]);

    await waitForPostgres();

    await run(
      'docker',
      ['exec', '-i', containerName, 'psql', '-v', 'ON_ERROR_STOP=1', '-U', 'postgres', '-d', databaseName],
      { input: `${buildSupabaseStubSql()}\n` }
    );

    await run(
      'docker',
      ['exec', '-i', containerName, 'psql', '-v', 'ON_ERROR_STOP=1', '-U', 'postgres', '-d', databaseName],
      { input: baselineSql }
    );

    if (auditRepairOnly) {
      const testSql = (await Promise.all(['android-oauth.sql', 'four-round-audit-repairs.sql', 'file-import-jobs.sql', 'statistics-recovery.sql'].map(name =>
        readFile(path.join(projectRoot, 'supabase', 'tests', name), 'utf8')))).join('\n');
      const populatedUpgrade = upgrade ? `
        INSERT INTO auth.users(id,email) VALUES ('00000000-0000-0000-0000-000000000211','upgrade@example.test');
        INSERT INTO public.pools(user_id,pool_id,name,type) VALUES ('00000000-0000-0000-0000-000000000211','upgrade_pool','Legacy catalog','limited');
        INSERT INTO public.history(user_id,record_id,game_uid,seq_id,server_id,pool_id,rarity,timestamp)
          VALUES ('00000000-0000-0000-0000-000000000211','legacy-source','old-game','4','1','upgrade_pool',6,'2026-01-01');
        CREATE TEMP TABLE prior_upgrade AS SELECT h.id, s.history_revision FROM public.history h JOIN public.personal_analysis_owner_state s USING(user_id) WHERE h.record_id='legacy-source';
        ${repairSql}
        DO $$ BEGIN
          IF NOT EXISTS (SELECT 1 FROM prior_upgrade old JOIN public.history h ON h.id=old.id
            JOIN public.personal_analysis_owner_state s USING(user_id)
            WHERE h.record_id='legacy-source' AND h.seq_id='4' AND h.import_free_status_known AND NOT h.target_status_explicit
              AND s.analysis_schema_version=${PERSONAL_ANALYSIS_SCHEMA_VERSION} AND s.history_revision>old.history_revision) THEN
            RAISE EXCEPTION 'Populated upgrade lost a physical history identity or did not queue its analysis'; END IF;
          DELETE FROM auth.users WHERE id='00000000-0000-0000-0000-000000000211';
          IF NOT EXISTS(SELECT 1 FROM public.get_app_visible_pools() WHERE pool_id='upgrade_pool') THEN RAISE EXCEPTION 'Legacy shared catalog disappeared'; END IF;
        END $$;` : '';
      const result = await run('docker',
        ['exec', '-i', containerName, 'psql', '-v', 'ON_ERROR_STOP=1', '-U', 'postgres', '-d', databaseName],
        { input: `${populatedUpgrade}\n${testSql}` }
      );
      console.log(result.stdout.trim());
      console.log(`Audit repair SQL checks (${upgrade ? 'upgrade' : 'fresh install'}): OK`);
      if (process.argv.includes('--audit-trends')) {
        const legacySql = await readFile(path.join(projectRoot, 'supabase', 'migrations', '118_add_public_pool_trend_cache.sql'), 'utf8');
        const currentSql = await readFile(path.join(projectRoot, 'supabase', 'migrations', '2026112907_publish_public_trend_cache.sql'), 'utf8');
        const oldQuery = legacySql.slice(legacySql.indexOf('  WITH paid_history'), legacySql.indexOf('  GET DIAGNOSTICS v_refreshed_count'))
          .replace('FROM public.history AS h', 'FROM public.statistics_history AS h')
          .replace(/INSERT INTO public\.public_pool_trend_cache \([\s\S]*?\)\s*SELECT/, 'SELECT')
          .replace(/,\s*v_updated_at\s+FROM metric_rows/, ' AS source_version FROM metric_rows');
        const newQuery = currentSql.slice(currentSql.indexOf('  WITH daily'), currentSql.indexOf('  -- Row-level writes'));
        const fixtureSql = `
          SET work_mem = '16MB';
          SET TIME ZONE 'Asia/Shanghai';
          SET session_replication_role = replica;
          INSERT INTO public.history (user_id, record_id, game_uid, server_id, pool_id, seq_id, timestamp, rarity, is_standard, is_free, is_new)
          SELECT '00000000-0000-0000-0000-000000000123', seq::text, 'fixture', '1',
                 'special_fixture_' || (seq % 46), seq::text,
                 '2026-01-01T15:30:00Z'::timestamptz + (seq % 360) * interval '5 hours',
                 CASE WHEN seq % 50 = 0 THEN 6 WHEN seq % 10 = 0 THEN 5 ELSE 4 END, false, false, false
          FROM generate_series(1, 160000) seq;
          SET session_replication_role = origin;
        `;
        const compare = [40000, 160000].map(rows => {
          const restrict = query => query.replace('WHERE h.pool_id IS NOT NULL', `WHERE h.record_id::bigint <= ${rows} AND h.pool_id IS NOT NULL`);
          return `
            SELECT 'rows=${rows}' AS fixture;
            EXPLAIN (ANALYZE, BUFFERS, SUMMARY) CREATE TEMP TABLE old_trend AS ${restrict(oldQuery)}
            EXPLAIN (ANALYZE, BUFFERS, SUMMARY) CREATE TEMP TABLE new_trend AS ${restrict(newQuery)}
            DO $$ BEGIN
              IF EXISTS ((SELECT * FROM old_trend EXCEPT ALL SELECT * FROM new_trend)
                UNION ALL (SELECT * FROM new_trend EXCEPT ALL SELECT * FROM old_trend)) THEN
                RAISE EXCEPTION 'Trend metric or source version mismatch at ${rows} rows';
              END IF;
            END $$;
            SELECT count(*) AS matching_buckets FROM new_trend;
            DROP TABLE old_trend, new_trend;
          `;
        }).join('\n');
        const benchmark = await run('docker', ['exec', '-i', containerName, 'psql', '-v', 'ON_ERROR_STOP=1', '-U', 'postgres'],
          { input: fixtureSql + compare });
        for (const line of benchmark.stdout.split('\n')) {
          if (/^\s*(rows=|Buffers:.*temp |Execution Time:|matching_buckets|\d+\s*$)/.test(line)) console.log(line.trim());
        }

        const psql = input => run('docker', ['exec', '-i', containerName, 'psql', '-A', '-t', '-v', 'ON_ERROR_STOP=1', '-U', 'postgres'], { input });
        const readBucketCount = `SET statement_timeout = '1500ms'; SELECT count(*) FROM public.public_pool_trend_cache;`;
        const readCount = async () => Number((await psql(readBucketCount)).stdout.trim().split(/\r?\n/).at(-1));
        await psql(`INSERT INTO public.public_pool_trend_cache (metric, granularity, period_start, pool_type, pool_id, value, source_version)
          VALUES ('pulls', 'day', DATE '2025-01-01', 'all', 'all', 20, 'previous-generation');`);
        const before = await readCount();
        const publish = psql(`SET application_name = 'audit_trend_publish'; BEGIN;
          SELECT public.refresh_public_pool_trend_cache(); SELECT pg_sleep(5); COMMIT;`);
        try {
          let active = false;
          for (let attempt = 0; attempt < 12 && !active; attempt++) {
            const status = await psql(`SELECT EXISTS (SELECT 1 FROM pg_stat_activity WHERE application_name = 'audit_trend_publish' AND wait_event = 'PgSleep');`);
            active = status.stdout.trim() === 't';
          }
          if (!active || await readCount() !== before) throw new Error('Concurrent trend reader did not observe the prior publication.');
          await assert.rejects(psql(`\\set VERBOSITY verbose
            SET statement_timeout = '100ms'; SELECT public.refresh_public_pool_trend_cache();`), /57014:.*statement timeout/);
          if (await readCount() !== before) throw new Error('A timed-out contender changed the published cache.');
          console.log('A 100 ms caller deadline canceled a concurrent trend refresh and preserved the readable generation.');
        } finally {
          await publish;
        }
        const after = await readCount();
        if (after <= before) throw new Error('Committed publication did not replace the previous generation.');
        await psql(`BEGIN;
          CREATE FUNCTION pg_temp.reject_trend_insert() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
            RAISE EXCEPTION USING ERRCODE = 'check_violation', MESSAGE = 'synthetic trend insert failure';
          END $$;
          CREATE TRIGGER audit_trend_insert_failure BEFORE INSERT ON public.public_pool_trend_cache
          FOR EACH STATEMENT EXECUTE FUNCTION pg_temp.reject_trend_insert();
          DO $$ BEGIN
            BEGIN
              PERFORM public.refresh_public_pool_trend_cache();
              RAISE EXCEPTION 'Expected trend publication failure';
            EXCEPTION WHEN check_violation THEN NULL;
            END;
            IF (SELECT count(*) FROM public.public_pool_trend_cache) <> ${after} THEN
              RAISE EXCEPTION 'Trend cache changed after a failed publish';
            END IF;
          END $$;
          ROLLBACK;`);
        console.log(`Concurrent read and failed publication rollback: OK (${before} → ${after} rows)`);

        await psql(`UPDATE public.statistics_jobs SET next_refresh_at = now() + interval '1 day', computed_at = now();
          INSERT INTO public.statistics_jobs (scope_key, next_refresh_at) VALUES ('audit_lease_first', '-infinity'), ('audit_lease_second', '-infinity');
          INSERT INTO public.statistics_snapshots (scope_key, schema_version, payload, computed_at, source_revision)
          VALUES ('audit_lease_first', 'audit', '{"complete":true}', now(), 0);`);
        const firstLease = '00000000-0000-0000-0000-000000000001';
        const secondLease = '00000000-0000-0000-0000-000000000002';
        const firstClaim = psql(`SET application_name = 'audit_first_claim'; BEGIN;
          SELECT public.claim_statistics_job('${firstLease}')->>'scopeKey'; SELECT pg_sleep(5); COMMIT;`);
        try {
          let claimed = false;
          for (let attempt = 0; attempt < 12 && !claimed; attempt++) {
            const status = await psql(`SELECT EXISTS (SELECT 1 FROM pg_stat_activity WHERE application_name = 'audit_first_claim' AND wait_event = 'PgSleep');`);
            claimed = status.stdout.trim() === 't';
          }
          const second = await psql(`SET statement_timeout = '1500ms'; SELECT public.claim_statistics_job('${secondLease}')->>'scopeKey';`);
          if (!claimed || !second.stdout.includes('audit_lease_second')) throw new Error('Worker claim did not skip the locked job.');
        } finally {
          if (!(await firstClaim).stdout.includes('audit_lease_first')) throw new Error('First Worker did not receive the seeded job.');
        }
        await psql(`DO $$ BEGIN
          UPDATE public.statistics_jobs SET revision = revision + 1 WHERE scope_key = 'audit_lease_first';
          IF public.publish_statistics_snapshot('audit_lease_first', 1, '${firstLease}', '{"complete":false}', 'audit')
            OR NOT EXISTS (SELECT 1 FROM public.statistics_snapshots WHERE scope_key = 'audit_lease_first' AND source_revision = 0) THEN
            RAISE EXCEPTION 'A stale Worker publication replaced the previous snapshot';
          END IF;
          PERFORM public.fail_statistics_job('audit_lease_second', '${secondLease}');
          IF NOT EXISTS (SELECT 1 FROM public.statistics_jobs WHERE scope_key = 'audit_lease_second'
            AND lease_id IS NULL AND retry_at > now() AND failure_count = 1) THEN
            RAISE EXCEPTION 'Worker failure did not release the lease and set retry';
          END IF;
        END $$;`);
        console.log('Worker concurrent claims, stale publication, and retry lease: OK');

        const actor = '00000000-0000-0000-0000-000000000124';
        const pool = 'special_audit_roster';
        const version = '2026-01-01T00:00:00Z';
        await psql(`INSERT INTO auth.users (id, email) VALUES ('${actor}', 'audit-catalog@example.test');
          INSERT INTO public.characters (id, name, rarity, type) VALUES
            ('audit_roster_first', 'Fixture first', 6, 'character'), ('audit_roster_second', 'Fixture second', 6, 'character');
          INSERT INTO public.pools (user_id, pool_id, name, type, updated_at)
            VALUES ('${actor}', '${pool}', 'Fixture pool', 'limited', '${version}');`);
        const saveRoster = character => `SELECT public.save_pool_catalog_checked('${pool}', '{"name":"Fixture pool","type":"limited"}', '{"roster_status":"complete"}', '[]',
          '[{"character_id":"${character}","is_up":true}]', '${actor}', '${version}');`;
        const firstSave = psql(`SET application_name = 'audit_catalog_first';
          SET request.jwt.claim.role = 'service_role'; BEGIN; ${saveRoster('audit_roster_first')}
          SELECT pg_sleep(5); COMMIT;`).then(() => null, error => error);
        try {
          let firstActive = false;
          for (let attempt = 0; attempt < 12 && !firstActive; attempt++) {
            const status = await psql(`SELECT EXISTS (SELECT 1 FROM pg_stat_activity WHERE application_name = 'audit_catalog_first' AND wait_event = 'PgSleep');`);
            firstActive = status.stdout.trim() === 't';
          }
          if (!firstActive) throw new Error('First catalog update did not hold its transaction open.');
          await psql(`SET request.jwt.claim.role = 'service_role'; SET lock_timeout = '10s'; DO $$ BEGIN
            BEGIN ${saveRoster('audit_roster_second').replace('SELECT', 'PERFORM')}
              RAISE EXCEPTION 'A stale catalog write replaced another administrator’s roster';
            EXCEPTION WHEN SQLSTATE 'PT409' THEN IF SQLERRM <> 'pool_catalog_edit_conflict' THEN RAISE; END IF;
            END;
          END $$;`);
        } finally {
          const error = await firstSave;
          if (error) throw error;
        }
        await psql(`SET request.jwt.claim.role = 'service_role'; BEGIN;
          CREATE FUNCTION pg_temp.reject_pool_delete() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
            RAISE EXCEPTION USING ERRCODE = 'check_violation', MESSAGE = 'synthetic pool delete failure';
          END $$;
          CREATE TRIGGER audit_pool_delete_failure BEFORE DELETE ON public.pools
            FOR EACH ROW WHEN (OLD.pool_id = '${pool}') EXECUTE FUNCTION pg_temp.reject_pool_delete();
          DO $$ BEGIN
            BEGIN
              PERFORM public.delete_pool_catalog_checked('${pool}', (SELECT updated_at FROM public.pools WHERE pool_id = '${pool}'));
              RAISE EXCEPTION 'Expected catalog deletion failure';
            EXCEPTION WHEN check_violation THEN NULL;
            END;
            IF (SELECT array_agg(character_id) FROM public.pool_characters WHERE pool_id = '${pool}') IS DISTINCT FROM ARRAY['audit_roster_first'] THEN
              RAISE EXCEPTION 'The roster changed after a stale save or failed delete';
            END IF;
          END $$; ROLLBACK;`);
        console.log('Catalog concurrent saves and roster rollback on failed delete: OK');
        const importRows = [1, 2].map(n => ({ record_id: `audit-${n}`, game_uid: 'concurrent-file',
          server_id: '1', pool_id: pool, seq_id: String(n), timestamp: version, rarity: 4, item_name: 'Fixture' }));
        const saveFile = `SELECT public.save_file_history_rows('${actor}', '${JSON.stringify(importRows)}', gen_random_uuid(), 0);`;
        const receipts = await Promise.all([psql(`BEGIN; ${saveFile} SELECT pg_sleep(1); COMMIT;`), psql(saveFile)]);
        const counts = receipts.map(({ stdout }) => JSON.parse(stdout.split('\n').find(line => line.startsWith('{'))));
        const stored = await psql(`SELECT count(*) FROM public.history WHERE user_id='${actor}' AND game_uid='concurrent-file';`);
        if (counts.reduce((n,r)=>n+r.inserted,0) !== 2 || counts.reduce((n,r)=>n+r.existing,0) !== 2
          || counts.some(r => r.conflicts !== 0) || stored.stdout.trim() !== '2') throw new Error('Concurrent imports produced incorrect receipts or history count.');
        console.log('Two independent file imports, four receipt entries, two persisted rows: OK');
      }
      return;
    }

    if (historyPeriodOnly) {
      const periodSql = await readFile(path.join(projectRoot, 'supabase', 'tests', 'history-pool-version.sql'), 'utf8');
      await run('docker',
        ['exec', '-i', containerName, 'psql', '-v', 'ON_ERROR_STOP=1', '-U', 'postgres', '-d', databaseName],
        { input: `INSERT INTO auth.users (id, email) VALUES ('00000000-0000-0000-0000-000000000001', 'period@example.com');\n${buildOfficialImportCommitFixtureSql()}\n${periodSql}` }
      );
      console.log('- migration 194 period contract: OK');
      const characterPromotionSql = await readFile(
        path.join(projectRoot, 'supabase', 'migrations', '198_promote_official_rerun_character_pool.sql'), 'utf8'
      );
      const characterPromotionTest = await readFile(
        path.join(projectRoot, 'supabase', 'tests', 'official-rerun-character-id.sql'), 'utf8'
      );
      await run('docker',
        ['exec', '-i', containerName, 'psql', '-v', 'ON_ERROR_STOP=1', '-U', 'postgres', '-d', databaseName],
        { input: characterPromotionTest.replace('-- APPLY CHARACTER PROMOTION', `${characterPromotionSql}\n${characterPromotionSql}`) }
      );
      console.log('- migration 198 observed character ID promotion and idempotency: OK');
      const existingPoolSql = await readFile(path.join(projectRoot, 'supabase', 'tests', 'official-import-existing-pools.sql'), 'utf8');
      await run('docker',
        ['exec', '-i', containerName, 'psql', '-v', 'ON_ERROR_STOP=1', '-U', 'postgres', '-d', databaseName],
        { input: existingPoolSql }
      );
      console.log('- migration 196 existing/new/empty pool statement triggers: OK');

      const promotionSql = await readFile(path.join(projectRoot, 'supabase', 'tests', 'reconstruction-rerun-promotion.sql'), 'utf8');
      const promotionVerification = await run('docker',
        ['exec', '-i', containerName, 'psql', '-v', 'ON_ERROR_STOP=1', '-U', 'postgres', '-d', databaseName, '-At'],
        { input: promotionSql }
      );
      if (!promotionVerification.stdout.includes('reconstruction_rerun_promotion=ok')) {
        throw new Error(
          `Rerun promotion contract returned incomplete output:\n${promotionVerification.stdout}`
        );
      }
      console.log('- migration 195 rerun promotion contract: OK');

      // Running the promotion migration a second time must be a harmless no-op.
      const promotionMigrationSql = await readFile(
        path.join(projectRoot, 'supabase', 'migrations', '195_reconcile_official_rerun_weapon_pool.sql'),
        'utf8'
      );
      await run('docker',
        ['exec', '-i', containerName, 'psql', '-v', 'ON_ERROR_STOP=1', '-U', 'postgres', '-d', databaseName],
        { input: promotionMigrationSql }
      );

      const afterRerunSql = await readFile(
        path.join(projectRoot, 'supabase', 'tests', 'reconstruction-rerun-promotion-after-rerun.sql'),
        'utf8'
      );
      const afterRerunVerification = await run('docker',
        ['exec', '-i', containerName, 'psql', '-v', 'ON_ERROR_STOP=1', '-U', 'postgres', '-d', databaseName, '-At'],
        { input: afterRerunSql }
      );
      if (!afterRerunVerification.stdout.includes('reconstruction_rerun_promotion_idempotent=ok')) {
        throw new Error(
          `Rerun promotion idempotency returned incomplete output:\n${afterRerunVerification.stdout}`
        );
      }
      console.log('- migration 195 second run idempotency: OK');
      console.log('[verify-history-pool-version] PostgreSQL contract OK (baseline through 189 + migrations 194–198; optional statistics absent)');
      return;
    }

    await run(
      'docker',
      ['exec', '-i', containerName, 'psql', '-v', 'ON_ERROR_STOP=1', '-U', 'postgres', '-d', databaseName],
      { input: `${buildTargetIntervalFixtureSql()}\n` }
    );

    const personalAnalysisScopeVerification = await run(
      'docker',
      ['exec', '-i', containerName, 'psql', '-v', 'ON_ERROR_STOP=1', '-U', 'postgres', '-d', databaseName, '-At'],
      { input: `${buildPersonalAnalysisScopeRevisionFixtureSql()}\n` }
    );

    if (!personalAnalysisScopeVerification.stdout.includes('personal_analysis_scope_revisions=ok')) {
      throw new Error(
        `Personal analysis scope verification returned incomplete output:\n${personalAnalysisScopeVerification.stdout}`
      );
    }

    const personalAnalysisSnapshotQueueVerification = await run(
      'docker',
      ['exec', '-i', containerName, 'psql', '-v', 'ON_ERROR_STOP=1', '-U', 'postgres', '-d', databaseName, '-At'],
      { input: `${buildPersonalAnalysisSnapshotQueueFixtureSql()}\n` }
    );

    if (!personalAnalysisSnapshotQueueVerification.stdout.includes('personal_analysis_snapshot_queue=ok')) {
      throw new Error(
        `Personal analysis snapshot queue verification returned incomplete output:\n${personalAnalysisSnapshotQueueVerification.stdout}`
      );
    }

    const personalAnalysisCatalogInvalidationVerification = await run(
      'docker',
      ['exec', '-i', containerName, 'psql', '-v', 'ON_ERROR_STOP=1', '-U', 'postgres', '-d', databaseName, '-At'],
      { input: `${buildPersonalAnalysisCatalogInvalidationFixtureSql()}\n` }
    );

    if (!personalAnalysisCatalogInvalidationVerification.stdout.includes('personal_analysis_catalog_invalidation=ok')) {
      throw new Error(
        `Personal analysis catalog invalidation verification returned incomplete output:\n${personalAnalysisCatalogInvalidationVerification.stdout}`
      );
    }

    const officialImportVerification = await run(
      'docker',
      ['exec', '-i', containerName, 'psql', '-v', 'ON_ERROR_STOP=1', '-U', 'postgres', '-d', databaseName, '-At'],
      { input: `${buildOfficialImportCommitFixtureSql()}\n` }
    );

    if (!officialImportVerification.stdout.includes('official_import_rpc=ok')) {
      throw new Error(
        `Official import RPC verification returned incomplete output:\n${officialImportVerification.stdout}`
      );
    }

    const poolVersionSql = await readFile(path.join(projectRoot, 'supabase', 'tests', 'history-pool-version.sql'), 'utf8');
    await run(
      'docker',
      ['exec', '-i', containerName, 'psql', '-v', 'ON_ERROR_STOP=1', '-U', 'postgres', '-d', databaseName],
      { input: poolVersionSql }
    );
    console.log('- history pool_version SQL contract: OK');

    const extraPoolSubtypeVerification = await run(
      'docker',
      ['exec', '-i', containerName, 'psql', '-v', 'ON_ERROR_STOP=1', '-U', 'postgres', '-d', databaseName, '-At'],
      { input: `${buildExtraPoolSubtypeContractSql()}\n` }
    );

    if (!extraPoolSubtypeVerification.stdout.includes('extra_pool_subtypes_contract=ok')) {
      throw new Error(
        `Extra pool subtype contract verification returned incomplete output:\n${extraPoolSubtypeVerification.stdout}`
      );
    }

    const reconstructionPromotionVerification = await run(
      'docker',
      ['exec', '-i', containerName, 'psql', '-v', 'ON_ERROR_STOP=1', '-U', 'postgres', '-d', databaseName, '-At'],
      { input: `${buildReconstructionPromotionContractSql()}\n` }
    );

    if (!reconstructionPromotionVerification.stdout.includes('reconstruction_promotion_contract=ok')) {
      throw new Error(
        `Reconstruction promotion verification returned incomplete output:\n${reconstructionPromotionVerification.stdout}`
      );
    }

    const verification = await run(
      'docker',
      ['exec', '-i', containerName, 'psql', '-v', 'ON_ERROR_STOP=1', '-U', 'postgres', '-d', databaseName, '-At'],
      { input: `${buildVerificationSql()}\n` }
    );

    const output = verification.stdout.trim();
    const requiredMarkers = [
      'profiles',
      'account_recovery_requests',
      'public_profile_cache',
      'server_id',
      'region',
      'get_app_visible_pools',
      'get_global_stats',
      'resolve_character_alias',
      'service_profiles_select=true',
      'service_profiles_update=true',
      'service_revocation_select=true',
      'anon_revocation_select=false',
      'anon_pool_id_select=true',
      'anon_pool_owner_select=false',
      'true',
      'limited_avg_target=15.5',
      'weapon_avg_target=8.0',
    ];
    const missingMarkers = requiredMarkers.filter((marker) => !output.includes(marker));

    if (missingMarkers.length > 0) {
      throw new Error(`Baseline smoke verification returned incomplete output:\n${output}`);
    }

    console.log('[verify-supabase-baseline-smoke] OK');
    console.log(`- image: ${postgresImage}`);
    console.log(`- baseline: ${baselinePath}`);
    console.log(output);
  } finally {
    await cleanupContainer();
  }
}

main().catch((error) => {
  console.error('[verify-supabase-baseline-smoke] Failed:', error);
  process.exitCode = 1;
});
