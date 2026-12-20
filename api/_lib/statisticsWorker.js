import { randomUUID } from 'node:crypto';
import { setImmediate as nextTurn } from 'node:timers/promises';
import { readStatisticsPreviewDataset, readStatisticsScopeAggregate, statisticsDatasetCoversScope } from './statisticsScopeAggregate.js';
import { STATISTICS_SNAPSHOT_VERSION } from '../../shared/statisticsRefreshPolicy.js';
import { buildPersonalStatisticsSnapshot } from './personalStatisticsSnapshot.js';

const DEFER_CHANGED_SCOPE = Symbol('defer-changed-statistics-scope');

async function rpc(db, name, params, signal) {
  const query = db.rpc(name, params);
  const { data, error, status } = await (signal ? query.abortSignal(signal) : query);
  if (error) throw Object.assign(error, { status: status ?? error.status });
  return data;
}

// Synchronous aggregation can outlive an idle HTTP connection. Let Node
// process pending socket closures before posting the already computed result.
// A lost reply is safe to replay once: the same lease can only publish once.
async function publishSnapshot(db, params, onProgress) {
  await nextTurn();
  await nextTurn();
  try {
    return await rpc(db, 'publish_statistics_snapshot', params);
  } catch (error) {
    if (!(error?.status === 0 || ['ECONNRESET', 'EPIPE', 'UND_ERR_SOCKET'].includes(error?.cause?.code))) throw error;
    onProgress({ phase: 'publish-retry', code: 'connection_lost' });
    await nextTurn();
    return rpc(db, 'publish_statistics_snapshot', params);
  }
}

export async function runStatisticsWorker(db, { maxJobs = 8, timeBudgetMs = 240000, now = Date.now,
  aggregate = null, groupAggregate = null, personal = buildPersonalStatisticsSnapshot,
  datasetLoader = readStatisticsPreviewDataset, scopeAggregate = readStatisticsScopeAggregate,
  snapshotVersion = STATISTICS_SNAPSHOT_VERSION,
  shouldYield = async () => false,
  onProgress = () => {} } = {}) {
  const started = now();
  const results = [];
  const blockCache = new Map();
  let shared = null;
  let reading = false;
  let nextPriorityCheck = 0;
  let failurePhase = 'compute';
  const yieldToPersonal = async (force = false) => {
    if (!force && now() < nextPriorityCheck) return;
    nextPriorityCheck = now() + 10000;
    if (await shouldYield()) {
      throw Object.assign(new Error('Personal analysis has priority'), { code: 'statistics_personal_priority' });
    }
  };
  const computePublicScope = async (job, signal, lease) => {
    if (shared && !statisticsDatasetCoversScope(shared.dataset, job.scopeKey)) {
      // A weapon-only read must never be reused for character context or a
      // different weapon pool. Release the old rows before loading that scope.
      shared = null;
    }
    if (!shared) {
      // Capture BEFORE reading history. A later claim may reuse the rows only
      // if its revision matches; publishing still checks the current revision.
      reading = true;
      failurePhase = 'shared-revisions';
      const revisions = await rpc(db, 'read_statistics_job_revisions', {}, signal);
      if (!revisions || typeof revisions !== 'object' || Array.isArray(revisions)) throw new Error('Statistics revisions unavailable');
      failurePhase = 'shared-history';
      const dataset = await datasetLoader(db, { signal, scope: job.scopeKey, beforeRead: yieldToPersonal,
        blockCache: job.dependency === 'characters' ? blockCache : null,
        onProgress: progress => { failurePhase = progress.phase; onProgress(progress); } });
      reading = false;
      if (job.dependency === 'characters') await rpc(db, 'note_statistics_read', {
        p_dependency: 'characters', p_success: true, p_scope: job.scopeKey, p_lease: lease,
      });
      onProgress({ phase: 'shared-history-ready', rows: dataset.history.length, elapsedMs: now() - started });
      shared = { revisions, dataset };
    }
    if (String(shared.revisions[job.scopeKey]) !== String(job.revision)) return DEFER_CHANGED_SCOPE;
    failurePhase = 'scope-compute';
    return scopeAggregate(db, job.scopeKey, { signal, dataset: shared.dataset });
  };
  for (let index = 0; index < maxJobs && now() - started < timeBudgetMs; index++) {
    if (await shouldYield()) {
      onProgress({ phase: 'yielded-to-personal', elapsedMs: now() - started });
      break;
    }
    if (index === 0) {
      await rpc(db, 'run_statistics_worker_maintenance', {});
    }
    const lease = randomUUID();
    const job = await rpc(db, 'claim_statistics_job', { p_lease: lease });
    if (!job) break;
    const jobStarted = now();
    reading = false;
    failurePhase = 'compute';
    try {
      const params = { p_scope: job.scopeKey, p_revision: job.revision, p_lease: lease, p_schema: snapshotVersion };
      let published;
      if (job.scopeKey.startsWith('pool:') || job.scopeKey.startsWith('owner:') || job.scopeKey.startsWith('group:')) {
        // Character scopes can share a complete multi-period context. Their
        // first legacy preparation can exceed three minutes on the shared
        // host. The prepared account contributions are then reused by later
        // scopes. Weapon and personal jobs keep the normal three-minute limit.
        const signal = AbortSignal.timeout(job.dependency === 'characters' ? 420000 : 180000);
        const payload = job.scopeKey.startsWith('pool:')
          ? await (aggregate ? aggregate(db, job.scopeKey.slice(5), { signal }) : computePublicScope(job, signal, lease))
          : job.scopeKey.startsWith('group:') ? await (groupAggregate ? groupAggregate(db, job.scopeKey.slice(6), { signal }) : computePublicScope(job, signal, lease))
            : await personal(db, job.scopeKey.slice(6), { signal });
        if (payload === DEFER_CHANGED_SCOPE) {
          failurePhase = 'publish-conflict';
          // Submit the captured revision through the existing conflict path.
          // It cannot match this claim, so no payload is written; the lease is
          // released and the database schedules its normal refresh cadence.
          published = await rpc(db, 'publish_statistics_snapshot', {
            ...params, p_revision: shared.revisions[job.scopeKey] ?? -1, p_payload: null,
          });
        } else {
          if (!payload) throw new Error('Empty statistics result');
          failurePhase = 'publish';
          published = await publishSnapshot(db, { ...params, p_payload: payload }, onProgress);
        }
      } else {
        failurePhase = 'legacy-compute';
        published = await rpc(db, 'compute_and_publish_legacy_statistics', params);
      }
      results.push({ scope: job.scopeKey.startsWith('owner:') ? 'personal' : job.scopeKey, status: published ? 'published' : 'changed-during-calculation' });
    } catch (error) {
      if (error?.code === 'statistics_personal_priority') {
        await rpc(db, 'defer_statistics_job', { p_scope: job.scopeKey, p_lease: lease });
        results.push({ scope: job.scopeKey.startsWith('owner:') ? 'personal' : job.scopeKey, status: 'yielded-to-personal' });
        onProgress({ phase: 'yielded-to-personal', elapsedMs: now() - started });
        break;
      }
      if (error?.code === 'PT409') {
        await rpc(db, 'defer_statistics_job', { p_scope: job.scopeKey, p_lease: lease });
        results.push({ scope: job.scopeKey.startsWith('owner:') ? 'personal' : job.scopeKey, status: 'changed-during-calculation' });
        continue;
      }
      if (reading && job.dependency === 'characters') {
        await rpc(db, 'note_statistics_read', { p_dependency: 'characters', p_success: false, p_scope: job.scopeKey, p_lease: lease });
        blockCache.clear();
      }
      await rpc(db, 'fail_statistics_job', { p_scope: job.scopeKey, p_lease: lease });
      // Log only a controlled phase and SQLSTATE; messages may contain payloads.
      const code = /^(?:[0-9A-Z]{5}|PGRST\d{3})$/.test(String(error?.code || '')) ? error.code
        : error?.name === 'TimeoutError' || error?.name === 'AbortError' ? 'read_deadline'
          : error?.status === 0 ? 'connection_lost' : 'statistics_job_failed';
      const httpStatus = Number.isInteger(error?.status) ? { httpStatus: error.status } : {};
      results.push({ scope: job.scopeKey.startsWith('owner:') ? 'personal' : job.scopeKey, status: 'failed', failurePhase, code, ...httpStatus });
    }
    onProgress({ phase: 'job-finished', ...results.at(-1), elapsedMs: now() - started,
      jobMs: now() - jobStarted, previousFailures: job.failures || 0 });
  }
  return results;
}
