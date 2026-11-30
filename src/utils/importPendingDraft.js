const DRAFT_STORAGE_KEY = 'endfield_pending_import_draft_v1';
const DRAFT_VERSION = 1;
const DEFAULT_TTL_MS = 30 * 60 * 1000;
const TAB_KEY = 'endfield_import_tab';
let draftDatabase;
let draftTab;

function openDraftDatabase() {
  if (draftDatabase) return draftDatabase;
  draftDatabase = new Promise((resolve, reject) => {
    const request = globalThis.indexedDB.open('endfield-import-drafts', 1);
    request.onupgradeneeded = () => request.result.createObjectStore('drafts');
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  }).catch(error => {
    draftDatabase = null;
    throw error;
  });
  return draftDatabase;
}

async function withDraftStore(mode, operation) {
  const db = await openDraftDatabase();
  return new Promise((resolve, reject) => {
    const transaction = db.transaction('drafts', mode);
    const request = operation(transaction.objectStore('drafts'));
    transaction.oncomplete = () => resolve(request?.result);
    transaction.onabort = () => reject(transaction.error || new Error('导入草稿存储失败'));
  });
}

function claimDraftTab(id) {
  return new Promise((resolve, reject) => {
    navigator.locks.request(`endfield-import-tab:${id}`, { ifAvailable: true }, lock => {
      resolve(Boolean(lock));
      if (lock) return new Promise(release => window.addEventListener('pagehide', release, { once: true }));
    }).catch(reject);
  });
}

async function getDraftKey(ownerId) {
  draftTab ??= (async () => {
    let tabId = sessionStorage.getItem(TAB_KEY) || crypto.randomUUID();
    if (navigator.locks && !await claimDraftTab(tabId)) {
      tabId = crypto.randomUUID();
      await claimDraftTab(tabId);
    }
    sessionStorage.setItem(TAB_KEY, tabId);
    return tabId;
  })().catch(error => {
    draftTab = null;
    throw error;
  });
  return JSON.stringify([await draftTab, ownerId]);
}

export async function readOwnedImportDraft(ownerId) {
  const key = await getDraftKey(ownerId);
  return withDraftStore('readwrite', store => {
    const draft = store.get(key);
    const progress = store.get(`${key}:progress`);
    draft.onsuccess = () => {
      if (!draft.result || Date.now() < draft.result.expiresAt) return;
      store.delete(key);
      store.delete(`${key}:progress`);
    };
    return { get result() {
      const entry = draft.result;
      if (!entry || entry.ownerId !== ownerId || Date.now() >= entry.expiresAt) return null;
      const savedProgress = progress.result;
      const restoredProgress = savedProgress && Object.hasOwn(savedProgress, 'progress') ? savedProgress.progress : savedProgress;
      return {
        ...entry.preview,
        progress: restoredProgress ? { ...restoredProgress, phase: 'failed' } : null,
        accountOverride: savedProgress?.accountOverride ?? null,
        restoredFromDraft: true,
      };
    } };
  });
}

export async function writeOwnedImportDraft(ownerId, pendingImport, { progressOnly = false } = {}) {
  const key = await getDraftKey(ownerId);
  if (!pendingImport) {
    return withDraftStore('readwrite', store => {
      store.delete(`${key}:progress`);
      return store.delete(key);
    });
  }
  const { progress, accountOverride, restoredFromDraft: _restored, ...preview } = pendingImport;
  const expiresAt = Date.parse(preview.createdAt) + DEFAULT_TTL_MS;
  return withDraftStore('readwrite', store => {
    if (!progressOnly) store.put({ ownerId, preview, expiresAt }, key);
    return store.put({ progress: progress || null, accountOverride: accountOverride || null }, `${key}:progress`);
  });
}

function getSessionStorage() {
  if (typeof window === 'undefined' || !window.sessionStorage) {
    return null;
  }
  return window.sessionStorage;
}

function toTimestamp(value, fallback = Date.now()) {
  const parsed = typeof value === 'number' ? value : Date.parse(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function normalizePendingImport(pendingImport) {
  if (!pendingImport?.data || typeof pendingImport.data !== 'object') {
    return null;
  }

  return {
    data: pendingImport.data,
    willSyncToCloud: pendingImport.willSyncToCloud === true,
    stats: pendingImport.stats || null,
    sourceFile: pendingImport.sourceFile || null,
    createdAt: pendingImport.createdAt || new Date().toISOString(),
  };
}

export function buildPendingImportDraft(pendingImport, options = {}) {
  const now = toTimestamp(options.now);
  const normalized = normalizePendingImport(pendingImport);
  if (!normalized) {
    return null;
  }

  return {
    version: DRAFT_VERSION,
    savedAt: new Date(now).toISOString(),
    expiresAt: new Date(now + (options.ttlMs || DEFAULT_TTL_MS)).toISOString(),
    pendingImport: normalized,
  };
}

export function savePendingImportDraft(pendingImport, options = {}) {
  const storage = options.storage || getSessionStorage();
  if (!storage) {
    return { saved: false, reason: 'storage_unavailable' };
  }

  const draft = buildPendingImportDraft(pendingImport, options);
  if (!draft) {
    return { saved: false, reason: 'invalid_pending_import' };
  }

  try {
    storage.setItem(DRAFT_STORAGE_KEY, JSON.stringify(draft));
    return {
      saved: true,
      key: DRAFT_STORAGE_KEY,
      expiresAt: draft.expiresAt,
    };
  } catch (error) {
    return {
      saved: false,
      reason: 'storage_write_failed',
      error,
    };
  }
}

export function clearPendingImportDraft(options = {}) {
  const storage = options.storage || getSessionStorage();
  if (!storage) {
    return false;
  }

  try {
    storage.removeItem(DRAFT_STORAGE_KEY);
    return true;
  } catch {
    return false;
  }
}

export function loadPendingImportDraft(options = {}) {
  const storage = options.storage || getSessionStorage();
  if (!storage) {
    return { pendingImport: null, reason: 'storage_unavailable' };
  }

  let raw = null;
  try {
    raw = storage.getItem(DRAFT_STORAGE_KEY);
  } catch (error) {
    return { pendingImport: null, reason: 'storage_read_failed', error };
  }

  if (!raw) {
    return { pendingImport: null, reason: 'missing' };
  }

  let draft = null;
  try {
    draft = JSON.parse(raw);
  } catch (error) {
    clearPendingImportDraft({ storage });
    return { pendingImport: null, reason: 'invalid_json', error };
  }

  if (draft?.version !== DRAFT_VERSION || !draft?.pendingImport?.data) {
    clearPendingImportDraft({ storage });
    return { pendingImport: null, reason: 'invalid_shape' };
  }

  const now = toTimestamp(options.now);
  const expiresAt = toTimestamp(draft.expiresAt, 0);
  if (expiresAt <= now) {
    clearPendingImportDraft({ storage });
    return {
      pendingImport: null,
      expired: true,
      reason: 'expired',
      expiresAt: draft.expiresAt,
    };
  }

  return {
    pendingImport: {
      ...draft.pendingImport,
      restoredFromDraft: true,
      draftSavedAt: draft.savedAt,
      draftExpiresAt: draft.expiresAt,
    },
    reason: 'restored',
    savedAt: draft.savedAt,
    expiresAt: draft.expiresAt,
  };
}

export {
  DRAFT_STORAGE_KEY,
  DRAFT_VERSION,
  DEFAULT_TTL_MS,
};
