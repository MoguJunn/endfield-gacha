export const FILE_IMPORT_BATCH_SIZE = 100;
export const FILE_IMPORT_PART_BYTES = 1024 * 1024;
export const FILE_IMPORT_MAX_PARTS = 128;
export const FILE_IMPORT_MAX_BYTES = 64 * FILE_IMPORT_PART_BYTES;
export const FILE_IMPORT_MAX_ROWS = 100000;
export const FILE_IMPORT_MAX_SUPPLEMENTS = 10000;
export const isActiveFileImport = (state) => ['uploading', 'queued', 'running', 'retry'].includes(state);

// Preserve the order inside a priority class. Exact sequences must precede weak
// identities even when they came from different parts of a file.
function rank(row) {
  const sequence = String(row.seqId ?? row.seq_id ?? '').trim();
  if (sequence && !/^(endgacha|xlsx):/.test(sequence)) return 0;
  return (row.importFreeStatusKnown ?? row.import_free_status_known) === false ? 2 : 1;
}

export function orderFileHistory(history) {
  return [...history].sort((left, right) => rank(left) - rank(right));
}

// Store the confirmed data only. No source file, session, diagnostics, user ID,
// account credentials, or duplicate camelCase / snake_case properties.
const historyKeys = [
  'id',
  'poolId',
  'poolVersion',
  'rarity',
  'name',
  'character_id',
  'character_name',
  'isStandard',
  'specialType',
  'batchId',
  'seqId',
  'pity',
  'isNew',
  'isFree',
  'isInfoBook',
  'timestamp',
  'gameUid',
  'serverId',
  'serverScope',
  'nickName',
  'region',
  'targetStatusExplicit',
  'importFreeStatusKnown',
];

export function encodeFileImport(data) {
  const entries = data.workbenchEntries || [];
  if (data.history.length > FILE_IMPORT_MAX_ROWS || entries.length > FILE_IMPORT_MAX_SUPPLEMENTS) return null;
  const withoutOwner = ({ user_id: _owner, ...fields }) => fields;
  const text = JSON.stringify({
    version: 1,
    sourceFormatId: data.sourceFormatId,
    pools: data.pools.map(withoutOwner),
    history: data.history.map((row) =>
      Object.fromEntries(historyKeys.filter((k) => row[k] != null).map((k) => [k, row[k]]))
    ),
    workbenchEntries: entries.map(withoutOwner),
    accounts: entries.length ? (data.accounts || []).map(({ gameUid, serverId }) => ({ gameUid, serverId })) : [],
    unresolvedRecords: entries.length
      ? data.unresolvedRecords?.map(({ poolId, seqId }) => ({ poolId, seqId }))
      : undefined,
  });
  const encoder = new TextEncoder();
  const parts = [];
  let bytes = 0;
  for (let start = 0; start < text.length; ) {
    let end = Math.min(start + FILE_IMPORT_PART_BYTES, text.length);
    let size;
    do {
      if (/[\uD800-\uDBFF]/u.test(text[end - 1])) end--;
      size = encoder.encode(text.slice(start, end)).length;
      if (size > FILE_IMPORT_PART_BYTES) end = start + Math.floor((end - start) / 2);
    } while (size > FILE_IMPORT_PART_BYTES);
    bytes += size;
    if (bytes > FILE_IMPORT_MAX_BYTES || parts.length >= FILE_IMPORT_MAX_PARTS) return null;
    parts.push(text.slice(start, end));
    start = end;
  }
  return parts;
}
