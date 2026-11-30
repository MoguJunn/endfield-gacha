import { createHmac } from 'node:crypto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { hasWriteBlockingImportIssues } from '../../shared/officialImportRecordNormalizer.js';

let mockSupabaseClient;

const officialImportStagingMocks = vi.hoisted(() => ({
  stageOfficialImportTask: vi.fn(),
  confirmOfficialImportTask: vi.fn(),
  getOfficialImportReview: vi.fn(),
  rejectOfficialImportTask: vi.fn(),
}));

vi.mock('@supabase/supabase-js', () => ({
  createClient: vi.fn(() => mockSupabaseClient),
}));

vi.mock('../../backend/lib/officialImportStaging.js', () => officialImportStagingMocks);

beforeEach(() => {
  Object.values(officialImportStagingMocks).forEach((mock) => mock.mockReset());
  officialImportStagingMocks.stageOfficialImportTask.mockImplementation(async (payload) => ({
    task: {
      id: 'task-1',
      status: 'awaiting_confirmation',
      user_id: payload.userId,
      source: payload.source,
      import_mode: payload.importMode,
      summary: payload.importSummary,
    },
    accessKey: 'access-key',
    records: (payload.stagedRecords || []).map((record, ordinal) => ({
      ordinal,
      issues: record.issues || [],
      selectedAction: hasWriteBlockingImportIssues(record.issues) ? 'skip' : 'keep',
    })),
  }));
  officialImportStagingMocks.confirmOfficialImportTask.mockImplementation(async ({ commit, decisions = [] }) => {
    const stagedPayload = officialImportStagingMocks.stageOfficialImportTask.mock.calls.at(-1)?.[0];
    const decisionMap = new Map(decisions.map((decision) => [Number(decision.ordinal), decision.action]));
    const poolById = new Map(
      (stagedPayload.pools || []).map((pool) => [String(pool.pool_id), pool])
    );
    const rows = (stagedPayload.stagedRecords || []).map((record, ordinal) => ({
      ordinal,
      selected_action: decisionMap.get(ordinal)
        || (hasWriteBlockingImportIssues(record.issues) ? 'skip' : 'keep'),
      normalized_record: {
        history: record.historyRecord,
        normalized: record.normalized,
        pool: poolById.get(String(record.historyRecord?.pool_id || record.normalized?.poolId)) || null,
      },
    }));
    const task = {
      id: 'task-1',
      user_id: stagedPayload.userId,
      source: stagedPayload.source,
      import_mode: stagedPayload.importMode,
      summary: stagedPayload.importSummary,
    };
    const result = await commit({
      task,
      rows: rows.filter((row) => row.selected_action === 'keep'),
      allRows: rows,
    });
    return { task: { ...task, status: 'committed' }, result, idempotent: false };
  });
});

it('saves a legacy source ID through the current scoped writer when the old unique key is absent', async () => {
  vi.resetModules();
  const upsert = vi.fn().mockResolvedValue({ error: { code: '42P10' } });
  const rpc = vi.fn().mockResolvedValue({ data: { inserted: 1, existing: 0, conflicts: 0 }, error: null });
  mockSupabaseClient = { from: () => ({ upsert }), rpc };
  const { initSupabaseAdmin, saveHistoryToServer } = await import('../../backend/fullImportService.js');
  initSupabaseAdmin('https://example.supabase.co', 'fixture');
  const row = { record_id: 'legacy', pool_id: 'special_fixture' };
  expect(await saveHistoryToServer([row], 'fixture-owner')).toMatchObject({ success: true, saved: 1 });
  expect(rpc).toHaveBeenCalledWith('save_file_history_rows', { p_user_id: 'fixture-owner', p_rows: [{ ...row, user_id: 'fixture-owner' }], p_upload_id: null, p_batch_no: null });
});

describe('savePoolsToServer reconstruction promotion', () => {
  it('promotes trusted official IDs before the canonical pool lookup regardless of prefix', async () => {
    vi.resetModules();
    const events = [];
    const aliases = [];
    const pools = [
      {
        pool_id: 'joint_manual_extra_reconstruction_yvonne_p1',
        name: '绚丽异彩',
        type: 'extra',
        extra_subtype: 'reconstruction',
        extra_rule_profile: 'reconstruction_character_v1',
        extra_series_key: 'reconstruction-xuesong-youmeng',
        extra_series_phase: 1,
        start_time: '2026-09-24T12:00:00+08:00',
        up_character: '伊冯',
        description: '版本更新维护前结束',
        locked: true,
        user_id: null,
      },
      {
        pool_id: 'joint_manual_extra_reconstruction_arttyrant_p1',
        name: '点绘申领',
        type: 'extra',
        extra_subtype: 'reconstruction',
        extra_rule_profile: 'reconstruction_weapon_v1',
        extra_series_key: 'reconstruction-xuesong-youmeng',
        extra_series_phase: 1,
        start_time: '2026-09-24T12:00:00+08:00',
        up_character: '艺术暴君',
        description: '版本更新维护前结束',
        locked: true,
        user_id: null,
      },
    ];

    mockSupabaseClient = {
      rpc: vi.fn(async (functionName, args) => {
        events.push(`rpc:${args.p_official_pool.pool_id}`);
        expect(functionName).toBe('promote_manual_pool_to_official_id');
        const sourceIndex = pools.findIndex((pool) => pool.pool_id === args.p_manual_pool_id);
        pools.splice(sourceIndex, 1, args.p_official_pool);
        return { data: { promoted: true }, error: null };
      }),
      from(tableName) {
        if (tableName === 'pools') {
          return {
            select(columns, options) {
              return {
                ...createCatalogRangeQuery(() => pools, options, () => events.push('load-pool-catalog')),
                in: async (_column, values) => {
                  events.push('lookup-canonical-pools');
                  return {
                    data: pools
                      .filter((pool) => values.includes(pool.pool_id))
                      .map((pool) => ({ pool_id: pool.pool_id })),
                    error: null,
                    columns,
                  };
                },
              };
            },
            async upsert(rows) {
              events.push(`upsert-pools:${rows.length}`);
              pools.push(...rows);
              return { error: null };
            },
          };
        }

        if (tableName === 'pool_id_aliases') {
          return {
            select() {
              return {
                in: async (_column, values) => ({
                  data: aliases.filter((alias) => values.includes(alias.alias_id)),
                  error: null,
                }),
              };
            },
            async upsert(rows) {
              rows.forEach((row) => {
                const index = aliases.findIndex(
                  (alias) => alias.source === row.source && alias.alias_id === row.alias_id
                );
                if (index >= 0) {
                  aliases[index] = { ...aliases[index], ...row };
                } else {
                  aliases.push({ ...row });
                }
              });
              return { error: null };
            },
          };
        }

        throw new Error(`Unexpected table: ${tableName}`);
      },
    };

    const { initSupabaseAdmin, savePoolsToServer } = await import('../../backend/fullImportService.js');
    initSupabaseAdmin('https://example.supabase.co', 'service-role-key');

    const result = await savePoolsToServer([
      {
        pool_id: 'reconstruction_9_0_1',
        name: '绚丽异彩',
        type: 'extra',
        start_time: '2026-09-24T12:00:00+08:00',
        up_character: '伊冯',
      },
      {
        pool_id: 'reclaim_9_0_2',
        name: '点绘申领',
        type: 'weapon',
        start_time: '2026-09-24T12:00:00+08:00',
        up_character: '艺术暴君',
      },
    ], 'import-user');

    expect(result).toMatchObject({ success: true, migrated: 2, created: 0 });
    expect(events).toEqual(expect.arrayContaining([
      'rpc:reconstruction_9_0_1',
      'rpc:reclaim_9_0_2',
      'lookup-canonical-pools',
    ]));
    expect(events.indexOf('rpc:reconstruction_9_0_1')).toBeLessThan(events.indexOf('lookup-canonical-pools'));
    expect(events.indexOf('rpc:reclaim_9_0_2')).toBeLessThan(events.indexOf('lookup-canonical-pools'));
    expect(pools).toEqual(expect.arrayContaining([
      expect.objectContaining({
        pool_id: 'reconstruction_9_0_1',
        type: 'extra',
        extra_rule_profile: 'reconstruction_character_v1',
      }),
      expect.objectContaining({
        pool_id: 'reclaim_9_0_2',
        type: 'extra',
        extra_subtype: 'reconstruction_claim',
        extra_rule_profile: 'reconstruction_weapon_v1',
      }),
    ]));
  });
});

function toBase64UrlJson(value) {
  return Buffer.from(JSON.stringify(value)).toString('base64url');
}

function createCompatAccessToken(payload, secret = 'test-jwt-secret') {
  const header = toBase64UrlJson({ alg: 'HS256', typ: 'JWT' });
  const body = toBase64UrlJson(payload);
  const unsigned = `${header}.${body}`;
  const signature = createHmac('sha256', secret).update(unsigned).digest('base64url');
  return `${unsigned}.${signature}`;
}

function createHistoryRangeQuery(rangeHandler) {
  const query = {
    eq: vi.fn(() => query),
    order: vi.fn(() => query),
    abortSignal: vi.fn(() => query),
    range: async (...args) => {
      const result = await rangeHandler(...args);
      return { count: Array.isArray(result.data) ? result.data.length : null, ...result };
    },
  };
  return query;
}

function createCatalogRangeQuery(getRows, { count } = {}, onRead = () => {}) {
  let orderColumn;
  let ascending = true;
  const query = {
    order: vi.fn((column, options = {}) => {
      orderColumn = column;
      ascending = options.ascending !== false;
      return query;
    }),
    range: vi.fn(async (from, to) => {
      onRead();
      const rows = getRows().map((row) => ({ ...row }));
      rows.sort((left, right) => {
        const leftValue = String(left[orderColumn]);
        const rightValue = String(right[orderColumn]);
        const comparison = leftValue < rightValue ? -1 : leftValue > rightValue ? 1 : 0;
        return ascending ? comparison : -comparison;
      });
      return {
        data: rows.slice(from, to + 1),
        count: count === 'exact' ? rows.length : null,
        error: null,
      };
    }),
  };
  return query;
}

function createCompatSessionQuery(sessionRow = null, error = null) {
  const filters = [];
  const query = {
    select: vi.fn(() => query),
    eq: vi.fn((column, value) => {
      filters.push({ column, value });
      return query;
    }),
    is: vi.fn(() => query),
    gt: vi.fn(() => query),
    maybeSingle: vi.fn(async () => ({ data: sessionRow, error })),
    filters,
  };
  return query;
}

function createCredentialAwareRpc(handler = async () => ({ data: null, error: null })) {
  return vi.fn(async (functionName, args = {}) => {
    if (functionName === 'is_account_credential_allowed') {
      return { data: true, error: null };
    }
    return handler(functionName, args);
  });
}

describe('verifySupabaseAccessToken', () => {
  beforeEach(() => {
    vi.resetModules();
    process.env.SUPABASE_JWT_SECRET = 'test-jwt-secret';
  });

  it('keeps accepting native Supabase access tokens', async () => {
    const nowSeconds = Math.floor(Date.now() / 1000);
    const token = createCompatAccessToken({
      sub: 'native-user',
      session_id: '10000000-0000-4000-8000-000000000001',
      iat: nowSeconds,
      exp: nowSeconds + 3600,
    });
    mockSupabaseClient = {
      auth: {
        getUser: vi.fn(async () => ({
          data: {
            user: { id: 'native-user' },
          },
          error: null,
        })),
        admin: {
          getUserById: vi.fn(),
        },
      },
      rpc: vi.fn(async () => ({ data: true, error: null })),
    };

    const { initSupabaseAdmin, verifySupabaseAccessToken } = await import('../../backend/fullImportService.js');
    initSupabaseAdmin('https://example.supabase.co', 'service-role-key');

    await expect(verifySupabaseAccessToken(token)).resolves.toEqual({ id: 'native-user' });
    expect(mockSupabaseClient.auth.getUser).toHaveBeenCalledWith(token);
    expect(mockSupabaseClient.auth.admin.getUserById).not.toHaveBeenCalled();
    expect(mockSupabaseClient.rpc).toHaveBeenCalledWith(
      'is_bearer_auth_session_allowed',
      expect.objectContaining({
        p_user_id: 'native-user',
        p_auth_session_id: '10000000-0000-4000-8000-000000000001',
      })
    );
    expect(mockSupabaseClient.rpc).toHaveBeenCalledWith('is_account_credential_allowed', {
      p_user_id: 'native-user',
    });
  });

  it('accepts signed site-session compatible tokens for OAuth users', async () => {
    const nowSeconds = Math.floor(Date.now() / 1000);
    const token = createCompatAccessToken({
      iss: 'https://db.15963574.xyz/auth/v1',
      sub: 'oauth-user',
      aud: 'authenticated',
      role: 'authenticated',
      email: '',
      app_metadata: {
        provider: 'site_session',
      },
      user_metadata: {
        site_session: true,
      },
      session_binding: '10000000-0000-4000-8000-0000000000ab',
      exp: nowSeconds + 3600,
      iat: nowSeconds,
    });
    const sessionQuery = createCompatSessionQuery({ id: 'site-session-1' });
    mockSupabaseClient = {
      auth: {
        getUser: vi.fn(async () => ({
          data: { user: null },
          error: { message: 'Auth session missing' },
        })),
        admin: {
          getUserById: vi.fn(async () => ({
            data: {
              user: { id: 'oauth-user', email: 'github.hash@oauth.local.invalid' },
            },
            error: null,
          })),
        },
      },
      from: vi.fn((table) => {
        if (table === 'app_sessions') {
          return sessionQuery;
        }
        throw new Error(`Unexpected table access: ${table}`);
      }),
      rpc: vi.fn(async () => ({ data: true, error: null })),
    };

    const { initSupabaseAdmin, verifySupabaseAccessToken } = await import('../../backend/fullImportService.js');
    initSupabaseAdmin('https://example.supabase.co', 'service-role-key');

    await expect(verifySupabaseAccessToken(token)).resolves.toEqual({
      id: 'oauth-user',
      email: 'github.hash@oauth.local.invalid',
    });
    expect(mockSupabaseClient.auth.getUser).not.toHaveBeenCalled();
    expect(mockSupabaseClient.auth.admin.getUserById).toHaveBeenCalledWith('oauth-user');
    expect(sessionQuery.filters).toEqual([
      { column: 'user_id', value: 'oauth-user' },
      { column: 'compat_session_binding', value: '10000000-0000-4000-8000-0000000000ab' },
    ]);
    expect(mockSupabaseClient.rpc).toHaveBeenCalledWith('is_account_credential_allowed', {
      p_user_id: 'oauth-user',
    });
  });

  it('rejects a native token after its temporary password expires', async () => {
    const nowSeconds = Math.floor(Date.now() / 1000);
    const token = createCompatAccessToken({
      sub: 'temporary-user',
      session_id: '10000000-0000-4000-8000-000000000001',
      iat: nowSeconds,
      exp: nowSeconds + 3600,
    });
    mockSupabaseClient = {
      auth: {
        getUser: vi.fn(async () => ({
          data: { user: { id: 'temporary-user' } },
          error: null,
        })),
        admin: { getUserById: vi.fn() },
      },
      rpc: vi.fn(async (name) => ({
        data: name === 'is_bearer_auth_session_allowed',
        error: null,
      })),
    };

    const { initSupabaseAdmin, verifySupabaseAccessToken } = await import('../../backend/fullImportService.js');
    initSupabaseAdmin('https://example.supabase.co', 'service-role-key');

    await expect(verifySupabaseAccessToken(token)).rejects.toMatchObject({
      publicCode: 'temporary_password_expired',
    });
  });

  it('rejects a compatible token after its temporary password expires', async () => {
    const nowSeconds = Math.floor(Date.now() / 1000);
    const token = createCompatAccessToken({
      sub: 'temporary-oauth-user',
      aud: 'authenticated',
      role: 'authenticated',
      app_metadata: { provider: 'site_session' },
      user_metadata: { site_session: true },
      session_id: 'site-session-1',
      iat: nowSeconds,
      exp: nowSeconds + 3600,
    });
    mockSupabaseClient = {
      auth: {
        getUser: vi.fn(),
        admin: { getUserById: vi.fn() },
      },
      from: vi.fn(() => createCompatSessionQuery({ id: 'site-session-1' })),
      rpc: vi.fn(async () => ({ data: false, error: null })),
    };

    const { initSupabaseAdmin, verifySupabaseAccessToken } = await import('../../backend/fullImportService.js');
    initSupabaseAdmin('https://example.supabase.co', 'service-role-key');

    await expect(verifySupabaseAccessToken(token)).rejects.toMatchObject({
      publicCode: 'temporary_password_expired',
    });
    expect(mockSupabaseClient.auth.admin.getUserById).not.toHaveBeenCalled();
  });

  it('rejects site-session compatible tokens when the bound session is revoked', async () => {
    const nowSeconds = Math.floor(Date.now() / 1000);
    const token = createCompatAccessToken({
      sub: 'oauth-user',
      aud: 'authenticated',
      role: 'authenticated',
      app_metadata: { provider: 'site_session' },
      user_metadata: { site_session: true },
      session_id: 'revoked-session',
      exp: nowSeconds + 3600,
    });
    mockSupabaseClient = {
      auth: {
        getUser: vi.fn(async () => ({
          data: { user: { id: 'oauth-user' } },
          error: null,
        })),
        admin: {
          getUserById: vi.fn(),
        },
      },
      from: vi.fn((table) => {
        if (table === 'app_sessions') {
          return createCompatSessionQuery(null);
        }
        throw new Error(`Unexpected table access: ${table}`);
      }),
    };

    const { initSupabaseAdmin, verifySupabaseAccessToken } = await import('../../backend/fullImportService.js');
    initSupabaseAdmin('https://example.supabase.co', 'service-role-key');

    await expect(verifySupabaseAccessToken(token)).rejects.toMatchObject({
      publicCode: 'compat_jwt_session_inactive',
    });
    expect(mockSupabaseClient.auth.getUser).not.toHaveBeenCalled();
    expect(mockSupabaseClient.auth.admin.getUserById).not.toHaveBeenCalled();
  });

  it('reports a missing backend JWT secret for site-session compatible tokens', async () => {
    delete process.env.SUPABASE_JWT_SECRET;
    const nowSeconds = Math.floor(Date.now() / 1000);
    const token = createCompatAccessToken({
      sub: 'oauth-user',
      aud: 'authenticated',
      role: 'authenticated',
      app_metadata: {
        provider: 'site_session',
      },
      user_metadata: {
        site_session: true,
      },
      exp: nowSeconds + 3600,
    });
    mockSupabaseClient = {
      auth: {
        getUser: vi.fn(async () => ({
          data: { user: null },
          error: { message: 'Auth session missing' },
        })),
        admin: {
          getUserById: vi.fn(),
        },
      },
    };

    const { initSupabaseAdmin, verifySupabaseAccessToken } = await import('../../backend/fullImportService.js');
    initSupabaseAdmin('https://example.supabase.co', 'service-role-key');

    await expect(verifySupabaseAccessToken(token)).rejects.toMatchObject({
      publicCode: 'compat_jwt_secret_missing',
    });
  });

  it('reports backend JWT signature mismatches without exposing token data', async () => {
    process.env.SUPABASE_JWT_SECRET = 'different-secret';
    const nowSeconds = Math.floor(Date.now() / 1000);
    const token = createCompatAccessToken({
      sub: 'oauth-user',
      aud: 'authenticated',
      role: 'authenticated',
      app_metadata: {
        provider: 'site_session',
      },
      user_metadata: {
        site_session: true,
      },
      exp: nowSeconds + 3600,
    }, 'test-jwt-secret');
    mockSupabaseClient = {
      auth: {
        getUser: vi.fn(async () => ({
          data: { user: null },
          error: { message: 'Auth session missing' },
        })),
        admin: {
          getUserById: vi.fn(),
        },
      },
    };

    const { initSupabaseAdmin, verifySupabaseAccessToken } = await import('../../backend/fullImportService.js');
    initSupabaseAdmin('https://example.supabase.co', 'service-role-key');

    await expect(verifySupabaseAccessToken(token)).rejects.toMatchObject({
      publicCode: 'compat_jwt_signature_mismatch',
      publicDetails: {
        tokenKind: 'site_session',
      },
    });
  });

  it('reports expired site-session compatible tokens with safe timing details', async () => {
    const nowSeconds = Math.floor(Date.now() / 1000);
    const token = createCompatAccessToken({
      sub: 'oauth-user',
      aud: 'authenticated',
      role: 'authenticated',
      app_metadata: {
        provider: 'site_session',
      },
      user_metadata: {
        site_session: true,
      },
      exp: nowSeconds - 30,
    });
    mockSupabaseClient = {
      auth: {
        getUser: vi.fn(async () => ({
          data: { user: null },
          error: { message: 'Auth session missing' },
        })),
        admin: {
          getUserById: vi.fn(),
        },
      },
    };

    const { initSupabaseAdmin, verifySupabaseAccessToken } = await import('../../backend/fullImportService.js');
    initSupabaseAdmin('https://example.supabase.co', 'service-role-key');

    await expect(verifySupabaseAccessToken(token)).rejects.toMatchObject({
      publicCode: 'compat_jwt_expired',
      publicDetails: {
        exp: nowSeconds - 30,
      },
    });
  });
});

describe('savePoolsToServer', () => {
  beforeEach(() => {
    vi.resetModules();

    const insertedPoolIds = new Set();
    const operations = [];

    mockSupabaseClient = {
      __operations: operations,
      from(tableName) {
        if (tableName === 'pool_id_aliases') {
          return {
            select() {
              return {
                in: async () => ({ data: [], error: null }),
              };
            },
            async upsert(rows) {
              operations.push('pool_id_aliases.upsert');

              const missingPool = (rows || []).find((row) => !insertedPoolIds.has(String(row.pool_id)));
              if (missingPool) {
                return {
                  error: {
                    code: '23503',
                    message: `Key (pool_id)=(${missingPool.pool_id}) is not present in table "pools".`,
                  },
                };
              }

              return { error: null };
            },
          };
        }

        if (tableName === 'pools') {
          return {
            select(_columns, options) {
              return {
                ...createCatalogRangeQuery(() => Array.from(insertedPoolIds, (pool_id) => ({ pool_id })), options),
                in: async (_column, values) => ({
                  data: (values || [])
                    .filter((poolId) => insertedPoolIds.has(String(poolId)))
                    .map((poolId) => ({ pool_id: String(poolId) })),
                  error: null,
                }),
              };
            },
            async upsert(rows) {
              operations.push('pools.upsert');
              (rows || []).forEach((row) => insertedPoolIds.add(String(row.pool_id)));
              return { error: null };
            },
          };
        }

        throw new Error(`Unexpected table access: ${tableName}`);
      },
    };
  });

  it('creates fallback pools for unknown official ids and writes official self aliases', async () => {
    const { initSupabaseAdmin, savePoolsToServer } = await import('../../backend/fullImportService.js');

    initSupabaseAdmin('https://example.supabase.co', 'service-role-key');

    const result = await savePoolsToServer(
      [{
        pool_id: 'reconstruction_new_1',
        name: '测试限定池',
        type: 'limited',
        start_time: null,
        end_time: null,
        up_character: '测试角色',
      }],
      '00000000-0000-0000-0000-000000000001'
    );

    expect(result).toMatchObject({
      success: true,
      created: 1,
    });
    expect(mockSupabaseClient.__operations).toEqual([
      'pools.upsert',
      'pool_id_aliases.upsert',
    ]);
  });
});

describe('executeFullImport import mode metadata', () => {
  beforeEach(() => {
    vi.resetModules();
  });

  it('normalizes import mode values', async () => {
    const { normalizeFullImportMode } = await import('../../backend/fullImportService.js');

    expect(normalizeFullImportMode('full')).toBe('full');
    expect(normalizeFullImportMode('incremental')).toBe('incremental');
    expect(normalizeFullImportMode('unsafe')).toBe('incremental');
    expect(normalizeFullImportMode(undefined)).toBe('incremental');
  });

  it('classifies only the exact known Joint pool and preserves canonical metadata', async () => {
    const { resolveOfficialExtraPoolMetadata } = await import('../../backend/fullImportService.js');

    expect(resolveOfficialExtraPoolMetadata('joint_1_2_2', 'extra')).toEqual({
      extra_subtype: 'special',
      extra_rule_profile: 'brilliance_festival_v1',
      extra_series_key: null,
      extra_series_phase: null,
    });
    expect(resolveOfficialExtraPoolMetadata('joint_9_9_9', 'extra')).toEqual({
      extra_subtype: null,
      extra_rule_profile: null,
      extra_series_key: null,
      extra_series_phase: null,
    });
    expect(resolveOfficialExtraPoolMetadata('joint_9_9_9', 'extra', {
      type: 'extra',
      extra_subtype: 'reconstruction',
      extra_rule_profile: 'reconstruction_character_v1',
      extra_series_key: 'canonical-series',
      extra_series_phase: 3,
    })).toEqual({
      extra_subtype: 'reconstruction',
      extra_rule_profile: 'reconstruction_character_v1',
      extra_series_key: 'canonical-series',
      extra_series_phase: 3,
    });
  });

  it('rejects expired credentials before starting the queued grant chain', async () => {
    const grantAppToken = vi.fn();
    mockSupabaseClient = {
      auth: {
        admin: {
          getUserById: vi.fn(async () => ({
            data: { user: { id: 'temporary-user' } },
            error: null,
          })),
        },
      },
      rpc: vi.fn(async (functionName) => ({
        data: functionName === 'is_account_credential_allowed' ? false : null,
        error: null,
      })),
    };

    const { executeFullImport, initSupabaseAdmin } = await import('../../backend/fullImportService.js');
    initSupabaseAdmin('https://example.supabase.co', 'service-role-key');

    await expect(executeFullImport({
      token: 'AbCdEfGhIjKlMnOpQrStUvWx',
      accountIndex: 0,
      userId: 'temporary-user',
      updateProgress: vi.fn(),
      authChainFunctions: { grantAppToken },
    })).rejects.toMatchObject({
      publicCode: 'temporary_password_expired',
    });
    expect(grantAppToken).not.toHaveBeenCalled();
  });

  it.each(['cn', 'intl'].flatMap(source => [null, '', '   '].map(gameUid => [source, gameUid])))('rejects a missing %s game UID before reading account history: %j', async (source, gameUid) => {
    mockSupabaseClient = {
      auth: { admin: { getUserById: vi.fn(async () => ({ data: { user: { id: 'user-1' } }, error: null })) } },
      rpc: vi.fn(async () => ({ data: true, error: null })),
      from: vi.fn(),
    };
    const authChainFunctions = {
      grantAppToken: vi.fn(async () => ({ success: true, data: { token: 'app-token' } })),
      fetchBindingList: vi.fn(async () => ({ success: true, data: { accounts: [
        { uid: 'official-login', gameUid: '10001', isOfficial: true },
        { uid: 'bili-login-not-game-uid', gameUid, channelMasterId: '2', isOfficial: false },
      ] } })),
      fetchU8TokenByUid: vi.fn(),
      fetchAllRecordsConcurrent: vi.fn(),
    };
    const { executeFullImport, initSupabaseAdmin } = await import('../../backend/fullImportService.js');
    initSupabaseAdmin('https://example.supabase.co', 'service-role-key');

    await expect(executeFullImport({ token: 'AbCdEfGhIjKlMnOpQrStUvWx', source, accountIndex: 1, userId: 'user-1',
      updateProgress: vi.fn(), authChainFunctions }))
      .rejects.toMatchObject({ code: 'IMPORT_ACCOUNT_ROLE_MISSING', message: expect.stringContaining('游戏 UID') });

    expect(mockSupabaseClient.from).not.toHaveBeenCalled();
    expect(authChainFunctions.fetchU8TokenByUid).not.toHaveBeenCalled();
    expect(authChainFunctions.fetchAllRecordsConcurrent).not.toHaveBeenCalled();
    expect(officialImportStagingMocks.stageOfficialImportTask).not.toHaveBeenCalled();
  });

  it('continues the auth chain for a valid Bilibili game role', async () => {
    const historyQuery = { eq: () => historyQuery, range: async () => ({ data: [], error: null }) };
    mockSupabaseClient = {
      auth: { admin: { getUserById: vi.fn(async () => ({ data: { user: { id: 'user-1' } }, error: null })) } },
      rpc: vi.fn(async () => ({ data: true, error: null })),
      from: () => ({ select: () => historyQuery }),
    };
    const stoppedAfterU8Request = new Error('test stopped at U8 request');
    const fetchU8TokenByUid = vi.fn(async () => { throw stoppedAfterU8Request; });
    const { executeFullImport, initSupabaseAdmin } = await import('../../backend/fullImportService.js');
    initSupabaseAdmin('https://example.supabase.co', 'service-role-key');
    await expect(executeFullImport({ token: 'AbCdEfGhIjKlMnOpQrStUvWx', accountIndex: 0, userId: 'user-1',
      updateProgress: vi.fn(), authChainFunctions: {
        grantAppToken: async () => ({ success: true, data: { token: 'app-token' } }),
        fetchBindingList: async () => ({ success: true, data: { accounts: [
          { uid: 'bili-login-not-game-uid', gameUid: '10002', serverId: '1', channelMasterId: '2', isOfficial: false },
        ] } }),
        fetchU8TokenByUid,
      } })).rejects.toBe(stoppedAfterU8Request);
    expect(fetchU8TokenByUid).toHaveBeenCalledWith('bili-login-not-game-uid', 'app-token');
  });

  it.each([
    [{ serverId: '1' }, [{ server_id: 'bilibili' }], 'bilibili'],
    [{ serverId: '1', channelMasterId: '2' }, [{ server_id: '1' }], 'bilibili'],
    [{ serverId: '1', server_scope: 'bilibili' }, [], 'bilibili'],
    [{ serverId: '1', channelMasterId: '1' }, [{ server_id: 'bilibili' }], '1'],
    [{ serverId: '1' }, [], '1'],
  ])('resolves CN channel from binding or persisted scope instead of the API gateway: %j', async (account, rows, expected) => {
    const query = { eq: () => query, range: async () => ({ data: rows, error: null }) };
    const client = { from: () => ({ select: () => query }) };
    const { resolveImportAccountServerContext } = await import('../../backend/fullImportService.js');
    await expect(resolveImportAccountServerContext(client, 'user-1', { ...account, gameUid: '10002' }, 'cn'))
      .resolves.toEqual({ serverId: expected, region: 'cn', requestServerId: '1' });
  });

  it('keeps anomaly metadata paired with its record when timestamps reorder the batch', async () => {
    const { buildStagedRecordsWithMetadata } = await import('../../backend/fullImportService.js');
    const result = buildStagedRecordsWithMetadata(
      [
        { record_id: 'late', timestamp: '2026-07-16T12:00:00.000Z' },
        { record_id: 'early', timestamp: '2026-07-15T12:00:00.000Z' },
      ],
      [
        { normalized: { itemName: '较晚记录' }, issues: [{ code: 'LATE' }] },
        { normalized: { itemName: '较早记录' }, issues: [{ code: 'EARLY' }] },
      ]
    );

    expect(result.records.map((record) => record.record_id)).toEqual(['early', 'late']);
    expect(result.stagedRecords.map((record) => ({
      recordId: record.historyRecord.record_id,
      itemName: record.normalized.itemName,
      issueCode: record.issues[0].code,
    }))).toEqual([
      { recordId: 'early', itemName: '较早记录', issueCode: 'EARLY' },
      { recordId: 'late', itemName: '较晚记录', issueCode: 'LATE' },
    ]);
  });

  it('writes a locatable unknown item with a four-star placeholder and creates a later-review marker', async () => {
    const {
      buildPostImportAnomalyItems,
      buildPostImportAnomalyRows,
      resolveOfficialImportStorageQuality,
      savePostImportAnomalies,
    } = await import('../../backend/fullImportService.js');
    const issues = [
      { code: 'MISSING_ITEM_ID_AND_NAME', severity: 'blocking' },
      { code: 'MISSING_QUALITY', severity: 'blocking' },
    ];
    const normalized = { quality: null, issues };
    const historyRecord = {
      record_id: 'record-unknown',
      game_uid: '10001',
      server_id: '1',
      pool_id: 'special_test',
      seq_id: '42',
      rarity: 4,
      timestamp: '2026-07-16T12:00:00.000Z',
    };
    const stagedRecords = [{ historyRecord, issues }];

    expect(resolveOfficialImportStorageQuality(normalized)).toBe(4);
    const anomalyRows = buildPostImportAnomalyRows(stagedRecords, 'user-1');
    expect(anomalyRows).toEqual([
      expect.objectContaining({
        user_id: 'user-1',
        record_id: 'record-unknown',
        game_uid: '10001',
        server_scope: '1',
        pool_id: 'special_test',
        seq_id: '42',
        issue_code: 'OFFICIAL_IMPORT_UNKNOWN_ITEM',
        status: 'pending',
        details: expect.objectContaining({
          itemName: '未知角色或武器',
          rarity: 4,
          issueCodes: ['MISSING_ITEM_ID_AND_NAME', 'MISSING_QUALITY'],
        }),
      }),
    ]);
    expect(buildPostImportAnomalyItems(anomalyRows)).toEqual([
      expect.objectContaining({
        recordId: 'record-unknown',
        gameUid: '10001',
        serverScope: '1',
        poolId: 'special_test',
        seqId: '42',
        itemName: '未知角色或武器',
        rarity: 4,
        timestamp: '2026-07-16T12:00:00.000Z',
      }),
    ]);

    const upsert = vi.fn(async () => ({ error: null }));
    const supabase = {
      from: vi.fn(() => ({ upsert })),
    };
    await expect(savePostImportAnomalies(supabase, stagedRecords, 'user-1')).resolves.toEqual({
      anomalyRecords: 1,
      skippedAnomalyRecords: 0,
      anomalyPoolIds: ['special_test'],
      anomalyItems: [expect.objectContaining({
        recordId: 'record-unknown',
        poolId: 'special_test',
        seqId: '42',
      })],
    });
    expect(supabase.from).toHaveBeenCalledWith('history_anomalies');
    expect(upsert).toHaveBeenCalledWith(
      [expect.objectContaining({ record_id: 'record-unknown', status: 'pending' })],
      {
        onConflict: 'user_id,game_uid,server_scope,pool_id,seq_id,issue_code',
        ignoreDuplicates: true,
      }
    );
  });

  it('isolates an anomaly with no matching history parent without dropping valid markers', async () => {
    const { savePostImportAnomalies } = await import('../../backend/fullImportService.js');
    const issues = [{ code: 'MISSING_ITEM_NAME', severity: 'review' }];
    const stagedRecords = [
      {
        historyRecord: {
          record_id: 'record-valid',
          game_uid: '10001',
          server_id: '1',
          pool_id: 'special_test',
          seq_id: '42',
          rarity: 4,
          timestamp: '2026-07-16T12:00:00.000Z',
        },
        issues,
      },
      {
        historyRecord: {
          record_id: 'record-missing-parent',
          game_uid: '10001',
          server_id: '1',
          pool_id: 'special_test',
          seq_id: '43',
          rarity: 4,
          timestamp: '2026-07-16T12:01:00.000Z',
        },
        issues,
      },
    ];
    const parentError = {
      code: '23503',
      message: 'violates foreign key constraint "history_anomalies_user_id_game_uid_server_scope_pool_id_se_fkey"',
    };
    const upsert = vi.fn(async (rows) => {
      if (rows.length > 1 || rows[0]?.record_id === 'record-missing-parent') {
        return { error: parentError };
      }
      return { error: null };
    });
    const supabase = {
      from: vi.fn(() => ({ upsert })),
    };
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

    await expect(savePostImportAnomalies(supabase, stagedRecords, 'user-1')).resolves.toEqual({
      anomalyRecords: 1,
      skippedAnomalyRecords: 1,
      anomalyPoolIds: ['special_test'],
      anomalyItems: [expect.objectContaining({
        recordId: 'record-valid',
        poolId: 'special_test',
        seqId: '42',
      })],
    });
    expect(upsert).toHaveBeenCalledTimes(3);
    expect(warn).toHaveBeenCalledWith(
      '[FullImportService] 跳过无法匹配正式历史的异常提醒:',
      1
    );
    warn.mockRestore();
  });

  it('recognizes only an exact unknown four-star artifact at the official non-pull locator', async () => {
    const { isLegacyOfficialNonPullArtifact } = await import('../../backend/fullImportService.js');
    const marker = {
      poolId: 'special_test',
      seqId: '42',
      timestamp: '2026-07-16T12:00:00.000Z',
      serverId: '1',
    };
    const artifact = {
      pool_id: 'special_test',
      seq_id: '42',
      timestamp: '2026-07-16T12:00:00.000Z',
      server_id: '1',
      rarity: 4,
      character_id: null,
      character_name: '未知',
      item_name: '未知',
    };

    expect(isLegacyOfficialNonPullArtifact(artifact, marker)).toBe(true);
    expect(isLegacyOfficialNonPullArtifact({ ...artifact, character_name: '测试角色' }, marker)).toBe(false);
    expect(isLegacyOfficialNonPullArtifact({ ...artifact, rarity: 5 }, marker)).toBe(false);
    expect(isLegacyOfficialNonPullArtifact({
      ...artifact,
      timestamp: '2026-07-16T12:00:01.000Z',
    }, marker)).toBe(false);
  });

  it('detects a server-scoped pending four-star placeholder before incremental early stop', async () => {
    const { hasPendingOfficialNonPullRepairCandidates } = await import('../../backend/fullImportService.js');
    const range = vi.fn(async () => ({
      data: [{
        id: 'anomaly-42',
        details: { rarity: 4, itemName: '未知角色或武器' },
      }],
      error: null,
    }));
    const query = createHistoryRangeQuery(range);
    const supabase = {
      from: vi.fn(() => ({
        select: vi.fn(() => query),
      })),
    };

    await expect(hasPendingOfficialNonPullRepairCandidates({
      supabase,
      userId: 'user-1',
      gameUid: 'game-1',
      serverScope: '3',
    })).resolves.toBe(true);
    expect(query.eq).toHaveBeenCalledWith('server_scope', '3');
    expect(range).toHaveBeenCalledWith(0, 999);
  });

  it('repairs a pending legacy placeholder only when the official response identifies the exact Intel Book event', async () => {
    const { repairLegacyOfficialNonPullArtifacts } = await import('../../backend/fullImportService.js');
    const artifact = {
      record_id: 'record-42',
      game_uid: 'game-1',
      server_scope: '1',
      server_id: '1',
      pool_id: 'special_test',
      seq_id: '42',
      timestamp: '2026-07-16T12:00:00.000Z',
      rarity: 4,
      character_id: null,
      character_name: '未知',
      item_name: '未知',
    };
    const rpc = vi.fn(async () => ({ data: { repaired: 1 }, error: null }));
    let historyQuery = null;
    const createQuery = (rows) => {
      const query = {
        eq: vi.fn(() => query),
        in: vi.fn(async () => ({ data: rows, error: null })),
        range: vi.fn(async () => ({ data: rows, error: null })),
      };
      return query;
    };
    const supabase = {
      rpc,
      from: vi.fn((tableName) => ({
        select: vi.fn(() => {
          if (tableName === 'pool_id_aliases') return createQuery([]);
          if (tableName === 'history') {
            historyQuery = createQuery([artifact]);
            return historyQuery;
          }
          if (tableName === 'history_anomalies') {
            return createQuery([{ id: 'anomaly-42', status: 'pending' }]);
          }
          throw new Error(`Unexpected table: ${tableName}`);
        }),
      })),
    };

    await expect(repairLegacyOfficialNonPullArtifacts({
      supabase,
      userId: 'user-1',
      account: { gameUid: 'game-1' },
      accountServerContext: { serverId: '1', region: 'cn' },
      rawResults: [{
        type: 'char',
        poolType: 'E_CharacterGachaPoolType_Special',
        records: [{
          kind: 'gift_intel_book',
          poolId: 'special_test',
          seqId: '42',
          gachaTs: String(new Date('2026-07-16T12:00:00.000Z').getTime()),
        }],
      }],
    })).resolves.toEqual({
      repairedRecords: 1,
      failures: 0,
      warnings: [],
    });
    expect(rpc).toHaveBeenCalledWith('repair_official_non_pull_artifact', {
      p_user_id: 'user-1',
      p_record_id: 'record-42',
      p_game_uid: 'game-1',
      p_server_scope: '1',
      p_pool_id: 'special_test',
      p_seq_id: '42',
      p_marker_timestamp: '2026-07-16T12:00:00.000Z',
    });
    expect(historyQuery.eq).toHaveBeenCalledWith('server_scope', '1');
    expect(historyQuery.range).toHaveBeenCalledWith(0, 0);
  });

  it('does not fabricate records that lack a safe account or pool locator', async () => {
    const {
      buildPostImportAnomalyRows,
      resolveOfficialImportStorageQuality,
    } = await import('../../backend/fullImportService.js');
    const issues = [
      { code: 'MISSING_ITEM_ID_AND_NAME', severity: 'blocking' },
      { code: 'MISSING_QUALITY', severity: 'blocking' },
      { code: 'MISSING_POOL_ID', severity: 'blocking' },
    ];

    expect(resolveOfficialImportStorageQuality({ quality: null, issues })).toBeNull();
    expect(buildPostImportAnomalyRows([{ historyRecord: {}, issues }], 'user-1')).toEqual([]);
  });

  it('writes the selected mode immediately without changing full-fetch dedupe semantics', async () => {
    const operations = [];
    const insertedPoolIds = new Set();
    let savedHistoryRows = [];
    const rpc = createCredentialAwareRpc(async (functionName, args = {}) => {
      if (functionName === 'commit_official_import_records') {
        savedHistoryRows = args.p_history || [];
        operations.push({
          tableName: 'official_import_records',
          action: 'rpc',
          poolCount: (args.p_pools || []).length,
          historyCount: savedHistoryRows.length,
        });
        return {
          data: {
            savedRecords: savedHistoryRows.length,
            skippedRecords: 0,
            createdPools: (args.p_pools || []).length,
            atomicCommit: true,
          },
          error: null,
        };
      }
      return {
        data: {
          refreshedPools: 1,
          refreshedTrendRows: 3,
          updatedAt: '2026-06-05T12:00:00.000Z',
        },
        error: null,
        functionName,
      };
    });

    mockSupabaseClient = {
      auth: {
        admin: {
          getUserById: vi.fn(async () => ({
            data: { user: { id: '00000000-0000-0000-0000-000000000001' } },
            error: null,
          })),
        },
      },
      rpc,
      __operations: operations,
      from(tableName) {
        if (tableName === 'pool_id_aliases' || tableName === 'character_id_aliases') {
          return {
            select() {
              return {
                in: async () => ({ data: [], error: null }),
              };
            },
            async upsert(rows) {
              operations.push({ tableName, action: 'upsert', count: rows.length });
              return { error: null };
            },
          };
        }

        if (tableName === 'pools') {
          return {
            select(_columns, options) {
              return {
                ...createCatalogRangeQuery(() => Array.from(insertedPoolIds, (pool_id) => ({ pool_id })), options),
                in: async (_column, values) => ({
                  data: (values || [])
                    .filter((poolId) => insertedPoolIds.has(String(poolId)))
                    .map((poolId) => ({ pool_id: String(poolId) })),
                  error: null,
                }),
              };
            },
            async upsert(rows) {
              operations.push({ tableName, action: 'upsert', count: rows.length });
              (rows || []).forEach((row) => insertedPoolIds.add(String(row.pool_id)));
              return { error: null };
            },
          };
        }

        if (tableName === 'history') {
          return {
            select() {
              return createHistoryRangeQuery(async () => ({ data: [], error: null }));
            },
            async upsert(rows) {
              savedHistoryRows = rows;
              operations.push({ tableName, action: 'upsert', count: rows.length });
              return { error: null };
            },
          };
        }

        if (tableName === 'characters') {
          return {
            select(_columns, options) {
              return createCatalogRangeQuery(() => [], options);
            },
            async upsert(rows) {
              operations.push({ tableName, action: 'upsert', count: rows.length });
              return { error: null };
            },
          };
        }

        if (tableName === 'profiles') {
          return {
            select() {
              return {
                eq() {
                  return {
                    maybeSingle: async () => ({
                      data: { id: '00000000-0000-0000-0000-000000000001' },
                      error: null,
                    }),
                  };
                },
              };
            },
          };
        }

        throw new Error(`Unexpected table access: ${tableName}`);
      },
    };

    const { executeFullImport, initSupabaseAdmin } = await import('../../backend/fullImportService.js');

    initSupabaseAdmin('https://example.supabase.co', 'service-role-key');

    const updateProgress = vi.fn();
    const authChainFunctions = {
      grantAppToken: vi.fn(async () => ({
        success: true,
        data: { token: 'app-token' },
      })),
      fetchBindingList: vi.fn(async () => ({
        success: true,
        data: {
          accounts: [{
            uid: 'hg-uid',
            gameUid: '10000001',
            nickName: '测试账号',
            serverId: '1',
          }],
        },
      })),
      fetchU8TokenByUid: vi.fn(async () => ({
        success: true,
        data: { token: 'u8-token' },
      })),
      fetchAllRecordsConcurrent: vi.fn(async () => ({
        success: true,
        data: {
          totalRecords: 2,
          partial: [],
          failed: [],
          results: [{
            type: 'char',
            poolType: 'E_CharacterGachaPoolType_Special',
            currentUpCharacter: '测试角色',
            records: [{
              poolId: 'special_1_2_1',
              poolName: '测试限定池',
              seqId: '1',
              charId: 'char_test',
              charName: '测试角色',
              rarity: 6,
              gachaTs: '1767225600000',
              isFree: false,
              isInfoBook: true,
              isNew: true,
            }, {
              kind: 'gift_intel_book',
              nameText: '寻访情报书',
              poolId: 'special_1_2_1',
              poolName: '测试限定池',
              seqId: '2',
              gachaTs: '1767225600000',
            }],
          }],
        },
      })),
    };

    const result = await executeFullImport({
      token: 'AbCdEfGhIjKlMnOpQrStUvWx',
      accountIndex: 0,
      userId: '00000000-0000-0000-0000-000000000001',
      updateProgress,
      authChainFunctions,
      source: 'cn',
      importMode: 'full',
    });

    expect(result.success).toBe(true);
    expect(result.data).toMatchObject({
      importMode: 'full',
      fetchStrategy: 'full_official_fetch_with_dedupe',
      totalRecords: 1,
      ignoredNonPullRecords: 1,
      newRecords: 1,
      savedRecords: 1,
      duplicates: 0,
      reviewRequired: false,
      atomicCommit: true,
      warnings: [],
    });
    expect(authChainFunctions.fetchAllRecordsConcurrent).toHaveBeenCalledWith(
      'u8-token',
      '1',
      '10000001',
      '测试账号',
      {
        importMode: 'full',
        existingRecordKeys: null,
      }
    );
    expect(savedHistoryRows[0]).toMatchObject({
      game_uid: '10000001',
      nick_name: '测试账号',
      server_id: '1',
      region: 'cn',
      is_info_book: true,
    });
    expect(officialImportStagingMocks.stageOfficialImportTask).toHaveBeenCalledTimes(1);
    const stagedPayload = officialImportStagingMocks.stageOfficialImportTask.mock.calls[0][0];
    expect(stagedPayload).toMatchObject({
      userId: '00000000-0000-0000-0000-000000000001',
      source: 'cn',
      importMode: 'full',
      account: {
        gameUid: '10000001',
        serverId: '1',
        region: 'cn',
      },
      importSummary: {
        fetchStrategy: 'full_official_fetch_with_dedupe',
        newRecords: 1,
        savedRecords: 0,
      },
    });
    expect(stagedPayload.stagedRecords).toHaveLength(1);
    expect(stagedPayload.stagedRecords[0]).toMatchObject({
      historyRecord: {
        game_uid: '10000001',
        nick_name: '测试账号',
        server_id: '1',
        region: 'cn',
        is_info_book: true,
      },
    });
    expect(updateProgress).toHaveBeenCalledWith({ progress: 100, message: '导入完成' });
    expect(result.data).toMatchObject({
      savedRecords: 1,
      atomicCommit: true,
      publicAnalyticsRefresh: {
        ok: true,
        functionName: 'refresh_public_analytics_cache',
        refreshedPools: 1,
        refreshedTrendRows: 3,
      },
    });
    expect(rpc).toHaveBeenCalledWith(
      'commit_official_import_records',
      expect.objectContaining({
        p_task_id: 'task-1',
        p_user_id: '00000000-0000-0000-0000-000000000001',
        p_pools: expect.any(Array),
        p_history: expect.any(Array),
      })
    );
    expect(rpc).toHaveBeenCalledWith('refresh_public_analytics_cache');
    expect(operations).toEqual(expect.arrayContaining([
      { tableName: 'official_import_records', action: 'rpc', poolCount: 1, historyCount: 1 },
      { tableName: 'characters', action: 'upsert', count: 1 },
      { tableName: 'character_id_aliases', action: 'upsert', count: 2 },
      { tableName: 'pools', action: 'upsert', count: 1 },
      { tableName: 'pool_id_aliases', action: 'upsert', count: 2 },
    ]));
  });

  it.each([
    { label: 'existing international EU/NA server', source: 'intl', binding: { channelName: 'Gryphline' }, existing: ['3'], requestServer: '3', storageServer: '3' },
    { label: 'Bilibili channel ID over mixed legacy scopes', source: 'cn', binding: { serverId: '1', channelMasterId: '2' }, existing: ['1', 'bilibili'], requestServer: '1', storageServer: 'bilibili' },
    { label: 'numeric Bilibili channel ID', source: 'cn', binding: { serverId: '1', channelMasterId: 2 }, existing: [], requestServer: '1', storageServer: 'bilibili' },
    { label: 'Bilibili channel name', source: 'cn', binding: { serverId: '1', channelName: '哔哩哔哩 B服' }, existing: [], requestServer: '1', storageServer: 'bilibili' },
    { label: 'explicit Bilibili server alias', source: 'cn', binding: { server_id: 'cn-b' }, existing: ['1'], requestServer: '1', storageServer: 'bilibili' },
    { label: 'official binding over another channel with the same UID', source: 'cn', binding: { serverId: '1', channelMasterId: '1', isOfficial: true }, existing: ['bilibili'], requestServer: '1', storageServer: '1' },
  ].flatMap(testCase => ['full', 'incremental'].map(importMode => ({ ...testCase, importMode }))))('preserves $label in $importMode fetch, staging and commit', async ({ source, binding, existing, requestServer, storageServer, importMode }) => {
    const operations = [];
    const historyQueries = [];
    const insertedPoolIds = new Set();
    let savedHistoryRows = [];
    const rpc = createCredentialAwareRpc(async () => ({
      data: {
        refreshedPools: 1,
        refreshedTrendRows: 3,
        updatedAt: '2026-06-05T12:00:00.000Z',
      },
      error: null,
    }));

    mockSupabaseClient = {
      auth: {
        admin: {
          getUserById: vi.fn(async () => ({
            data: { user: { id: '00000000-0000-0000-0000-000000000001' } },
            error: null,
          })),
        },
      },
      rpc,
      from(tableName) {
        if (tableName === 'pool_id_aliases' || tableName === 'character_id_aliases') {
          return {
            select() {
              return {
                in: async () => ({ data: [], error: null }),
              };
            },
            async upsert(rows) {
              operations.push({ tableName, action: 'upsert', count: rows.length });
              return { error: null };
            },
          };
        }

        if (tableName === 'pools') {
          return {
            select(_columns, options) {
              return {
                ...createCatalogRangeQuery(() => Array.from(insertedPoolIds, (pool_id) => ({ pool_id })), options),
                in: async (_column, values) => ({
                  data: (values || [])
                    .filter((poolId) => insertedPoolIds.has(String(poolId)))
                    .map((poolId) => ({ pool_id: String(poolId) })),
                  error: null,
                }),
              };
            },
            async upsert(rows) {
              operations.push({ tableName, action: 'upsert', count: rows.length });
              (rows || []).forEach((row) => insertedPoolIds.add(String(row.pool_id)));
              return { error: null };
            },
          };
        }

        if (tableName === 'history') {
          return {
            select() {
              const query = createHistoryRangeQuery(async () => {
                const serverFilter = query.eq.mock.calls.find(([column]) => column === 'server_id')?.[1];
                return {
                  data: existing.filter(server => !serverFilter || server === serverFilter)
                    .map(server_id => ({ server_id, pool_id: 'special_1_2_1', seq_id: '999', pool_version: 7 })),
                  error: null,
                };
              });
              historyQueries.push(query);
              return query;
            },
            async upsert(rows) {
              savedHistoryRows = rows;
              operations.push({ tableName, action: 'upsert', count: rows.length });
              return { error: null };
            },
          };
        }

        if (tableName === 'characters') {
          return {
            select(_columns, options) {
              return createCatalogRangeQuery(() => [], options);
            },
            async upsert(rows) {
              operations.push({ tableName, action: 'upsert', count: rows.length });
              return { error: null };
            },
          };
        }

        if (tableName === 'profiles') {
          return {
            select() {
              return {
                eq() {
                  return {
                    maybeSingle: async () => ({
                      data: { id: '00000000-0000-0000-0000-000000000001' },
                      error: null,
                    }),
                  };
                },
              };
            },
          };
        }

        if (tableName === 'history_anomalies') {
          return { select: () => createHistoryRangeQuery(async () => ({ data: [], error: null })) };
        }

        throw new Error(`Unexpected table access: ${tableName}`);
      },
    };

    const { executeFullImport, initSupabaseAdmin } = await import('../../backend/fullImportService.js');

    initSupabaseAdmin('https://example.supabase.co', 'service-role-key');

    const authChainFunctions = {
      grantAppToken: vi.fn(async () => ({
        success: true,
        data: { token: 'app-token' },
      })),
      fetchBindingList: vi.fn(async () => ({
        success: true,
        data: {
          accounts: [{
            uid: 'hg-uid',
            gameUid: '20000001',
            nickName: 'EU/NA账号',
            ...binding,
          }],
        },
      })),
      fetchU8TokenByUid: vi.fn(async () => ({
        success: true,
        data: { token: 'u8-token' },
      })),
      fetchAllRecordsConcurrent: vi.fn(async () => ({
        success: true,
        data: {
          totalRecords: 1,
          partial: [],
          failed: [],
          results: [{
            type: 'char',
            poolType: 'E_CharacterGachaPoolType_Special',
            currentUpCharacter: '测试角色',
            records: [{
              poolId: 'special_1_2_1',
              poolName: '测试限定池',
              seqId: '1',
              charId: 'char_test',
              charName: '测试角色',
              rarity: 6,
              gachaTs: '1767225600000',
              isFree: false,
              isNew: true,
            }],
          }],
        },
      })),
    };

    const result = await executeFullImport({
      token: 'AbCdEfGhIjKlMnOpQrStUvWx',
      accountIndex: 0,
      userId: '00000000-0000-0000-0000-000000000001',
      updateProgress: vi.fn(),
      authChainFunctions,
      source,
      importMode,
    });

    expect(result.success).toBe(true);
    expect(authChainFunctions.fetchAllRecordsConcurrent).toHaveBeenCalledWith(
      'u8-token',
      requestServer,
      '20000001',
      'EU/NA账号',
      {
        importMode,
        existingRecordKeys: importMode === 'full' ? null : expect.any(Set),
      }
    );
    if (importMode === 'incremental') {
      const keys = authChainFunctions.fetchAllRecordsConcurrent.mock.calls[0][4].existingRecordKeys;
      const requestKey = `20000001:server:${requestServer}:special_1_2_1:999`;
      expect(keys.size).toBe(existing.includes(storageServer) ? 1 : 0);
      expect(keys.has(requestKey)).toBe(existing.includes(storageServer));
      if (keys.size) expect(keys.poolVersions.get(requestKey)).toBe(7);
    }
    expect(result.data.account).toMatchObject({
      gameUid: '20000001',
      serverId: storageServer,
      region: source,
    });
    expect(result.data).toMatchObject({
      savedRecords: 1,
      reviewRequired: false,
    });
    expect(savedHistoryRows).toEqual([]);
    expect(rpc).toHaveBeenCalledWith(
      'commit_official_import_records',
      expect.objectContaining({
        p_user_id: '00000000-0000-0000-0000-000000000001',
        p_history: [expect.objectContaining({ server_id: storageServer, region: source })],
      })
    );
    expect(historyQueries.some(query => query.eq.mock.calls.some(([column, value]) => column === 'server_id' && value === storageServer))).toBe(true);
    const stagedPayload = officialImportStagingMocks.stageOfficialImportTask.mock.calls[0][0];
    expect(stagedPayload.account).toEqual({
      gameUid: '20000001',
      serverId: storageServer,
      region: source,
    });
    expect(stagedPayload.stagedRecords[0]).toMatchObject({
      historyRecord: {
        game_uid: '20000001',
        nick_name: 'EU/NA账号',
        server_id: storageServer,
        region: source,
      },
    });
  });

  it('falls back to legacy history schema when character_id is absent', async () => {
    const operations = [];
    const insertedPoolIds = new Set();
    let historyUpsertAttempts = 0;
    const rpc = createCredentialAwareRpc(async () => ({
      data: {
        refreshedPools: 1,
        refreshedTrendRows: 3,
        updatedAt: '2026-06-05T12:00:00.000Z',
      },
      error: null,
    }));

    mockSupabaseClient = {
      auth: {
        admin: {
          getUserById: vi.fn(async () => ({
            data: { user: { id: '00000000-0000-0000-0000-000000000001' } },
            error: null,
          })),
        },
      },
      rpc,
      __operations: operations,
      from(tableName) {
        if (tableName === 'pool_id_aliases' || tableName === 'character_id_aliases') {
          return {
            select() {
              return {
                in: async () => ({ data: [], error: null }),
              };
            },
            async upsert(rows) {
              operations.push({ tableName, action: 'upsert', count: rows.length });
              return { error: null };
            },
          };
        }

        if (tableName === 'pools') {
          return {
            select(_columns, options) {
              return {
                ...createCatalogRangeQuery(() => Array.from(insertedPoolIds, (pool_id) => ({ pool_id })), options),
                in: async (_column, values) => ({
                  data: (values || [])
                    .filter((poolId) => insertedPoolIds.has(String(poolId)))
                    .map((poolId) => ({ pool_id: String(poolId) })),
                  error: null,
                }),
              };
            },
            async upsert(rows) {
              operations.push({ tableName, action: 'upsert', count: rows.length });
              (rows || []).forEach((row) => insertedPoolIds.add(String(row.pool_id)));
              return { error: null };
            },
          };
        }

        if (tableName === 'history') {
          return {
            select() {
              return createHistoryRangeQuery(async () => ({ data: [], error: null }));
            },
            async upsert(rows) {
              historyUpsertAttempts += 1;
              operations.push({
                tableName,
                action: 'upsert',
                count: rows.length,
                hasCharacterId: Object.prototype.hasOwnProperty.call(rows[0] || {}, 'character_id'),
                hasServerId: Object.prototype.hasOwnProperty.call(rows[0] || {}, 'server_id'),
                hasRegion: Object.prototype.hasOwnProperty.call(rows[0] || {}, 'region'),
              });
              if (historyUpsertAttempts === 1) {
                return {
                  error: {
                    message: "Could not find the 'character_id' column of 'history' in the schema cache",
                  },
                };
              }
              return { error: null };
            },
          };
        }

        if (tableName === 'characters') {
          return {
            select(_columns, options) {
              return createCatalogRangeQuery(() => [], options);
            },
            async upsert(rows) {
              operations.push({ tableName, action: 'upsert', count: rows.length });
              return { error: null };
            },
          };
        }

        if (tableName === 'profiles') {
          return {
            select() {
              return {
                eq() {
                  return {
                    maybeSingle: async () => ({
                      data: { id: '00000000-0000-0000-0000-000000000001' },
                      error: null,
                    }),
                  };
                },
              };
            },
          };
        }

        throw new Error(`Unexpected table access: ${tableName}`);
      },
    };

    const {
      executeFullImport,
      initSupabaseAdmin,
      saveHistoryToServer,
    } = await import('../../backend/fullImportService.js');

    initSupabaseAdmin('https://example.supabase.co', 'service-role-key');

    const result = await executeFullImport({
      token: 'AbCdEfGhIjKlMnOpQrStUvWx',
      accountIndex: 0,
      userId: '00000000-0000-0000-0000-000000000001',
      updateProgress: vi.fn(),
      authChainFunctions: {
        grantAppToken: vi.fn(async () => ({
          success: true,
          data: { token: 'app-token' },
        })),
        fetchBindingList: vi.fn(async () => ({
          success: true,
          data: {
            accounts: [{
              uid: 'hg-uid',
              gameUid: '10000001',
              nickName: '测试账号',
              serverId: '1',
            }],
          },
        })),
        fetchU8TokenByUid: vi.fn(async () => ({
          success: true,
          data: { token: 'u8-token' },
        })),
        fetchAllRecordsConcurrent: vi.fn(async () => ({
          success: true,
          data: {
            totalRecords: 1,
            partial: [],
            failed: [],
            results: [{
              type: 'char',
              poolType: 'E_CharacterGachaPoolType_Special',
              currentUpCharacter: '测试角色',
              records: [{
                poolId: 'special_1_2_1',
                poolName: '测试限定池',
                seqId: '1',
                charId: 'char_test',
                charName: '测试角色',
                rarity: 6,
                gachaTs: '1767225600000',
                isFree: false,
                isNew: true,
              }],
            }],
          },
        })),
      },
      source: 'cn',
      importMode: 'full',
    });

    expect(result.success).toBe(true);
    expect(result.data).toMatchObject({
      newRecords: 1,
      savedRecords: 1,
      reviewRequired: false,
    });

    const stagedRecord = officialImportStagingMocks.stageOfficialImportTask.mock.calls[0][0]
      .stagedRecords[0].historyRecord;
    operations.length = 0;
    const saved = await saveHistoryToServer(
      [stagedRecord],
      '00000000-0000-0000-0000-000000000001'
    );

    expect(saved.saved).toBe(1);
    expect(historyUpsertAttempts).toBe(2);
    expect(operations).toEqual([
      {
        tableName: 'history',
        action: 'upsert',
        count: 1,
        hasCharacterId: true,
        hasServerId: true,
        hasRegion: true,
      },
      {
        tableName: 'history',
        action: 'upsert',
        count: 1,
        hasCharacterId: false,
        hasServerId: true,
        hasRegion: true,
      },
    ]);
  });

  it('falls back to record id when history conflict constraints are missing', async () => {
    const operations = [];
    const insertedPoolIds = new Set();
    let historyUpsertAttempts = 0;
    const rpc = createCredentialAwareRpc(async () => ({
      data: {
        refreshedPools: 1,
        refreshedTrendRows: 3,
        updatedAt: '2026-06-05T12:00:00.000Z',
      },
      error: null,
    }));
    const missingConflictTarget = {
      code: '42P10',
      message: 'there is no unique or exclusion constraint matching the ON CONFLICT specification',
    };

    mockSupabaseClient = {
      auth: {
        admin: {
          getUserById: vi.fn(async () => ({
            data: { user: { id: '00000000-0000-0000-0000-000000000001' } },
            error: null,
          })),
        },
      },
      rpc,
      __operations: operations,
      from(tableName) {
        if (tableName === 'pool_id_aliases' || tableName === 'character_id_aliases') {
          return {
            select() {
              return {
                in: async () => ({ data: [], error: null }),
              };
            },
            async upsert(rows) {
              operations.push({ tableName, action: 'upsert', count: rows.length });
              return { error: null };
            },
          };
        }

        if (tableName === 'pools') {
          return {
            select(_columns, options) {
              return {
                ...createCatalogRangeQuery(() => Array.from(insertedPoolIds, (pool_id) => ({ pool_id })), options),
                in: async (_column, values) => ({
                  data: (values || [])
                    .filter((poolId) => insertedPoolIds.has(String(poolId)))
                    .map((poolId) => ({ pool_id: String(poolId) })),
                  error: null,
                }),
              };
            },
            async upsert(rows) {
              operations.push({ tableName, action: 'upsert', count: rows.length });
              (rows || []).forEach((row) => insertedPoolIds.add(String(row.pool_id)));
              return { error: null };
            },
          };
        }

        if (tableName === 'history') {
          return {
            select() {
              return createHistoryRangeQuery(async () => ({ data: [], error: null }));
            },
            async upsert(rows, options = {}) {
              historyUpsertAttempts += 1;
              operations.push({
                tableName,
                action: 'upsert',
                count: rows.length,
                onConflict: options.onConflict,
              });
              if (historyUpsertAttempts <= 2) {
                return { error: missingConflictTarget };
              }
              return { error: null };
            },
          };
        }

        if (tableName === 'characters') {
          return {
            select(_columns, options) {
              return createCatalogRangeQuery(() => [], options);
            },
            async upsert(rows) {
              operations.push({ tableName, action: 'upsert', count: rows.length });
              return { error: null };
            },
          };
        }

        if (tableName === 'profiles') {
          return {
            select() {
              return {
                eq() {
                  return {
                    maybeSingle: async () => ({
                      data: { id: '00000000-0000-0000-0000-000000000001' },
                      error: null,
                    }),
                  };
                },
              };
            },
          };
        }

        throw new Error(`Unexpected table access: ${tableName}`);
      },
    };

    const {
      executeFullImport,
      initSupabaseAdmin,
      saveHistoryToServer,
    } = await import('../../backend/fullImportService.js');

    initSupabaseAdmin('https://example.supabase.co', 'service-role-key');

    const result = await executeFullImport({
      token: 'AbCdEfGhIjKlMnOpQrStUvWx',
      accountIndex: 0,
      userId: '00000000-0000-0000-0000-000000000001',
      updateProgress: vi.fn(),
      authChainFunctions: {
        grantAppToken: vi.fn(async () => ({
          success: true,
          data: { token: 'app-token' },
        })),
        fetchBindingList: vi.fn(async () => ({
          success: true,
          data: {
            accounts: [{
              uid: 'hg-uid',
              gameUid: '10000001',
              nickName: '测试账号',
              serverId: '1',
            }],
          },
        })),
        fetchU8TokenByUid: vi.fn(async () => ({
          success: true,
          data: { token: 'u8-token' },
        })),
        fetchAllRecordsConcurrent: vi.fn(async () => ({
          success: true,
          data: {
            totalRecords: 1,
            partial: [],
            failed: [],
            results: [{
              type: 'char',
              poolType: 'E_CharacterGachaPoolType_Special',
              currentUpCharacter: '测试角色',
              records: [{
                poolId: 'special_1_2_1',
                poolName: '测试限定池',
                seqId: '1',
                charId: 'char_test',
                charName: '测试角色',
                rarity: 6,
                gachaTs: '1767225600000',
                isFree: false,
                isNew: true,
              }],
            }],
          },
        })),
      },
      source: 'cn',
      importMode: 'full',
    });

    expect(result.success).toBe(true);
    expect(result.data).toMatchObject({
      newRecords: 1,
      savedRecords: 1,
      reviewRequired: false,
    });

    const stagedRecord = officialImportStagingMocks.stageOfficialImportTask.mock.calls[0][0]
      .stagedRecords[0].historyRecord;
    operations.length = 0;
    const saved = await saveHistoryToServer(
      [stagedRecord],
      '00000000-0000-0000-0000-000000000001'
    );

    expect(saved.saved).toBe(1);
    expect(historyUpsertAttempts).toBe(3);
    expect(operations.filter(operation => operation.tableName === 'history')).toEqual([
      {
        tableName: 'history',
        action: 'upsert',
        count: 1,
        onConflict: 'user_id,game_uid,server_scope,pool_id,seq_id',
      },
      {
        tableName: 'history',
        action: 'upsert',
        count: 1,
        onConflict: 'user_id,game_uid,pool_id,seq_id',
      },
      {
        tableName: 'history',
        action: 'upsert',
        count: 1,
        onConflict: 'user_id,record_id',
      },
    ]);
  });

  it('passes existing official record keys to incremental fetch and reuses them for dedupe', async () => {
    const operations = [];
    const insertedPoolIds = new Set();
    let historySelectCalls = 0;
    const rpc = createCredentialAwareRpc(async () => ({
      data: {
        refreshedPools: 1,
        refreshedTrendRows: 3,
        updatedAt: '2026-06-05T12:00:00.000Z',
      },
      error: null,
    }));

    mockSupabaseClient = {
      auth: {
        admin: {
          getUserById: vi.fn(async () => ({
            data: { user: { id: '00000000-0000-0000-0000-000000000001' } },
            error: null,
          })),
        },
      },
      rpc,
      __operations: operations,
      from(tableName) {
        if (tableName === 'pool_id_aliases' || tableName === 'character_id_aliases') {
          return {
            select() {
              return {
                in: async () => ({ data: [], error: null }),
              };
            },
            async upsert(rows) {
              operations.push({ tableName, action: 'upsert', count: rows.length });
              return { error: null };
            },
          };
        }

        if (tableName === 'pools') {
          return {
            select(_columns, options) {
              return {
                ...createCatalogRangeQuery(() => Array.from(insertedPoolIds, (pool_id) => ({ pool_id })), options),
                in: async (_column, values) => ({
                  data: (values || [])
                    .filter((poolId) => insertedPoolIds.has(String(poolId)))
                    .map((poolId) => ({ pool_id: String(poolId) })),
                  error: null,
                }),
              };
            },
            async upsert(rows) {
              operations.push({ tableName, action: 'upsert', count: rows.length });
              (rows || []).forEach((row) => insertedPoolIds.add(String(row.pool_id)));
              return { error: null };
            },
          };
        }

        if (tableName === 'history') {
          return {
            select() {
              return createHistoryRangeQuery(async () => {
                historySelectCalls++;
                return {
                  data: [{ pool_id: 'special_1_2_1', seq_id: '1', server_id: '1' }],
                  error: null,
                };
              });
            },
            async upsert(rows) {
              operations.push({ tableName, action: 'upsert', count: rows.length });
              return { error: null };
            },
          };
        }

        if (tableName === 'history_anomalies') {
          return {
            select() {
              return createHistoryRangeQuery(async () => ({ data: [], error: null }));
            },
          };
        }

        if (tableName === 'characters') {
          return {
            select(_columns, options) {
              return createCatalogRangeQuery(() => [], options);
            },
            async upsert(rows) {
              operations.push({ tableName, action: 'upsert', count: rows.length });
              return { error: null };
            },
          };
        }

        if (tableName === 'profiles') {
          return {
            select() {
              return {
                eq() {
                  return {
                    maybeSingle: async () => ({
                      data: { id: '00000000-0000-0000-0000-000000000001' },
                      error: null,
                    }),
                  };
                },
              };
            },
          };
        }

        throw new Error(`Unexpected table access: ${tableName}`);
      },
    };

    const { executeFullImport, initSupabaseAdmin } = await import('../../backend/fullImportService.js');

    initSupabaseAdmin('https://example.supabase.co', 'service-role-key');

    const updateProgress = vi.fn();
    const earlyStopped = [{
      type: 'char',
      poolType: 'E_CharacterGachaPoolType_Special',
      records: 2,
      pages: 2,
      reason: 'all_existing_page_with_pity_context',
    }];
    const authChainFunctions = {
      grantAppToken: vi.fn(async () => ({
        success: true,
        data: { token: 'app-token' },
      })),
      fetchBindingList: vi.fn(async () => ({
        success: true,
        data: {
          accounts: [{
            uid: 'hg-uid',
            gameUid: '10000001',
            nickName: '测试账号',
            serverId: '1',
          }],
        },
      })),
      fetchU8TokenByUid: vi.fn(async () => ({
        success: true,
        data: { token: 'u8-token' },
      })),
      fetchAllRecordsConcurrent: vi.fn(async () => ({
        success: true,
        data: {
          totalRecords: 2,
          partial: [],
          failed: [],
          earlyStopped,
          fetchStrategy: 'incremental_official_fetch_with_context_guard',
          results: [{
            type: 'char',
            poolType: 'E_CharacterGachaPoolType_Special',
            currentUpCharacter: '测试角色',
            records: [{
              poolId: 'special_1_2_1',
              poolName: '测试限定池',
              seqId: '2',
              charId: 'char_test',
              charName: '测试角色',
              rarity: 5,
              gachaTs: '1767225600001',
              isFree: false,
              isNew: true,
            }, {
              poolId: 'special_1_2_1',
              poolName: '测试限定池',
              seqId: '1',
              charId: 'char_old',
              charName: '已保存角色',
              rarity: 6,
              gachaTs: '1767225600000',
              isFree: false,
              isNew: false,
            }],
          }],
        },
      })),
    };

    const result = await executeFullImport({
      token: 'AbCdEfGhIjKlMnOpQrStUvWx',
      accountIndex: 0,
      userId: '00000000-0000-0000-0000-000000000001',
      updateProgress,
      authChainFunctions,
      source: 'cn',
      importMode: 'incremental',
    });

    const fetchCall = authChainFunctions.fetchAllRecordsConcurrent.mock.calls[0];
    expect(fetchCall.slice(0, 4)).toEqual([
      'u8-token',
      '1',
      '10000001',
      '测试账号',
    ]);
    expect(fetchCall[4]).toMatchObject({
      importMode: 'incremental',
    });
    expect([...fetchCall[4].existingRecordKeys]).toEqual([
      '10000001:server:1:special_1_2_1:1',
    ]);
    expect(historySelectCalls).toBe(3);
    expect(result.success).toBe(true);
    expect(result.data).toMatchObject({
      importMode: 'incremental',
      fetchStrategy: 'incremental_official_fetch_with_context_guard',
      totalRecords: 2,
      newRecords: 1,
      savedRecords: 1,
      duplicates: 1,
      earlyStoppedPools: earlyStopped,
      reviewRequired: false,
    });
    expect(rpc).toHaveBeenCalledWith(
      'commit_official_import_records',
      expect.objectContaining({ p_history: expect.any(Array) })
    );
    const stagedPayload = officialImportStagingMocks.stageOfficialImportTask.mock.calls[0][0];
    expect(stagedPayload.importSummary).toMatchObject({
      importMode: 'incremental',
      fetchStrategy: 'incremental_official_fetch_with_context_guard',
      newRecords: 1,
      duplicates: 1,
    });
    expect(stagedPayload.stagedRecords).toHaveLength(1);
    expect(stagedPayload.stagedRecords[0]).toMatchObject({
      historyRecord: {
        seq_id: '2',
        game_uid: '10000001',
        server_id: '1',
      },
    });
  });

  it('skips public analytics refresh when incremental import has no new records', async () => {
    const operations = [];
    const insertedPoolIds = new Set();
    const rpc = createCredentialAwareRpc();

    mockSupabaseClient = {
      auth: {
        admin: {
          getUserById: vi.fn(async () => ({
            data: { user: { id: '00000000-0000-0000-0000-000000000001' } },
            error: null,
          })),
        },
      },
      rpc,
      __operations: operations,
      from(tableName) {
        if (tableName === 'pool_id_aliases' || tableName === 'character_id_aliases') {
          return {
            select() {
              return {
                in: async () => ({ data: [], error: null }),
              };
            },
            async upsert(rows) {
              operations.push({ tableName, action: 'upsert', count: rows.length });
              return { error: null };
            },
          };
        }

        if (tableName === 'pools') {
          return {
            select(_columns, options) {
              return {
                ...createCatalogRangeQuery(() => Array.from(insertedPoolIds, (pool_id) => ({ pool_id })), options),
                in: async (_column, values) => ({
                  data: (values || [])
                    .filter((poolId) => insertedPoolIds.has(String(poolId)))
                    .map((poolId) => ({ pool_id: String(poolId) })),
                  error: null,
                }),
              };
            },
            async upsert(rows) {
              operations.push({ tableName, action: 'upsert', count: rows.length });
              (rows || []).forEach((row) => insertedPoolIds.add(String(row.pool_id)));
              return { error: null };
            },
          };
        }

        if (tableName === 'history') {
          return {
            select() {
              return createHistoryRangeQuery(async () => ({
                data: [{ pool_id: 'special_1_2_1', seq_id: '1', server_id: '1' }],
                error: null,
              }));
            },
            async upsert(rows) {
              operations.push({ tableName, action: 'upsert', count: rows.length });
              return { error: null };
            },
          };
        }

        if (tableName === 'history_anomalies') {
          return {
            select() {
              return createHistoryRangeQuery(async () => ({ data: [], error: null }));
            },
          };
        }

        if (tableName === 'characters') {
          return {
            select(_columns, options) {
              return createCatalogRangeQuery(() => [], options);
            },
            async upsert(rows) {
              operations.push({ tableName, action: 'upsert', count: rows.length });
              return { error: null };
            },
          };
        }

        throw new Error(`Unexpected table access: ${tableName}`);
      },
    };

    const { executeFullImport, initSupabaseAdmin } = await import('../../backend/fullImportService.js');

    initSupabaseAdmin('https://example.supabase.co', 'service-role-key');

    const result = await executeFullImport({
      token: 'AbCdEfGhIjKlMnOpQrStUvWx',
      accountIndex: 0,
      userId: '00000000-0000-0000-0000-000000000001',
      updateProgress: vi.fn(),
      authChainFunctions: {
        grantAppToken: vi.fn(async () => ({
          success: true,
          data: { token: 'app-token' },
        })),
        fetchBindingList: vi.fn(async () => ({
          success: true,
          data: {
            accounts: [{
              uid: 'hg-uid',
              gameUid: '10000001',
              nickName: '测试账号',
              serverId: '1',
            }],
          },
        })),
        fetchU8TokenByUid: vi.fn(async () => ({
          success: true,
          data: { token: 'u8-token' },
        })),
        fetchAllRecordsConcurrent: vi.fn(async () => ({
          success: true,
          data: {
            totalRecords: 1,
            partial: [],
            failed: [],
            fetchStrategy: 'incremental_official_fetch_with_context_guard',
            results: [{
              type: 'char',
              poolType: 'E_CharacterGachaPoolType_Special',
              currentUpCharacter: '测试角色',
              records: [{
                poolId: 'special_1_2_1',
                poolName: '测试限定池',
                seqId: '1',
                charId: 'char_test',
                charName: '测试角色',
                rarity: 6,
                gachaTs: '1767225600000',
                isFree: false,
                isNew: true,
              }],
            }],
          },
        })),
      },
      source: 'cn',
      importMode: 'incremental',
    });

    expect(result.success).toBe(true);
    expect(result.data).toMatchObject({
      totalRecords: 1,
      newRecords: 0,
      savedRecords: 0,
      duplicates: 1,
      reviewRequired: false,
      warnings: [],
    });
    expect(rpc).toHaveBeenCalledWith('is_account_credential_allowed', {
      p_user_id: '00000000-0000-0000-0000-000000000001',
    });
    expect(rpc).not.toHaveBeenCalledWith('refresh_public_analytics_cache');
    expect(operations).toEqual([]);
    expect(officialImportStagingMocks.stageOfficialImportTask).not.toHaveBeenCalled();
  });

  it('keeps import successful when public analytics refresh fails after saving records', async () => {
    const operations = [];
    const insertedPoolIds = new Set();
    const rpc = createCredentialAwareRpc(async (functionName, args = {}) => {
      if (functionName === 'commit_official_import_records') {
        operations.push({
          tableName: 'official_import_records',
          action: 'rpc',
          poolCount: (args.p_pools || []).length,
          historyCount: (args.p_history || []).length,
        });
        return {
          data: {
            savedRecords: (args.p_history || []).length,
            skippedRecords: 0,
            createdPools: (args.p_pools || []).length,
            atomicCommit: true,
          },
          error: null,
        };
      }
      return {
        data: null,
        error: { message: 'refresh timeout' },
      };
    });

    mockSupabaseClient = {
      auth: {
        admin: {
          getUserById: vi.fn(async () => ({
            data: { user: { id: '00000000-0000-0000-0000-000000000001' } },
            error: null,
          })),
        },
      },
      rpc,
      __operations: operations,
      from(tableName) {
        if (tableName === 'pool_id_aliases' || tableName === 'character_id_aliases') {
          return {
            select() {
              return {
                in: async () => ({ data: [], error: null }),
              };
            },
            async upsert(rows) {
              operations.push({ tableName, action: 'upsert', count: rows.length });
              return { error: null };
            },
          };
        }

        if (tableName === 'pools') {
          return {
            select(_columns, options) {
              return {
                ...createCatalogRangeQuery(() => Array.from(insertedPoolIds, (pool_id) => ({ pool_id })), options),
                in: async (_column, values) => ({
                  data: (values || [])
                    .filter((poolId) => insertedPoolIds.has(String(poolId)))
                    .map((poolId) => ({ pool_id: String(poolId) })),
                  error: null,
                }),
              };
            },
            async upsert(rows) {
              operations.push({ tableName, action: 'upsert', count: rows.length });
              (rows || []).forEach((row) => insertedPoolIds.add(String(row.pool_id)));
              return { error: null };
            },
          };
        }

        if (tableName === 'history') {
          return {
            select() {
              return createHistoryRangeQuery(async () => ({ data: [], error: null }));
            },
            async upsert(rows) {
              operations.push({ tableName, action: 'upsert', count: rows.length });
              return { error: null };
            },
          };
        }

        if (tableName === 'characters') {
          return {
            select(_columns, options) {
              return createCatalogRangeQuery(() => [], options);
            },
            async upsert(rows) {
              operations.push({ tableName, action: 'upsert', count: rows.length });
              return { error: null };
            },
          };
        }

        throw new Error(`Unexpected table access: ${tableName}`);
      },
    };

    const { executeFullImport, initSupabaseAdmin } = await import('../../backend/fullImportService.js');

    initSupabaseAdmin('https://example.supabase.co', 'service-role-key');

    const result = await executeFullImport({
      token: 'AbCdEfGhIjKlMnOpQrStUvWx',
      accountIndex: 0,
      userId: '00000000-0000-0000-0000-000000000001',
      updateProgress: vi.fn(),
      authChainFunctions: {
        grantAppToken: vi.fn(async () => ({
          success: true,
          data: { token: 'app-token' },
        })),
        fetchBindingList: vi.fn(async () => ({
          success: true,
          data: {
            accounts: [{
              uid: 'hg-uid',
              gameUid: '10000001',
              nickName: '测试账号',
              serverId: '1',
            }],
          },
        })),
        fetchU8TokenByUid: vi.fn(async () => ({
          success: true,
          data: { token: 'u8-token' },
        })),
        fetchAllRecordsConcurrent: vi.fn(async () => ({
          success: true,
          data: {
            totalRecords: 1,
            partial: [],
            failed: [],
            results: [{
              type: 'char',
              poolType: 'E_CharacterGachaPoolType_Special',
              currentUpCharacter: '测试角色',
              records: [{
                poolId: 'special_1_2_1',
                poolName: '测试限定池',
                seqId: '1',
                charId: 'char_test',
                charName: '测试角色',
                rarity: 6,
                gachaTs: '1767225600000',
                isFree: false,
                isNew: true,
              }],
            }],
          },
        })),
      },
      source: 'cn',
      importMode: 'full',
    });

    expect(result.success).toBe(true);
    expect(result.data).toMatchObject({
      newRecords: 1,
      savedRecords: 1,
      reviewRequired: false,
      atomicCommit: true,
      publicAnalyticsRefresh: {
        ok: false,
        error: 'refresh timeout',
      },
    });
    expect(rpc).toHaveBeenCalledWith('refresh_public_analytics_cache');
    expect(operations).toEqual(expect.arrayContaining([
      { tableName: 'official_import_records', action: 'rpc', poolCount: 1, historyCount: 1 },
      { tableName: 'characters', action: 'upsert', count: 1 },
      { tableName: 'character_id_aliases', action: 'upsert', count: 2 },
      { tableName: 'pools', action: 'upsert', count: 1 },
      { tableName: 'pool_id_aliases', action: 'upsert', count: 2 },
    ]));
  });
});

describe('official import incremental guards', () => {
  it('only stops after a fully existing page with enough pity context', async () => {
    const {
      analyzeIncrementalPage,
      hasSufficientIncrementalPityContext,
    } = await import('../../backend/lib/officialImportIncremental.js');

    const existingRecordKeys = new Set([
      '10000001:server:1:special_1_2_1:10',
      '10000001:server:1:special_1_2_1:9',
    ]);
    const existingSixStarPage = [{
      poolId: 'special_1_2_1',
      seqId: '10',
      rarity: 6,
      isFree: false,
    }, {
      poolId: 'special_1_2_1',
      seqId: '9',
      rarity: 5,
      isFree: false,
    }];

    expect(analyzeIncrementalPage({
      records: existingSixStarPage,
      gameUid: '10000001',
      serverId: '1',
      existingRecordKeys,
      getPoolId: (record) => record.poolId,
    })).toMatchObject({
      checked: 2,
      existing: 2,
      missingKey: 0,
      allExisting: true,
    });
    expect(analyzeIncrementalPage({
      records: existingSixStarPage,
      gameUid: '10000001',
      serverId: '2',
      existingRecordKeys,
      getPoolId: (record) => record.poolId,
    })).toMatchObject({
      checked: 2,
      existing: 0,
      missingKey: 0,
      allExisting: false,
    });
    expect(hasSufficientIncrementalPityContext(existingSixStarPage)).toBe(true);
  });

  it('does not stop when a page has missing keys or insufficient paid context', async () => {
    const {
      analyzeIncrementalPage,
      createIncrementalImportStopGuard,
      hasSufficientIncrementalPityContext,
    } = await import('../../backend/lib/officialImportIncremental.js');

    const shortExistingPage = Array.from({ length: 20 }, (_, index) => ({
      poolId: 'special_1_2_1',
      seqId: String(80 - index),
      rarity: 5,
      isFree: false,
    }));
    const existingRecordKeys = new Set(
      shortExistingPage.map((record) => `10000001:${record.poolId}:${record.seqId}`)
    );

    expect(analyzeIncrementalPage({
      records: [{ poolId: 'special_1_2_1', rarity: 5 }],
      gameUid: '10000001',
      existingRecordKeys,
      getPoolId: (record) => record.poolId,
    })).toMatchObject({
      checked: 0,
      existing: 0,
      missingKey: 1,
      allExisting: false,
    });
    expect(analyzeIncrementalPage({
      records: shortExistingPage,
      gameUid: '10000001',
      existingRecordKeys,
      getPoolId: (record) => record.poolId,
    }).allExisting).toBe(true);
    expect(hasSufficientIncrementalPityContext(shortExistingPage)).toBe(false);
    expect(hasSufficientIncrementalPityContext(
      Array.from({ length: 80 }, (_, index) => ({
        seqId: String(index + 1),
        rarity: 5,
        isFree: false,
      }))
    )).toBe(true);
    expect(hasSufficientIncrementalPityContext([
      ...Array.from({ length: 72 }, (_, index) => ({
        kind: 'draw',
        seqId: String(index + 1),
        rarity: 5,
        isFree: false,
      })),
      ...Array.from({ length: 8 }, (_, index) => ({
        kind: 'gift_intel_book',
        seqId: String(100 + index),
      })),
    ])).toBe(false);
    expect(analyzeIncrementalPage({
      records: [
        ...shortExistingPage,
        {
          kind: 'gift_intel_book',
          poolId: 'special_1_2_1',
          seqId: 'gift-marker',
        },
      ],
      gameUid: '10000001',
      existingRecordKeys,
      getPoolId: (record) => record.poolId,
    })).toMatchObject({
      checked: 20,
      existing: 20,
      missingKey: 0,
      allExisting: true,
    });

    const stopGuard = createIncrementalImportStopGuard({
      gameUid: '10000001',
      existingRecordKeys,
      getPoolId: (record) => record.poolId,
    });

    const firstCheck = stopGuard.inspectPage(shortExistingPage.slice(0, 10));
    expect(firstCheck.shouldStop).toBe(false);
    expect(firstCheck.meta).toMatchObject({
      pagesChecked: 1,
      contextRecords: 10,
      stopped: false,
    });

    const secondCheck = stopGuard.inspectPage([{ poolId: 'special_1_2_1', rarity: 5 }]);
    expect(secondCheck.shouldStop).toBe(false);
    expect(secondCheck.meta).toMatchObject({
      pagesChecked: 2,
      contextRecords: 0,
      missingKey: 1,
      stopped: false,
    });
  });

  it('accumulates only consecutive existing pages before early stop', async () => {
    const {
      createIncrementalImportStopGuard,
    } = await import('../../backend/lib/officialImportIncremental.js');

    const pageA = Array.from({ length: 40 }, (_, index) => ({
      poolId: 'special_1_2_1',
      seqId: String(100 - index),
      rarity: 5,
      isFree: false,
    }));
    const pageB = Array.from({ length: 40 }, (_, index) => ({
      poolId: 'special_1_2_1',
      seqId: String(60 - index),
      rarity: 5,
      isFree: false,
    }));
    const existingRecordKeys = new Set(
      [...pageA, ...pageB].map((record) => `10000001:${record.poolId}:${record.seqId}`)
    );
    const stopGuard = createIncrementalImportStopGuard({
      gameUid: '10000001',
      existingRecordKeys,
      getPoolId: (record) => record.poolId,
    });

    expect(stopGuard.inspectPage(pageA)).toMatchObject({
      shouldStop: false,
      meta: {
        pagesChecked: 1,
        contextRecords: 40,
        stopped: false,
      },
    });
    expect(stopGuard.inspectPage(pageB)).toMatchObject({
      shouldStop: true,
      reason: 'all_existing_page_with_pity_context',
      meta: {
        pagesChecked: 2,
        contextRecords: 80,
        stopped: true,
        stopReason: 'all_existing_page_with_pity_context',
      },
    });
  });
});
