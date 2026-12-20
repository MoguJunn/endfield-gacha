// @vitest-environment node

import { createHash, generateKeyPairSync } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { packInheritanceProjection, unpackInheritanceProjection } from '../../shared/simulator/historyCodec.js';
import { verifyAkegfSignedText } from '../../src/utils/akegfSignature.js';
import { PERSONAL_ANALYSIS_SCHEMA_VERSION } from '../_lib/personalAnalysisWorker.js';

const mocks = vi.hoisted(() => ({
  rejectDisallowedBrowserOrigin: vi.fn(() => false),
  getSupabaseAdminClient: vi.fn(),
  resolveAuthenticatedRequestUser: vi.fn(),
}));

vi.mock('../_lib/http.js', () => ({
  rejectDisallowedBrowserOrigin: mocks.rejectDisallowedBrowserOrigin,
}));

vi.mock('../_lib/authAdmin.js', () => ({
  getSupabaseAdminClient: mocks.getSupabaseAdminClient,
}));

vi.mock('../_lib/siteAuth.js', () => ({
  resolveAuthenticatedRequestUser: mocks.resolveAuthenticatedRequestUser,
}));

import accountGachaDataHandler, { __internal } from '../_routes/root/account-gacha-data.js';

function createJsonResponseRecorder() {
  return {
    statusCode: 200,
    headers: {},
    body: null,
    ended: false,
    setHeader(name, value) {
      this.headers[name] = value;
    },
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(payload) {
      this.body = payload;
      return this;
    },
    end() {
      this.ended = true;
      return this;
    },
  };
}

function createRequest({
  method = 'GET',
  url = '/api/account-gacha-data',
  headers = { cookie: '__Host-eg_session=redacted' },
  body,
} = {}) {
  return {
    method,
    url,
    headers,
    body,
  };
}

function createQuery(table, state) {
  const query = {
    table,
    selection: '',
    filters: [],
    operation: 'select',
    updatePayload: null,
    selectOptions: null,
    selectedLimit: null,
    select: vi.fn((selection = '*', options = null) => {
      query.selection = selection;
      query.selectOptions = options;
      return query;
    }),
    delete: vi.fn(() => {
      query.operation = 'delete';
      state.deleteCalls.push({
        table,
        filters: query.filters,
      });
      return query;
    }),
    update: vi.fn((payload) => {
      query.operation = 'update';
      query.updatePayload = payload;
      return query;
    }),
    eq: vi.fn((column, value) => {
      query.filters.push({ op: 'eq', column, value });
      return query;
    }),
    not: vi.fn((column, op, value) => {
      query.filters.push({ op: 'not', column, value });
      return query;
    }),
    is: vi.fn((column, value) => {
      query.filters.push({ op: 'is', column, value });
      return query;
    }),
    lt: vi.fn((column, value) => {
      query.filters.push({ op: 'lt', column, value });
      return query;
    }),
    gte: vi.fn((column, value) => {
      query.filters.push({ op: 'gte', column, value });
      return query;
    }),
    or: vi.fn((value) => {
      query.filters.push({ op: 'or', value });
      return query;
    }),
    maybeSingle: vi.fn(async () => {
      state.selectCalls.push({
        table,
        selection: query.selection,
        selectOptions: query.selectOptions,
        filters: [...query.filters],
      });
      if (table === 'personal_analysis_scope_state') {
        return {
          data: state.scopeState,
          error: state.scopeStateError,
        };
      }
      if (table === 'personal_analysis_owner_state') {
        return {
          data: state.ownerState,
          error: state.ownerStateError,
        };
      }
      if (table === 'personal_analysis_snapshots') {
        const scopeKind = query.filters.find((filter) => filter.column === 'scope_kind')?.value;
        const scopeKey = query.filters.find((filter) => filter.column === 'scope_key')?.value;
        if (scopeKind === 'owner' && scopeKey === 'owner') {
          return {
            data: state.ownerSnapshot,
            error: state.snapshotError,
          };
        }
        return {
          data: state.accountSnapshots[scopeKey] || null,
          error: state.snapshotError,
        };
      }
      return { data: null, error: null };
    }),
    limit: vi.fn((value) => {
      query.selectedLimit = value;
      return query;
    }),
    order: vi.fn(() => query),
    range: vi.fn(async (from, to) => {
      state.selectCalls.push({
        table,
        selection: query.selection,
        selectOptions: query.selectOptions,
        filters: [...query.filters],
        from,
        to,
      });
      const count = query.selectOptions?.count === 'exact' ? state.historyRows.length : null;
      if (table === 'history' && query.selection.includes('record_id')) {
        return { data: state.historyRows, count, error: null };
      }
      if (table === 'history' && query.selection.includes('timestamp')) {
        return { data: state.dedupeRows, count, error: null };
      }
      if (table === 'history' && query.selection.includes('seq_id')) {
        return { data: state.seqKeyRows, count, error: null };
      }
      if (table === 'history') {
        return { data: state.historyRows, count, error: null };
      }
      return { data: [], count: null, error: null };
    }),
    in: vi.fn(async (column, values) => {
      query.filters.push({ op: 'in', column, values });
      if (query.operation === 'delete') {
        return { data: null, error: null };
      }
      if (query.operation === 'update') {
        state.updateCalls.push({
          table,
          payload: query.updatePayload,
          filters: query.filters,
        });
        return { data: null, error: null };
      }
      if (table === 'pool_id_aliases') {
        return { data: state.poolAliasRows, error: null };
      }
      if (table === 'character_id_aliases') {
        return { data: state.characterAliasRows, error: null };
      }
      if (table === 'pools') {
        return { data: state.poolRows, error: null };
      }
      return { data: [], error: null };
    }),
    then(resolve, reject) {
      const isHeadCount = table === 'history' && query.selectOptions?.head === true;
      const isBoundedHistoryRead = table === 'history' && query.selectedLimit !== null;
      return Promise.resolve({
        data: isHeadCount ? null : isBoundedHistoryRead ? state.historyRows.slice(0, query.selectedLimit) : [],
        count: isHeadCount ? state.historyRows.length : null,
        error: null,
      }).then(resolve, reject);
    },
  };
  return query;
}

function createAdminClient() {
  const state = {
    historyRows: [
      {
        id: 2,
        record_id: 'record-1',
        rarity: 6,
        is_standard: false,
        special_type: null,
        timestamp: '2026-06-05T12:00:00.000Z',
        pool_id: 'official_pool_alias',
        user_id: 'user-1',
        character_name: '弭弗',
        item_name: null,
        character_id: 'char_alias',
        batch_id: 'batch-1',
        seq_id: '1',
        pity: 120,
        is_new: true,
        is_free: false,
        game_uid: 'game-1',
        nick_name: '博士',
      },
    ],
    seqKeyRows: [
      {
        seq_id: '1',
        game_uid: 'game-1',
        pool_id: 'special_official_001',
      },
    ],
    dedupeRows: [],
    poolAliasRows: [
      {
        id: 1,
        source: 'official_api',
        alias_id: 'official_pool_alias',
        pool_id: 'special_official_001',
        is_primary: true,
      },
    ],
    characterAliasRows: [
      {
        id: 2,
        source: 'official_api',
        alias_id: 'char_alias',
        character_id: 'char_official_001',
        is_primary: true,
      },
    ],
    upsertCalls: [],
    deleteCalls: [],
    updateCalls: [],
    rpcCalls: [],
    historySaveReceipt: null,
    serverLabelReceipt: { updated: 1, deletedDuplicates: 0 },
    priorityRpcError: null,
    priorityQueued: true,
    immediateDispatchResult: {
      accepted: true,
      dispatched: true,
      throttled: false,
    },
    selectCalls: [],
    scopeState: {
      history_revision: 7,
      snapshot_revision: 6,
      analysis_schema_version: 1,
      computed_at: '2026-08-04T12:00:00.000Z',
    },
    scopeStateError: null,
    ownerState: {
      history_revision: 7,
      snapshot_revision: 7,
      analysis_schema_version: 1,
      computed_at: '2026-08-04T12:00:00.000Z',
      last_error: null,
    },
    ownerStateError: null,
    ownerSnapshot: {
      scope_kind: 'owner',
      scope_key: 'owner',
      source_game_uid: null,
      source_server_scope: null,
      input_revision: 7,
      analysis_schema_version: 1,
      computed_at: '2026-08-04T12:00:00.000Z',
      payload: {
        defaultAccountKey: 'game-1::server:2',
        accounts: [
          {
            accountKey: 'game-1::server:2',
            gameUid: 'game-1',
            serverScope: '2',
          },
        ],
        summary: { total: 1 },
      },
    },
    accountSnapshots: {
      'game-1::server:2': {
        scope_kind: 'account',
        scope_key: 'game-1::server:2',
        source_game_uid: 'game-1',
        source_server_scope: '2',
        input_revision: 7,
        analysis_schema_version: 1,
        computed_at: '2026-08-04T12:01:00.000Z',
        payload: {
          account: { accountKey: 'game-1::server:2' },
          selector: { totalPulls: 1 },
          dashboard: { views: {}, mergedUpAverage: { version: 1, pools: [] } },
        },
      },
    },
    snapshotError: null,
    poolRows: [],
  };

  const client = {
    from: vi.fn((table) => ({
      select: (...args) => createQuery(table, state).select(...args),
      delete: () => createQuery(table, state).delete(),
      update: (...args) => createQuery(table, state).update(...args),
      upsert: vi.fn(async (rows, options) => {
        state.upsertCalls.push({
          table,
          rows,
          options,
        });
        return { data: rows, error: null };
      }),
    })),
    rpc: vi.fn(async (functionName, params = {}) => {
      state.rpcCalls.push({ functionName, params });
      if (functionName === 'save_shared_pool_metadata') return { data: params.p_rows.length, error: null };
      if (functionName === 'save_file_history_rows') return { data: state.historySaveReceipt || { inserted: params.p_rows.length, existing: 0, conflicts: 0 }, error: null };
      if (functionName === 'update_history_server_label_atomic') return { data: state.serverLabelReceipt, error: null };
      if (functionName === 'get_app_visible_pools') {
        return { data: state.poolRows, error: null };
      }
      if (functionName === 'read_account_statistics_exclusions') return { data: [], error: null };
      if (functionName === 'prioritize_personal_analysis_jobs') {
        if (state.priorityRpcError) {
          return { data: null, error: state.priorityRpcError };
        }
        return {
          data: {
            queued: state.priorityQueued,
            ownerRows: 1,
            scopeRows: 1,
          },
          error: null,
        };
      }
      if (functionName === 'request_personal_analysis_worker_dispatch') {
        return {
          data: state.immediateDispatchResult,
          error: null,
        };
      }
      if (functionName === 'delete_history_records_controlled') {
        return {
          data: {
            deleted: Array.isArray(params.p_record_ids) ? params.p_record_ids.length : 0,
          },
          error: null,
        };
      }
      return {
        data: null,
        error: new Error(`Unexpected RPC: ${functionName}`),
      };
    }),
    __state: state,
  };

  return client;
}

describe('/api/account-gacha-data', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    __internal.clearTransientPersonalAnalysisCache();
    mocks.getSupabaseAdminClient.mockReturnValue(createAdminClient());
    mocks.resolveAuthenticatedRequestUser.mockResolvedValue({
      ok: true,
      source: 'site_session',
      user: {
        id: 'user-1',
      },
    });
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it('signs only matching official rows and round-trips the selected server with exact timestamps and sequence IDs', async () => {
    const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
    const der = publicKey.export({ type: 'spki', format: 'der' });
    const provider = 'site-fixture';
    const descriptor = { provider, kid: createHash('sha256').update(der).digest('base64url'),
      status: 'active', alg: 'PS256', public_key: der.toString('base64url') };
    vi.stubEnv('AKEGF_EXPORT_PROVIDER', provider);
    vi.stubEnv('AKEGF_PRIVATE_KEY_PEM', privateKey.export({ type: 'pkcs8', format: 'pem' }));
    vi.stubGlobal('fetch', vi.fn(async () => Response.json(descriptor)));
    const db = createAdminClient();
    mocks.getSupabaseAdminClient.mockReturnValue(db);
    const row = { ...db.__state.historyRows[0], server_id: '2', server_scope: '2', region: 'intl',
      seq_id: '90071992547409931', timestamp: '2026-06-05T12:00:00.123Z' };
    db.__state.historyRows = [row, { ...row, id: 3, seq_id: '2' }, { ...row, id: 4, server_id: '3', server_scope: '3' },
      { ...row, id: 5, pool_id: 'unselected' }];
    const rpc = db.rpc.getMockImplementation();
    db.rpc.mockImplementation((name, params) => name === 'get_akegf_official_history_evidence'
      ? Promise.resolve({ data: [{ history_id: '2', item_type: 'character', raw_min: { isFree: false }, history_record: row }] })
      : rpc(name, params));
    const res = createJsonResponseRecorder();
    await accountGachaDataHandler(createRequest({ url: '/api/account-gacha-data?mode=akegf-export&expectedOwnerId=user-1' +
      '&accountKey=game-1::server:2&poolId=special_official_001&start=2026-06-05T00:00:00.000Z&end=2026-06-06T00:00:00.000Z' }), res);
    expect(res.statusCode).toBe(200);
    expect(res.body.skippedCount).toBe(1);
    expect(db.rpc).toHaveBeenCalledWith('get_akegf_official_history_evidence', { p_owner: 'user-1', p_ids: ['2', '3'] });
    expect(db.__state.selectCalls.find(call => call.table === 'history').filters).toEqual([
      { op: 'eq', column: 'user_id', value: 'user-1' }, { op: 'eq', column: 'game_uid', value: 'game-1' },
      { op: 'gte', column: 'timestamp', value: '2026-06-05T00:00:00.000Z' },
      { op: 'lt', column: 'timestamp', value: '2026-06-06T00:00:00.000Z' },
    ]);
    await expect(verifyAkegfSignedText(res.body.archiveText)).resolves.toMatchObject({
      status: 'verified', provider, archive: { endfield: [{ uid: 'game-1', region: 'global', server_id: '2', list: [{
        kind: 'draw', record_type: 'char', seq_id: '90071992547409931', pool_id: 'special_official_001',
        item_id: 'char_official_001', gacha_ts: Date.parse(row.timestamp), is_free: false,
      }] }] },
    });
  });

  it('rejects a signed export after the site account changes', async () => {
    const db = createAdminClient();
    mocks.getSupabaseAdminClient.mockReturnValue(db);
    const res = createJsonResponseRecorder();
    await accountGachaDataHandler(createRequest({ url: '/api/account-gacha-data?mode=akegf-export&expectedOwnerId=another-user' }), res);
    expect(res.statusCode).toBe(409);
    expect(res.body.code).toBe('akegf_export_owner_changed');
    expect(db.from).not.toHaveBeenCalled();
  });

  it('only enables transient analysis without admin or through an explicit local flag', () => {
    expect(__internal.shouldUseTransientPersonalAnalysis(null, {})).toBe(true);
    expect(
      __internal.shouldUseTransientPersonalAnalysis(
        {},
        {
          PERSONAL_ANALYSIS_TRANSIENT_FALLBACK: 'true',
        }
      )
    ).toBe(true);
    expect(
      __internal.shouldUseTransientPersonalAnalysis(
        {},
        {
          PERSONAL_ANALYSIS_TRANSIENT_FALLBACK: 'false',
        }
      )
    ).toBe(false);
  });

  it('loads current user history through the site-session auth path', async () => {
    const adminClient = createAdminClient();
    mocks.getSupabaseAdminClient.mockReturnValue(adminClient);
    const req = createRequest();
    const res = createJsonResponseRecorder();

    await accountGachaDataHandler(req, res);

    expect(res.statusCode).toBe(200);
    expect(res.headers['Cache-Control']).toBe('no-store');
    expect(mocks.resolveAuthenticatedRequestUser).toHaveBeenCalledWith(req, {
      adminClient,
      touch: false,
    });
    expect(res.body).toMatchObject({
      success: true,
      source: 'site_session',
      meta: {
        ownerId: 'user-1',
        count: 1,
        truncated: false,
      },
      warnings: [],
    });
    expect(res.body.history).toEqual([
      expect.objectContaining({
        id: 'record-1',
        user_id: 'user-1',
        poolId: 'special_official_001',
        character_id: 'char_official_001',
        pity: 80,
        gameUid: 'game-1',
      }),
    ]);
  });

  it('returns a ready private analysis snapshot without reading raw history', async () => {
    const adminClient = createAdminClient();
    mocks.getSupabaseAdminClient.mockReturnValue(adminClient);
    const req = createRequest({
      url: '/api/account-gacha-data?mode=analysis&accountKey=game-1%3A%3Aserver%3A2',
    });
    const res = createJsonResponseRecorder();

    await accountGachaDataHandler(req, res);

    expect(res.statusCode).toBe(200);
    expect(res.body).toMatchObject({
      success: true,
      mode: 'analysis',
      schemaVersion: 1,
      availability: 'ready',
      source: 'site_session',
      meta: {
        ownerId: 'user-1',
        rawIncluded: false,
        verifiedEmpty: false,
        revision: '7',
        accountKey: 'game-1::server:2',
        scopeRevision: '7',
      },
      owner: {
        summary: { total: 1 },
      },
      scope: {
        account: { accountKey: 'game-1::server:2' },
        selector: { totalPulls: 1 },
      },
      warnings: [],
    });
    expect(adminClient.__state.selectCalls.some((call) => call.table === 'history')).toBe(false);
  });

  it('keeps projected merged UP facts without loading raw history', async () => {
    const adminClient = createAdminClient();
    const snapshot = adminClient.__state.accountSnapshots['game-1::server:2'];
    const facts = { version: 1, pools: [{ poolId: 'limited', entityType: 'character', category: 'limited',
      excludeFree: { pulls: 100, upCount: 2, unknownSixCount: 0 }, includeFree: { pulls: 110, upCount: 3, unknownSixCount: 0 } }] };
    delete snapshot.payload;
    Object.assign(snapshot, { account: { accountKey: 'game-1::server:2' }, merged_up_average: facts,
      view: { excludeFree: { stats: { total: 100 } } }, timeline: [] });
    mocks.getSupabaseAdminClient.mockReturnValue(adminClient);
    const res = createJsonResponseRecorder();
    await accountGachaDataHandler(createRequest({ url: '/api/account-gacha-data?mode=analysis&viewKey=__group_all' }), res);
    expect(res.body.availability).toBe('ready');
    expect(res.body.scope.dashboard.mergedUpAverage).toEqual(facts);
    expect(adminClient.__state.selectCalls.some(call => call.table === 'history')).toBe(false);
    expect(adminClient.__state.selectCalls.some(call => call.selection.includes('merged_up_average:payload->dashboard->mergedUpAverage'))).toBe(true);
  });

  it('queues a snapshot missing merged UP facts while preserving existing statistics', async () => {
    const adminClient = createAdminClient();
    delete adminClient.__state.accountSnapshots['game-1::server:2'].payload.dashboard.mergedUpAverage;
    mocks.getSupabaseAdminClient.mockReturnValue(adminClient);
    const res = createJsonResponseRecorder();
    await accountGachaDataHandler(createRequest({ url: '/api/account-gacha-data?mode=analysis' }), res);
    expect(res.body.availability).toBe('stale');
    expect(res.body.warnings).toContainEqual({ code: 'personal_analysis_up_average_pending' });
    expect(res.body.scope.selector.totalPulls).toBe(1);
    expect(adminClient.__state.rpcCalls.some(call => call.params?.p_force_scope === true)).toBe(true);
    expect(adminClient.__state.selectCalls.some(call => call.table === 'history')).toBe(false);
  });

  it('projects only the requested dashboard view and locale from an account snapshot', async () => {
    const adminClient = createAdminClient();
    adminClient.__state.accountSnapshots['game-1::server:2'].payload.dashboard = {
      views: {
        'pool-current': { total: 12 },
        'pool-other': { total: 34 },
        __group_all: { excludeFree: { stats: { total: 1200, totalSixStar: 24,
          personalData: { totalKnown: false } } } },
      },
      timelineViews: {
        'zh-CN': {
          'pool-current': [{ id: 'current-zh' }],
          'pool-other': [{ id: 'other-zh' }],
        },
        'en-US': {
          'pool-current': [{ id: 'current-en' }],
        },
      },
    };
    adminClient.__state.accountSnapshots['game-1::server:2'].payload.simulatorInheritance = {
      hasAnyData: true,
      statesByPoolId: { sim_pool_current: { sixStarPity: 7 } },
    };
    mocks.getSupabaseAdminClient.mockReturnValue(adminClient);
    const res = createJsonResponseRecorder();

    await accountGachaDataHandler(
      createRequest({
        url: '/api/account-gacha-data?mode=analysis&accountKey=game-1%3A%3Aserver%3A2&viewKey=pool-current&locale=en-US',
      }),
      res
    );

    expect(res.statusCode).toBe(200);
    expect(res.body.meta).toMatchObject({ viewKey: 'pool-current', locale: 'en-US' });
    expect(res.body.scope.dashboard).toEqual({
      mergedUpAverage: null,
      views: { 'pool-current': { total: 12 } },
      timelineViews: { 'en-US': { 'pool-current': [{ id: 'current-en' }] } },
    });
    expect(res.body.scope).not.toHaveProperty('simulatorInheritance');
    expect(res.body.scope.overview).toEqual({ total: 1200, sixStar: 24, totalKnown: false });
    const projectedRead = adminClient.__state.selectCalls.find(
      (call) =>
        call.table === 'personal_analysis_snapshots' &&
        call.selection.includes('view:payload->dashboard->views->pool-current')
    );
    expect(projectedRead?.selection).toContain('timeline:payload->dashboard->timelineViews->en-US->pool-current');
    expect(projectedRead?.selection).toContain('overview_total:payload->dashboard->views->__group_all->excludeFree->stats->total');
    expect(projectedRead?.selection).toContain('overview_six_star:payload->dashboard->views->__group_all->excludeFree->stats->totalSixStar');
    expect(projectedRead?.selection).toContain('overview_total_known:payload->dashboard->views->__group_all->excludeFree->stats->personalData->totalKnown');
    expect(projectedRead?.selection).not.toContain('simulator_inheritance:payload->simulatorInheritance');
    expect(JSON.stringify(res.body.scope)).not.toContain('pool-other');
  });

  it('keeps zero totals from the projected account overview without reading raw history', async () => {
    const adminClient = createAdminClient();
    const snapshot = adminClient.__state.accountSnapshots['game-1::server:2'];
    const { account, poolManifest, selector, recentSixStars } = snapshot.payload;
    delete snapshot.payload;
    Object.assign(snapshot, { account, pool_manifest: poolManifest, selector, recent_six_stars: recentSixStars,
      overview_total: 0, overview_six_star: 0, overview_total_known: null,
      view: { excludeFree: { stats: { total: 0 } } }, timeline: [] });
    mocks.getSupabaseAdminClient.mockReturnValue(adminClient);
    const res = createJsonResponseRecorder();

    await accountGachaDataHandler(createRequest({
      url: '/api/account-gacha-data?mode=analysis&accountKey=game-1%3A%3Aserver%3A2&viewKey=pool-current',
    }), res);

    expect(res.statusCode).toBe(200);
    expect(res.body.scope.overview).toEqual({ total: 0, sixStar: 0, totalKnown: true });
    expect(adminClient.__state.selectCalls.some(call => call.table === 'history')).toBe(false);
  });

  it('projects current pool display fields and timeline titles without rebuilding a ready analysis', async () => {
    const adminClient = createAdminClient();
    const snapshot = adminClient.__state.accountSnapshots['game-1::server:2'];
    snapshot.payload.poolManifest = [{ id: 'pool-current', pool_id: 'pool-current', name: '旧名称',
      name_en: 'Old name', description: '旧描述', banner_url: 'old.png', type: 'limited', up_character: '原 UP' }];
    snapshot.payload.dashboard = {
      mergedUpAverage: { version: 1, pools: [] },
      views: { 'pool-current': { total: 12 } },
      timelineViews: { 'en-US': { 'pool-current': [{ id: 'pool-current', title: 'Old name',
        totalPulls: 12, presentationVersion: 2, acquisitions: [], entries: [{ name: '角色名称', pulls: 12 }] }] } },
    };
    adminClient.__state.poolRows = [{ pool_id: 'pool-current', name: '新名称', name_en: 'New name',
      description: '新描述', banner_url: 'new.png', type: 'weapon', up_character: '另一个 UP' }];
    mocks.getSupabaseAdminClient.mockReturnValue(adminClient);
    const res = createJsonResponseRecorder();
    await accountGachaDataHandler(createRequest({
      url: '/api/account-gacha-data?mode=analysis&accountKey=game-1%3A%3Aserver%3A2&viewKey=pool-current&locale=en-US',
    }), res);
    expect(res.statusCode).toBe(200);
    expect(res.body.availability).toBe('ready');
    expect(res.body.scope.poolManifest[0]).toMatchObject({ name: '新名称', name_en: 'New name',
      description: '新描述', banner_url: 'new.png', type: 'limited', up_character: '原 UP' });
    expect(res.body.scope.dashboard.timelineViews['en-US']['pool-current'][0]).toEqual({ id: 'pool-current',
      title: 'New name', totalPulls: 12, presentationVersion: 2, acquisitions: [], entries: [{ name: '角色名称', pulls: 12 }] });
    expect(res.body.meta.generatedAt).toBe('2026-08-04T12:01:00.000Z');
    expect(adminClient.__state.selectCalls.some((call) => call.table === 'history')).toBe(false);
    expect(adminClient.__state.rpcCalls).toEqual([]);
    expect(snapshot.payload.poolManifest[0].name).toBe('旧名称');
  });

  it('queues existing timelines for drop details while retaining the last analysis without reading raw history', async () => {
    const adminClient = createAdminClient();
    adminClient.__state.accountSnapshots['game-1::server:2'].payload.dashboard = {
      views: { 'pool-current': { total: 12 } },
      timelineViews: { 'zh-CN': { 'pool-current': [{ id: 'pool-current', entries: [] }] } },
    };
    mocks.getSupabaseAdminClient.mockReturnValue(adminClient);
    const res = createJsonResponseRecorder();
    await accountGachaDataHandler(createRequest({ url: '/api/account-gacha-data?mode=analysis&accountKey=game-1%3A%3Aserver%3A2&viewKey=pool-current' }), res);
    expect(res.body.availability).toBe('stale');
    expect(res.body.scope.dashboard.views['pool-current']).toEqual({ total: 12 });
    expect(adminClient.__state.rpcCalls.some(call => call.params?.p_force_scope === true)).toBe(true);
    expect(adminClient.__state.selectCalls.some(call => call.table === 'history')).toBe(false);
  });

  it('projects reserved-character view keys in memory without breaking PostgREST select syntax', async () => {
    const adminClient = createAdminClient();
    adminClient.__state.accountSnapshots['game-1::server:2'].payload.dashboard = {
      views: {
        '__group_extra:reconstruction': { total: 56 },
        'pool-other': { total: 34 },
      },
      timelineViews: {
        'zh-CN': {
          '__group_extra:reconstruction': [{ id: 'reconstruction-zh' }],
          'pool-other': [{ id: 'other-zh' }],
        },
      },
    };
    mocks.getSupabaseAdminClient.mockReturnValue(adminClient);
    const res = createJsonResponseRecorder();

    await accountGachaDataHandler(
      createRequest({
        url: '/api/account-gacha-data?mode=analysis&accountKey=game-1%3A%3Aserver%3A2&viewKey=__group_extra%3Areconstruction&locale=zh-CN',
      }),
      res
    );

    expect(res.statusCode).toBe(200);
    expect(res.body.scope.dashboard).toEqual({
      mergedUpAverage: null,
      views: { '__group_extra:reconstruction': { total: 56 } },
      timelineViews: {
        'zh-CN': {
          '__group_extra:reconstruction': [{ id: 'reconstruction-zh' }],
        },
      },
    });
    const snapshotReads = adminClient.__state.selectCalls.filter(
      (call) =>
        call.table === 'personal_analysis_snapshots' &&
        call.filters.some((filter) => filter.column === 'scope_kind' && filter.value === 'account')
    );
    expect(snapshotReads).toHaveLength(1);
    expect(snapshotReads[0].selection).toContain('dashboard:payload->dashboard');
    expect(snapshotReads[0].selection).not.toContain('simulatorInheritance');
    expect(snapshotReads[0].selection).not.toContain('views->__group_extra:reconstruction');
    expect(JSON.stringify(res.body.scope)).not.toContain('pool-other');
  });

  it('omits full simulator inheritance from analysis even without a dashboard view key', async () => {
    const adminClient = createAdminClient();
    adminClient.__state.accountSnapshots['game-1::server:2'].payload.simulatorInheritance = {
      contractVersion: 2,
      session: { version: 2 },
      histories: { 'limited-a': [{ eventId: 'private-inheritance-history' }] },
    };
    mocks.getSupabaseAdminClient.mockReturnValue(adminClient);
    const res = createJsonResponseRecorder();
    await accountGachaDataHandler(createRequest({ url: '/api/account-gacha-data?mode=analysis' }), res);
    expect(res.statusCode).toBe(200);
    expect(res.body.scope).not.toHaveProperty('simulatorInheritance');
    expect(JSON.stringify(res.body)).not.toContain('private-inheritance-history');
    const accountRead = adminClient.__state.selectCalls.find(
      (call) =>
        call.table === 'personal_analysis_snapshots' &&
        call.filters.some((filter) => filter.column === 'scope_kind' && filter.value === 'account')
    );
    expect(accountRead.selection).toContain('dashboard:payload->dashboard');
    expect(accountRead.selection.split(',')).not.toContain('payload');
    expect(accountRead.selection).not.toContain('simulatorInheritance');
  });

  it('reads only simulator inheritance v2 with matching account revisions', async () => {
    const adminClient = createAdminClient();
    const state = adminClient.__state;
    [state.ownerState, state.scopeState, state.ownerSnapshot, state.accountSnapshots['game-1::server:2']].forEach(
      (row) => {
        row.analysis_schema_version = PERSONAL_ANALYSIS_SCHEMA_VERSION;
      }
    );
    state.scopeState.snapshot_revision = 7;
    state.accountSnapshots['game-1::server:2'].payload.simulatorInheritance = packInheritanceProjection({
      contractVersion: 2,
      session: { version: 2, scope: 'game-1::server:2', pools: { 'limited-a': { totalPulls: 30 } } },
      histories: {
        'limited-a': [
          { eventId: 'free-used', kind: 'free', sequenceIndex: 1, rarity: 4, characterName: 'four', timestamp: 100 },
          {
            eventId: 'book-used',
            kind: 'info_book',
            sequenceIndex: 2,
            rarity: 5,
            characterName: 'five',
            timestamp: 101,
          },
        ],
      },
      catalogSignature: 'catalog-v2',
    });
    mocks.getSupabaseAdminClient.mockReturnValue(adminClient);
    const res = createJsonResponseRecorder();
    await accountGachaDataHandler(
      createRequest({
        url: '/api/account-gacha-data?mode=simulator-inheritance&accountKey=game-1%3A%3Aserver%3A2',
      }),
      res
    );
    expect(res.statusCode).toBe(200);
    expect(res.body).toMatchObject({
      availability: 'ready',
      schemaVersion: PERSONAL_ANALYSIS_SCHEMA_VERSION,
      simulatorInheritance: { contractVersion: 2, historyEncoding: 1 },
      meta: { accountKey: 'game-1::server:2', scopeRevision: '7', scopeSnapshotRevision: '7' },
    });
    expect(
      unpackInheritanceProjection(res.body.simulatorInheritance).histories['limited-a'].map((r) => r.kind)
    ).toEqual(['free', 'info_book']);
    expect(res.body).not.toHaveProperty('scope');
    expect(JSON.stringify(res.body)).not.toContain('dashboard');
    expect(adminClient.from).not.toHaveBeenCalledWith('history');
    const read = state.selectCalls.find((call) => call.selection.includes('simulator_inheritance:'));
    expect(read.filters).toEqual(
      expect.arrayContaining([
        { op: 'eq', column: 'user_id', value: 'user-1' },
        { op: 'eq', column: 'scope_key', value: 'game-1::server:2' },
      ])
    );
    expect(state.rpcCalls).toHaveLength(0);
  });

  it.each(['old-schema', 'old-contract', 'revision-changed', 'wrong-server'])(
    'queues %s inheritance without serving stale state or scanning history',
    async (failure) => {
      const adminClient = createAdminClient();
      const state = adminClient.__state;
      [state.ownerState, state.scopeState, state.ownerSnapshot, state.accountSnapshots['game-1::server:2']].forEach(
        (row) => {
          row.analysis_schema_version = PERSONAL_ANALYSIS_SCHEMA_VERSION;
        }
      );
      state.scopeState.snapshot_revision = 7;
      const snapshot = state.accountSnapshots['game-1::server:2'];
      snapshot.payload.simulatorInheritance = packInheritanceProjection({
        contractVersion: 2,
        session: { version: 2, scope: 'game-1::server:2' },
        histories: {},
        catalogSignature: 'catalog',
      });
      if (failure === 'old-schema') snapshot.analysis_schema_version = 2;
      if (failure === 'old-contract') snapshot.payload.simulatorInheritance.contractVersion = 1;
      if (failure === 'revision-changed') state.scopeState.history_revision = 8;
      if (failure === 'wrong-server') snapshot.source_server_scope = '3';
      mocks.getSupabaseAdminClient.mockReturnValue(adminClient);
      const res = createJsonResponseRecorder();
      await accountGachaDataHandler(createRequest({ url: '/api/account-gacha-data?mode=simulator-inheritance' }), res);
      expect(res.statusCode).toBe(202);
      expect(res.body).toMatchObject({
        availability: 'building',
        simulatorInheritance: null,
        meta: { updateQueued: true },
      });
      expect(adminClient.from).not.toHaveBeenCalledWith('history');
      expect(state.rpcCalls).toContainEqual(
        expect.objectContaining({ functionName: 'prioritize_personal_analysis_jobs' })
      );
    }
  );

  it('queues a missing owner inheritance snapshot without even probing history', async () => {
    const adminClient = createAdminClient();
    adminClient.__state.ownerSnapshot = null;
    mocks.getSupabaseAdminClient.mockReturnValue(adminClient);
    const res = createJsonResponseRecorder();
    await accountGachaDataHandler(createRequest({ url: '/api/account-gacha-data?mode=simulator-inheritance' }), res);
    expect(res.statusCode).toBe(202);
    expect(res.body.simulatorInheritance).toBeNull();
    expect(adminClient.from).not.toHaveBeenCalledWith('history');
  });

  it('returns building instead of falling back to a full history read when no snapshot exists', async () => {
    const adminClient = createAdminClient();
    adminClient.__state.ownerSnapshot = null;
    mocks.getSupabaseAdminClient.mockReturnValue(adminClient);
    const res = createJsonResponseRecorder();

    await accountGachaDataHandler(
      createRequest({
        url: '/api/account-gacha-data?mode=analysis',
      }),
      res
    );

    expect(res.statusCode).toBe(202);
    expect(res.headers['Retry-After']).toBe('3');
    expect(res.body).toMatchObject({
      success: true,
      mode: 'analysis',
      availability: 'building',
      meta: {
        ownerId: 'user-1',
        rawIncluded: false,
        verifiedEmpty: false,
        retryAfterSeconds: 3,
        updateQueued: true,
        immediateDispatch: {
          accepted: true,
          dispatched: true,
          throttled: false,
        },
      },
      owner: null,
      scope: null,
      warnings: [{ code: 'personal_analysis_build_pending' }],
    });
    const historyReads = adminClient.__state.selectCalls.filter((call) => call.table === 'history');
    expect(historyReads).toHaveLength(0);
    expect(adminClient.from).toHaveBeenCalledWith('history');
    expect(adminClient.__state.rpcCalls).toContainEqual({
      functionName: 'prioritize_personal_analysis_jobs',
      params: {
        p_user_id: 'user-1',
        p_scope_game_uid: null,
        p_server_scope: null,
        p_force_owner: true,
        p_force_scope: false,
      },
    });
    expect(adminClient.__state.rpcCalls).toContainEqual({
      functionName: 'request_personal_analysis_worker_dispatch',
      params: {
        p_user_id: 'user-1',
        p_min_interval_seconds: 5,
      },
    });
  });

  it('returns an explicit 503 when the active queue RPC is unavailable', async () => {
    const adminClient = createAdminClient();
    adminClient.__state.ownerSnapshot = null;
    adminClient.__state.priorityRpcError = {
      code: 'PGRST202',
      message: 'Could not find the function in the schema cache',
    };
    mocks.getSupabaseAdminClient.mockReturnValue(adminClient);
    const res = createJsonResponseRecorder();

    await accountGachaDataHandler(
      createRequest({
        url: '/api/account-gacha-data?mode=analysis',
      }),
      res
    );

    expect(res.statusCode).toBe(503);
    expect(res.body).toMatchObject({
      success: false,
      code: 'personal_analysis_queue_unavailable',
    });
  });

  it('does not claim a building response when the user was not queued', async () => {
    const adminClient = createAdminClient();
    adminClient.__state.ownerSnapshot = null;
    adminClient.__state.priorityQueued = false;
    mocks.getSupabaseAdminClient.mockReturnValue(adminClient);
    const res = createJsonResponseRecorder();

    await accountGachaDataHandler(
      createRequest({
        url: '/api/account-gacha-data?mode=analysis',
      }),
      res
    );

    expect(res.statusCode).toBe(503);
    expect(res.body).toMatchObject({
      success: false,
      code: 'personal_analysis_queue_not_queued',
    });
  });

  it('only reports verified empty after a bounded history existence check', async () => {
    const adminClient = createAdminClient();
    adminClient.__state.ownerState = null;
    adminClient.__state.ownerSnapshot = null;
    adminClient.__state.historyRows = [];
    mocks.getSupabaseAdminClient.mockReturnValue(adminClient);
    const res = createJsonResponseRecorder();

    await accountGachaDataHandler(
      createRequest({
        url: '/api/account-gacha-data?mode=analysis',
      }),
      res
    );

    expect(res.statusCode).toBe(200);
    expect(res.body).toMatchObject({
      success: true,
      availability: 'empty',
      meta: {
        ownerId: 'user-1',
        rawIncluded: false,
        verifiedEmpty: true,
        revision: '0',
      },
      owner: null,
      scope: null,
    });
  });

  it('prioritizes the selected scope when its account snapshot is missing', async () => {
    const adminClient = createAdminClient();
    delete adminClient.__state.accountSnapshots['game-1::server:2'];
    mocks.getSupabaseAdminClient.mockReturnValue(adminClient);
    const res = createJsonResponseRecorder();

    await accountGachaDataHandler(
      createRequest({
        url: '/api/account-gacha-data?mode=analysis&accountKey=game-1%3A%3Aserver%3A2',
      }),
      res
    );

    expect(res.statusCode).toBe(202);
    expect(res.headers['Retry-After']).toBe('3');
    expect(res.body).toMatchObject({
      availability: 'building',
      meta: {
        accountKey: 'game-1::server:2',
        retryAfterSeconds: 3,
        updateQueued: true,
      },
      owner: expect.any(Object),
      scope: null,
    });
    expect(adminClient.__state.rpcCalls).toContainEqual({
      functionName: 'prioritize_personal_analysis_jobs',
      params: {
        p_user_id: 'user-1',
        p_scope_game_uid: 'game-1',
        p_server_scope: '2',
        p_force_owner: false,
        p_force_scope: true,
      },
    });
  });

  it('serves the last analysis as stale when its owner revision is behind', async () => {
    const adminClient = createAdminClient();
    adminClient.__state.ownerState.history_revision = 8;
    mocks.getSupabaseAdminClient.mockReturnValue(adminClient);
    const res = createJsonResponseRecorder();

    await accountGachaDataHandler(
      createRequest({
        url: '/api/account-gacha-data?mode=analysis',
      }),
      res
    );

    expect(res.statusCode).toBe(200);
    expect(res.body).toMatchObject({
      availability: 'stale',
      meta: {
        revision: '8',
        ownerSnapshotRevision: '7',
        retryAfterSeconds: 3,
        updateQueued: true,
      },
      warnings: [{ code: 'personal_analysis_owner_stale' }],
    });
    expect(adminClient.__state.rpcCalls).toContainEqual({
      functionName: 'prioritize_personal_analysis_jobs',
      params: {
        p_user_id: 'user-1',
        p_scope_game_uid: 'game-1',
        p_server_scope: '2',
        p_force_owner: false,
        p_force_scope: false,
      },
    });
  });

  it('rejects an account key that is not present in the owner snapshot', async () => {
    const adminClient = createAdminClient();
    mocks.getSupabaseAdminClient.mockReturnValue(adminClient);
    const res = createJsonResponseRecorder();

    await accountGachaDataHandler(
      createRequest({
        url: '/api/account-gacha-data?mode=analysis&accountKey=other-account',
      }),
      res
    );

    expect(res.statusCode).toBe(400);
    expect(res.body).toMatchObject({
      success: false,
      code: 'personal_analysis_account_not_found',
    });
  });

  it('treats a fresh owner snapshot with no accounts as verified empty', async () => {
    const adminClient = createAdminClient();
    adminClient.__state.ownerState.history_revision = 8;
    adminClient.__state.ownerState.snapshot_revision = 8;
    adminClient.__state.ownerSnapshot.input_revision = 8;
    adminClient.__state.ownerSnapshot.payload = {
      accounts: [],
      defaultAccountKey: null,
      summary: { total: 0 },
    };
    mocks.getSupabaseAdminClient.mockReturnValue(adminClient);
    const res = createJsonResponseRecorder();

    await accountGachaDataHandler(
      createRequest({
        url: '/api/account-gacha-data?mode=analysis',
      }),
      res
    );

    expect(res.statusCode).toBe(200);
    expect(res.body).toMatchObject({
      availability: 'empty',
      meta: {
        verifiedEmpty: true,
        revision: '8',
      },
      owner: {
        accounts: [],
        summary: { total: 0 },
      },
      scope: null,
      warnings: [],
    });
  });

  it('returns an owner-scoped bounded history page without changing the legacy GET contract', async () => {
    const adminClient = createAdminClient();
    adminClient.__state.historyRows[0].pool_version = 2;
    adminClient.__state.historyRows.push({
      ...adminClient.__state.historyRows[0],
      id: 1,
      record_id: 'record-0',
      timestamp: '2026-06-04T12:00:00.000Z',
      seq_id: '0',
    });
    mocks.getSupabaseAdminClient.mockReturnValue(adminClient);
    const req = createRequest({
      url: '/api/account-gacha-data?mode=history&gameUid=game-1&serverScope=2&poolId=official_pool_alias&limit=1',
    });
    const res = createJsonResponseRecorder();

    await accountGachaDataHandler(req, res);

    expect(res.statusCode).toBe(200);
    expect(res.body).toMatchObject({
      success: true,
      mode: 'history',
      source: 'site_session',
      meta: {
        ownerId: 'user-1',
        rawIncluded: true,
        count: 1,
        revision: '7',
        revisionAvailable: true,
        snapshotRevision: '6',
      },
      scope: {
        accountKey: 'game-1::server:2',
        gameUid: 'game-1',
        serverScope: '2',
        poolId: 'official_pool_alias',
      },
      page: {
        limit: 1,
        hasMore: true,
        total: 2,
        revision: '7',
      },
      warnings: [],
    });
    expect(res.body.records).toEqual([
      expect.objectContaining({
        id: 'record-1',
        poolId: 'special_official_001',
        poolVersion: 2,
        pool_version: 2,
        character_id: 'char_official_001',
      }),
    ]);
    expect(typeof res.body.page.nextCursor).toBe('string');

    const historyRead = adminClient.__state.selectCalls.find(
      (call) => call.table === 'history' && call.selectOptions?.count === 'exact'
    );
    expect(historyRead.selection.split(',')).toContain('pool_version');
    expect(historyRead).toMatchObject({
      from: 0,
      to: 1,
      filters: expect.arrayContaining([
        { op: 'eq', column: 'user_id', value: 'user-1' },
        { op: 'eq', column: 'game_uid', value: 'game-1' },
        { op: 'eq', column: 'server_scope', value: '2' },
        { op: 'eq', column: 'pool_id', value: 'official_pool_alias' },
      ]),
    });
  });

  it('binds a history cursor to its account scope and rejects missing scope', async () => {
    const adminClient = createAdminClient();
    adminClient.__state.historyRows.push({
      ...adminClient.__state.historyRows[0],
      id: 1,
      record_id: 'record-0',
      timestamp: '2026-06-04T12:00:00.000Z',
    });
    mocks.getSupabaseAdminClient.mockReturnValue(adminClient);
    const firstRes = createJsonResponseRecorder();
    await accountGachaDataHandler(
      createRequest({
        url: '/api/account-gacha-data?mode=history&gameUid=game-1&serverScope=2&limit=1',
      }),
      firstRes
    );

    const cursor = encodeURIComponent(firstRes.body.page.nextCursor);
    const nextRes = createJsonResponseRecorder();
    await accountGachaDataHandler(
      createRequest({
        url: `/api/account-gacha-data?mode=history&gameUid=game-1&serverScope=2&limit=1&cursor=${cursor}`,
      }),
      nextRes
    );
    expect(nextRes.statusCode).toBe(200);
    expect(nextRes.body.page.total).toBeNull();
    const latestHistoryRead = adminClient.__state.selectCalls.filter((call) => call.table === 'history').at(-1);
    expect(latestHistoryRead.filters).toEqual(expect.arrayContaining([expect.objectContaining({ op: 'or' })]));
    expect(latestHistoryRead.filters.find((filter) => filter.op === 'or')?.value).toContain('id.lt.2');

    adminClient.__state.scopeState.history_revision = 8;
    const changedRevisionRes = createJsonResponseRecorder();
    await accountGachaDataHandler(
      createRequest({
        url: `/api/account-gacha-data?mode=history&gameUid=game-1&serverScope=2&cursor=${cursor}`,
      }),
      changedRevisionRes
    );
    expect(changedRevisionRes.statusCode).toBe(409);
    expect(changedRevisionRes.body).toMatchObject({
      success: false,
      code: 'history_revision_changed',
    });

    const wrongScopeRes = createJsonResponseRecorder();
    await accountGachaDataHandler(
      createRequest({
        url: `/api/account-gacha-data?mode=history&gameUid=game-1&serverScope=3&cursor=${cursor}`,
      }),
      wrongScopeRes
    );
    expect(wrongScopeRes.statusCode).toBe(400);
    expect(wrongScopeRes.body).toMatchObject({
      success: false,
      code: 'invalid_history_cursor',
    });

    const missingScopeRes = createJsonResponseRecorder();
    await accountGachaDataHandler(
      createRequest({
        url: '/api/account-gacha-data?mode=history&gameUid=game-1',
      }),
      missingScopeRes
    );
    expect(missingScopeRes.statusCode).toBe(400);
    expect(missingScopeRes.body).toMatchObject({
      success: false,
      code: 'history_scope_required',
    });
  });

  it('loads known history pages concurrently with an explicit column list', async () => {
    const totalRows = 1500;
    const pageSelections = [];
    let activePageRequests = 0;
    let maxActivePageRequests = 0;

    const client = {
      from: vi.fn(() => {
        const query = {
          selection: '',
          selectOptions: null,
          select(selection, options = null) {
            query.selection = selection;
            query.selectOptions = options;
            return query;
          },
          eq() {
            return query;
          },
          order() {
            return query;
          },
          range(from, to) {
            pageSelections.push(query.selection);
            activePageRequests += 1;
            maxActivePageRequests = Math.max(maxActivePageRequests, activePageRequests);

            return new Promise((resolve) => {
              setTimeout(() => {
                const rowCount = Math.max(0, Math.min(totalRows - from, to - from + 1));
                activePageRequests -= 1;
                resolve({
                  data: Array.from({ length: rowCount }, (_, index) => ({
                    record_id: String(from + index + 1),
                  })),
                  error: null,
                });
              }, 5);
            });
          },
          then(resolve, reject) {
            return Promise.resolve({
              data: null,
              count: query.selectOptions?.head ? totalRows : null,
              error: null,
            }).then(resolve, reject);
          },
        };
        return query;
      }),
    };

    const result = await __internal.loadAllHistoryForUser(client, 'user-1');

    expect(result).toMatchObject({
      truncated: false,
    });
    expect(result.rows).toHaveLength(totalRows);
    expect(maxActivePageRequests).toBe(2);
    expect(pageSelections).toHaveLength(2);
    expect(pageSelections.every((selection) => selection !== '*')).toBe(true);
    expect(pageSelections.every((selection) => selection.includes('edit_version'))).toBe(true);
  });

  it('loads current user history with the caller client when admin secrets are absent', async () => {
    const callerClient = createAdminClient();
    mocks.getSupabaseAdminClient.mockReturnValue(null);
    mocks.resolveAuthenticatedRequestUser.mockResolvedValue({
      ok: true,
      source: 'supabase',
      user: {
        id: 'user-1',
      },
      callerClient,
    });
    const req = createRequest({
      headers: { authorization: 'Bearer native-token' },
    });
    const res = createJsonResponseRecorder();

    await accountGachaDataHandler(req, res);

    expect(res.statusCode).toBe(200);
    expect(mocks.resolveAuthenticatedRequestUser).toHaveBeenCalledWith(req, {
      adminClient: null,
      touch: false,
    });
    expect(callerClient.from).toHaveBeenCalledWith('history');
    expect(res.body).toMatchObject({
      success: true,
      source: 'supabase',
      meta: {
        ownerId: 'user-1',
        count: 1,
        truncated: false,
      },
    });
  });

  it('builds a transient lightweight analysis with the caller client when admin secrets are absent', async () => {
    const callerClient = createAdminClient();
    mocks.getSupabaseAdminClient.mockReturnValue(null);
    mocks.resolveAuthenticatedRequestUser.mockResolvedValue({
      ok: true,
      source: 'supabase',
      user: {
        id: 'user-1',
      },
      callerClient,
    });
    const req = createRequest({
      url: '/api/account-gacha-data?mode=analysis',
      headers: { authorization: 'Bearer native-token' },
    });
    const res = createJsonResponseRecorder();

    await accountGachaDataHandler(req, res);

    expect(res.statusCode).toBe(200);
    expect(res.body).toMatchObject({
      success: true,
      mode: 'analysis',
      availability: 'ready',
      source: 'supabase',
      meta: {
        ownerId: 'user-1',
        rawIncluded: false,
        transient: true,
      },
      owner: {
        accounts: [expect.objectContaining({ gameUid: 'game-1' })],
      },
      warnings: [{ code: 'personal_analysis_transient_fallback' }],
    });
    expect(res.body).not.toHaveProperty('history');
  });

  it('reuses a transient analysis model for repeated reads by the same owner', async () => {
    const callerClient = createAdminClient();
    mocks.getSupabaseAdminClient.mockReturnValue(null);
    mocks.resolveAuthenticatedRequestUser.mockResolvedValue({
      ok: true,
      source: 'supabase',
      user: { id: 'user-1' },
      callerClient,
    });

    const firstResponse = createJsonResponseRecorder();
    await accountGachaDataHandler(
      createRequest({
        url: '/api/account-gacha-data?mode=analysis',
        headers: { authorization: 'Bearer native-token' },
      }),
      firstResponse
    );
    const firstHistoryReadCount = callerClient.__state.selectCalls.filter((call) => call.table === 'history').length;

    const secondResponse = createJsonResponseRecorder();
    await accountGachaDataHandler(
      createRequest({
        url: '/api/account-gacha-data?mode=analysis',
        headers: { authorization: 'Bearer native-token' },
      }),
      secondResponse
    );

    expect(firstHistoryReadCount).toBeGreaterThan(0);
    expect(callerClient.__state.selectCalls.filter((call) => call.table === 'history')).toHaveLength(
      firstHistoryReadCount
    );
    expect(firstResponse.body.meta.cacheHit).toBe(false);
    expect(secondResponse.body.meta.cacheHit).toBe(true);
  });

  it('returns current user seq keys for import dedupe', async () => {
    const adminClient = createAdminClient();
    mocks.getSupabaseAdminClient.mockReturnValue(adminClient);
    const req = createRequest({
      url: '/api/account-gacha-data?mode=seq-keys&gameUid=game-1',
    });
    const res = createJsonResponseRecorder();

    await accountGachaDataHandler(req, res);

    expect(res.statusCode).toBe(200);
    expect(res.body).toMatchObject({
      success: true,
      keys: [
        {
          seqId: '1',
          gameUid: 'game-1',
          poolId: 'special_official_001',
        },
      ],
      meta: {
        ownerId: 'user-1',
        count: 1,
        truncated: false,
      },
    });
  });

  it.each([['2099-01-01', 409], ['2026-01-01', 200]])('checks the canonical pool opening time %s before saving imported history', async (startTime, status) => {
    const adminClient = createAdminClient();
    adminClient.__state.poolRows = [{ pool_id: 'special_official_001', name: '目录卡池', start_time: startTime, end_time: '2099-02-01' }];
    mocks.getSupabaseAdminClient.mockReturnValue(adminClient);
    const res = createJsonResponseRecorder();
    await accountGachaDataHandler(createRequest({ method: 'POST', body: { history: [{
      id: '1002', poolId: 'official_pool_alias', character_id: 'char_alias', name: '弭弗', rarity: 6,
      seqId: '2', gameUid: 'game-1', start_time: '2020-01-01', timestamp: '2099-01-02T12:00:00Z',
    }] } }), res);
    expect(res.statusCode).toBe(status);
    if (status === 409) {
      expect(res.body.code).toBe('pool_not_open');
      expect(adminClient.__state.rpcCalls.some(call => call.functionName === 'save_file_history_rows')).toBe(false);
    } else expect(res.body.saved.history).toBe(1);
  });

  it('saves pools and history for the authenticated user, ignoring payload user ids', async () => {
    const adminClient = createAdminClient();
    mocks.getSupabaseAdminClient.mockReturnValue(adminClient);
    const req = createRequest({
      method: 'POST',
      body: {
        pools: [
          {
            id: 'official_pool_alias',
            user_id: 'attacker-user',
            name: '测试卡池',
            type: 'limited',
          },
        ],
        history: [
          {
            id: '1001',
            user_id: 'attacker-user',
            poolId: 'official_pool_alias',
            character_id: 'char_alias',
            name: '弭弗',
            rarity: 6,
            seqId: '1',
            gameUid: 'game-1',
            serverId: '2',
            region: 'international',
            timestamp: '2026-06-05T12:00:00.000Z',
          },
        ],
      },
    });
    const res = createJsonResponseRecorder();

    await accountGachaDataHandler(req, res);

    expect(res.statusCode).toBe(200);
    expect(res.body).toMatchObject({
      success: true,
      saved: {
        pools: 1,
        history: 1,
      },
    });

    const poolSave = adminClient.__state.rpcCalls.find(call => call.functionName === 'save_shared_pool_metadata');
    const historySave = adminClient.__state.rpcCalls.find(call => call.functionName === 'save_file_history_rows');
    expect(poolSave.params.p_user_id).toBe('user-1');
    expect(poolSave.params.p_rows[0]).toMatchObject({
      user_id: 'user-1',
      pool_id: 'special_official_001',
    });
    expect(historySave.params.p_user_id).toBe('user-1');
    expect(historySave.params.p_rows[0]).toMatchObject({
      user_id: 'user-1',
      pool_id: 'special_official_001',
      character_id: 'char_official_001',
      server_id: '2',
      region: 'intl',
    });
  });

  it('rejects pool type names submitted as globally visible pool ids', async () => {
    const adminClient = createAdminClient();
    mocks.getSupabaseAdminClient.mockReturnValue(adminClient);
    const req = createRequest({
      method: 'POST',
      body: {
        pools: [
          {
            id: 'limited_character',
            name: 'limited_character',
            type: 'limited',
          },
        ],
      },
    });
    const res = createJsonResponseRecorder();

    await accountGachaDataHandler(req, res);

    expect(res.statusCode).toBe(400);
    expect(res.body).toMatchObject({
      success: false,
      code: 'invalid_pool_type_id',
    });
    expect(adminClient.__state.upsertCalls.some((call) => call.table === 'pools')).toBe(false);
  });

  it('allows metadata updates to a shared pool through the catalog write RPC', async () => {
    const adminClient = createAdminClient();
    adminClient.__state.poolRows = [
      {
        pool_id: 'special_official_001',
        user_id: 'other-owner',
      },
    ];
    mocks.getSupabaseAdminClient.mockReturnValue(adminClient);
    const req = createRequest({
      method: 'POST',
      body: {
        pools: [
          {
            id: 'official_pool_alias',
            name: '公共卡池新名称',
            type: 'limited',
          },
        ],
      },
    });
    const res = createJsonResponseRecorder();

    await accountGachaDataHandler(req, res);

    expect(res.statusCode).toBe(200);
    expect(res.body).toMatchObject({
      success: true,
      saved: { pools: 1, history: 0 },
      skipped: { pools: 0, history: 0 },
    });
    expect(adminClient.rpc).toHaveBeenCalledWith('save_shared_pool_metadata', {
      p_user_id: 'user-1', p_rows: [expect.objectContaining({ pool_id: 'special_official_001', name: '公共卡池新名称' })],
    });
  });

  it('returns the database receipt without scanning account history', async () => {
    const adminClient = createAdminClient();
    adminClient.__state.historySaveReceipt = { inserted: 0, existing: 1, conflicts: 0 };
    adminClient.__state.dedupeRows = [
      {
        seq_id: '42',
        game_uid: 'game-1',
        pool_id: 'special_official_001',
        timestamp: '2026-06-05T12:00:00.000Z',
        character_name: '弭弗',
        item_name: '弭弗',
        character_id: 'char_official_001',
        rarity: 6,
        is_free: false,
      },
    ];
    mocks.getSupabaseAdminClient.mockReturnValue(adminClient);
    const req = createRequest({
      method: 'POST',
      body: {
        history: [
          {
            id: '2001',
            poolId: 'legacy_kwer_pool',
            name: '弭弗',
            rarity: 6,
            seqId: '42',
            gameUid: 'game-1',
            timestamp: '2026-06-05T12:00:00.000Z',
          },
        ],
      },
    });
    const res = createJsonResponseRecorder();

    await accountGachaDataHandler(req, res);

    expect(res.statusCode).toBe(200);
    expect(res.body).toMatchObject({
      success: true,
      saved: {
        pools: 0,
        history: 0,
      },
      skipped: {
        pools: 0,
        history: 1,
      },
    });
    expect(adminClient.__state.selectCalls.some(call => call.table === 'history')).toBe(false);
  });

  it('passes normalized UID and pool scope for existing records with legacy identities', async () => {
    const adminClient = createAdminClient();
    adminClient.__state.dedupeRows = [
      {
        seq_id: '42',
        game_uid: null,
        pool_id: 'legacy_kwer_pool',
        timestamp: '2026-06-05T12:00:00.000Z',
        character_name: '弭弗',
        item_name: '弭弗',
        character_id: null,
        rarity: 6,
        is_free: false,
      },
    ];
    mocks.getSupabaseAdminClient.mockReturnValue(adminClient);
    const req = createRequest({
      method: 'POST',
      body: {
        history: [
          {
            id: '2002',
            poolId: 'official_pool_alias',
            character_id: 'char_alias',
            name: '弭弗',
            rarity: 6,
            seqId: '42',
            gameUid: 'game-1',
            timestamp: '2026-06-05T12:00:00.000Z',
          },
        ],
      },
    });
    const res = createJsonResponseRecorder();

    await accountGachaDataHandler(req, res);

    expect(res.statusCode).toBe(200);
    expect(res.body).toMatchObject({
      success: true,
      saved: {
        pools: 0,
        history: 1,
      },
      skipped: {
        pools: 0,
        history: 0,
      },
    });
    expect(adminClient.rpc).toHaveBeenCalledWith('save_file_history_rows', expect.objectContaining({
      p_rows: [expect.objectContaining({ game_uid: 'game-1', pool_id: 'special_official_001', seq_id: '42' })],
    }));
  });

  it('keeps same-batch duplicate items when their seq ids differ', async () => {
    const adminClient = createAdminClient();
    mocks.getSupabaseAdminClient.mockReturnValue(adminClient);
    const req = createRequest({
      method: 'POST',
      body: {
        history: [
          {
            id: '3001',
            poolId: 'official_pool_alias',
            character_id: 'char_alias',
            name: '弭弗',
            rarity: 5,
            seqId: '4201',
            gameUid: 'game-1',
            timestamp: '2026-06-05T12:00:00.000Z',
          },
          {
            id: '3002',
            poolId: 'official_pool_alias',
            character_id: 'char_alias',
            name: '弭弗',
            rarity: 5,
            seqId: '4202',
            gameUid: 'game-1',
            timestamp: '2026-06-05T12:00:00.000Z',
          },
        ],
      },
    });
    const res = createJsonResponseRecorder();

    await accountGachaDataHandler(req, res);

    expect(res.statusCode).toBe(200);
    expect(res.body).toMatchObject({
      success: true,
      saved: {
        pools: 0,
        history: 2,
      },
      skipped: {
        pools: 0,
        history: 0,
      },
    });
    const { params } = adminClient.__state.rpcCalls.find(call => call.functionName === 'save_file_history_rows');
    expect(params.p_rows.map((row) => row.seq_id)).toEqual(['4201', '4202']);
  });

  it('resolves pool and character aliases through the authenticated endpoint', async () => {
    const adminClient = createAdminClient();
    mocks.getSupabaseAdminClient.mockReturnValue(adminClient);
    const req = createRequest({
      method: 'POST',
      body: {
        action: 'resolveAliases',
        poolIds: ['official_pool_alias'],
        characterIds: ['char_alias'],
      },
    });
    const res = createJsonResponseRecorder();

    await accountGachaDataHandler(req, res);

    expect(res.statusCode).toBe(200);
    expect(res.body).toEqual({
      success: true,
      poolAliases: {
        official_pool_alias: 'special_official_001',
      },
      characterAliases: {
        char_alias: 'char_official_001',
      },
    });
  });

  it('updates current user history server labels for a selected account', async () => {
    const adminClient = createAdminClient();
    adminClient.__state.historyRows = [
      {
        id: 101,
        record_id: 'record-1',
        user_id: 'user-1',
        game_uid: 'game-1',
        server_id: '1',
        region: 'cn',
      },
      {
        id: 102,
        record_id: 'record-2',
        user_id: 'user-1',
        game_uid: 'other-game',
        server_id: '1',
        region: 'cn',
      },
    ];
    mocks.getSupabaseAdminClient.mockReturnValue(adminClient);
    const req = createRequest({
      method: 'POST',
      body: {
        action: 'updateServerLabel',
        gameUid: 'game-1',
        accountKey: 'game-1::server:1',
        currentServerId: '1',
        currentRegion: 'cn',
        serverId: '2',
        region: 'intl',
      },
    });
    const res = createJsonResponseRecorder();

    await accountGachaDataHandler(req, res);

    expect(res.statusCode).toBe(200);
    expect(res.body).toMatchObject({
      success: true,
      updated: 1,
      serverId: '2',
      region: 'intl',
    });
    expect(adminClient.rpc).toHaveBeenCalledWith('update_history_server_label_atomic', {
      p_user_id: 'user-1', p_game_uid: 'game-1', p_source_scope: '1', p_source_region: 'cn',
      p_server_id: '2', p_region: 'intl', p_merge: false,
    });
  });

  it('deduplicates repeated history when merging split server labels', async () => {
    const adminClient = createAdminClient();
    adminClient.__state.serverLabelReceipt = { updated: 0, deletedDuplicates: 1 };
    adminClient.__state.historyRows = [
      {
        id: 201,
        record_id: 'record-1',
        user_id: 'user-1',
        game_uid: 'game-1',
        server_id: '2',
        region: 'intl',
        seq_id: '42',
        pool_id: 'limited',
        timestamp: '2026-06-05T12:00:00.000Z',
        character_name: '弭弗',
        item_name: null,
        character_id: 'char-1',
        rarity: 6,
        is_free: false,
      },
      {
        id: 202,
        record_id: 'record-2',
        user_id: 'user-1',
        game_uid: 'game-1',
        server_id: '3',
        region: 'intl',
        seq_id: '42',
        pool_id: 'limited',
        timestamp: '2026-06-05T12:00:00.000Z',
        character_name: '弭弗',
        item_name: null,
        character_id: 'char-1',
        rarity: 6,
        is_free: false,
      },
    ];
    mocks.getSupabaseAdminClient.mockReturnValue(adminClient);
    const req = createRequest({
      method: 'POST',
      body: {
        action: 'updateServerLabel',
        gameUid: 'game-1',
        currentServerId: '2',
        currentRegion: 'intl',
        serverId: '3',
        region: 'intl',
        mergeGameUid: true,
      },
    });
    const res = createJsonResponseRecorder();

    await accountGachaDataHandler(req, res);

    expect(res.statusCode).toBe(200);
    expect(res.body).toMatchObject({
      success: true,
      updated: 0,
      deletedDuplicates: 1,
      serverId: '3',
      region: 'intl',
      mergeGameUid: true,
    });
    expect(adminClient.rpc).toHaveBeenCalledWith('update_history_server_label_atomic', {
      p_user_id: 'user-1', p_game_uid: 'game-1', p_source_scope: '2', p_source_region: 'intl',
      p_server_id: '3', p_region: 'intl', p_merge: true,
    });
  });

  it('returns a large server-label update count from one transaction', async () => {
    const adminClient = createAdminClient();
    adminClient.__state.serverLabelReceipt = { updated: 205, deletedDuplicates: 0 };
    adminClient.__state.historyRows = Array.from({ length: 205 }, (_, index) => ({
      id: index + 1,
      record_id: `record-${index + 1}`,
      user_id: 'user-1',
      game_uid: 'game-1',
      server_id: '2',
      region: 'intl',
      seq_id: String(index + 1),
      pool_id: 'limited',
      timestamp: `2026-06-05T12:${String(index % 60).padStart(2, '0')}:00.000Z`,
      character_name: `item-${index + 1}`,
      rarity: 4,
      is_free: false,
    }));
    mocks.getSupabaseAdminClient.mockReturnValue(adminClient);
    const req = createRequest({
      method: 'POST',
      body: {
        action: 'updateServerLabel',
        gameUid: 'game-1',
        currentServerId: '2',
        currentRegion: 'intl',
        serverId: '3',
        region: 'intl',
        mergeGameUid: true,
      },
    });
    const res = createJsonResponseRecorder();

    await accountGachaDataHandler(req, res);

    expect(res.statusCode).toBe(200);
    expect(res.body).toMatchObject({
      success: true,
      updated: 205,
      deletedDuplicates: 0,
    });
    expect(adminClient.__state.rpcCalls.filter(call => call.functionName === 'update_history_server_label_atomic')).toHaveLength(1);
    expect(adminClient.__state.updateCalls).toEqual([]);
  });

  it('reports a database timeout during file staging without disclosing the stored payload', async () => {
    const rpc = vi.fn().mockResolvedValue({ error: { code: '57014', message: 'private fixture' } });
    mocks.getSupabaseAdminClient.mockReturnValue({ rpc });
    const req = createRequest({ method: 'POST', body: {
      action: 'stage', expectedOwnerId: 'user-1', uploadId: '00000000-0000-4000-8000-000000000001',
      part: 0, count: 1, payload: 'private fixture', total: 10, supplements: 0,
    } });
    req.url = '/api/account-gacha-data?mode=file-import';
    const res = createJsonResponseRecorder();
    await accountGachaDataHandler(req, res);
    expect(res.statusCode).toBe(503);
    expect(res.body.code).toBe('account_gacha_timeout');
    expect(JSON.stringify(res.body)).not.toContain('private fixture');
  });

  it.each(['all', 'pool', 'poolHistory'])('prevents clearing %s while the owner has a queued file', async action => {
    const query = { select: vi.fn().mockReturnThis(), eq: vi.fn().mockReturnThis(), in: vi.fn().mockReturnThis(),
      limit: vi.fn().mockResolvedValue({ data: [{ state: 'queued' }] }) };
    const from = vi.fn(() => query);
    mocks.getSupabaseAdminClient.mockReturnValue({ from });
    const res = createJsonResponseRecorder();
    await accountGachaDataHandler(createRequest({ method: 'DELETE', body: { action, poolId: 'p' } }), res);
    expect(res.statusCode).toBe(409);
    expect(res.body.code).toBe('import_in_progress');
    expect(query.eq).toHaveBeenCalledWith('user_id', 'user-1');
    expect(from).not.toHaveBeenCalledWith('history');
  });

  it('deletes only authenticated user records by record id', async () => {
    const adminClient = createAdminClient();
    mocks.getSupabaseAdminClient.mockReturnValue(adminClient);
    const req = createRequest({
      method: 'DELETE',
      body: {
        action: 'records',
        recordIds: ['1', '2', '2', 'bad'],
      },
    });
    const res = createJsonResponseRecorder();

    await accountGachaDataHandler(req, res);

    expect(res.statusCode).toBe(200);
    expect(res.body).toMatchObject({
      success: true,
      deleted: {
        history: 3,
        pools: 0,
      },
    });
    expect(adminClient.__state.rpcCalls).toEqual([
      {
        functionName: 'delete_history_records_controlled',
        params: {
          p_user_id: 'user-1',
          p_record_ids: ['1', '2', 'bad'],
          p_reason: '用户批量删除记录',
        },
      },
    ]);
  });

  it('rejects legacy batch deletion when a record id spans multiple account scopes', async () => {
    const adminClient = createAdminClient();
    adminClient.rpc.mockResolvedValueOnce({
      data: null,
      error: {
        code: '21000',
        message: 'ambiguous_history_record_id',
      },
    });
    mocks.getSupabaseAdminClient.mockReturnValue(adminClient);
    const req = createRequest({
      method: 'DELETE',
      body: {
        action: 'records',
        recordIds: ['shared-record-id'],
      },
    });
    const res = createJsonResponseRecorder();

    await accountGachaDataHandler(req, res);

    expect(res.statusCode).toBe(409);
    expect(res.body).toEqual({
      success: false,
      error: '所选记录 ID 跨多个游戏账号重复，请刷新页面后按完整记录重新删除',
      code: 'ambiguous_history_record_id',
    });
  });

  it('rejects unauthenticated requests without returning private rows', async () => {
    mocks.resolveAuthenticatedRequestUser.mockResolvedValue({
      ok: false,
      status: 401,
      error: 'Missing access token',
      code: 'missing_access_token',
    });

    const req = createRequest({ headers: {} });
    const res = createJsonResponseRecorder();

    await accountGachaDataHandler(req, res);

    expect(res.statusCode).toBe(401);
    expect(res.body).toEqual({
      success: false,
      error: 'Missing access token',
      code: 'missing_access_token',
    });
  });
});
