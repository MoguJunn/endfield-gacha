import { getHistoryImportDedupKey } from './dataImport.js';
import { normalizeGameAccountServerId } from './gameAccountMetadata.js';

const text = value => String(value ?? '').trim();
const kwer = row => [row.record_id, row.id, row.seq_id, row.seqId, row.batch_id, row.batchId]
  .some(value => text(value).startsWith('endgacha:'));
const sequence = row => text(row.seqId ?? row.seq_id);
const weakSequence = row => !sequence(row) || /^(endgacha|xlsx):/.test(sequence(row));
const freeKnown = row => (row.importFreeStatusKnown ?? row.import_free_status_known) !== false;
const isFree = row => Boolean(row.isFree ?? row.is_free);
const specialType = row => text(row.specialType || row.special_type);
const specialKnown = row => !kwer(row) || Boolean(specialType(row));
const infoBook = row => Boolean(row.isInfoBook ?? row.is_info_book);
const itemName = row => text(row.character_name || row.name || row.item_name);
const itemId = row => text(row.character_id || row.characterId || row.item_id || row.itemId);

function sameItem(left, right) {
  const leftId = itemId(left), rightId = itemId(right);
  if (leftId && rightId) return leftId === rightId;
  return Boolean(itemName(left)) && itemName(left) === itemName(right);
}

function compatibleAttributes(left, right) {
  if ((specialType(left) === 'gift') !== (specialType(right) === 'gift') || infoBook(left) !== infoBook(right)) return false;
  if (freeKnown(left) && freeKnown(right) && isFree(left) !== isFree(right)) return false;
  return !specialKnown(left) || !specialKnown(right) || specialType(left) === specialType(right);
}

function exactContentAgrees(left, right) {
  const timestamp = row => Number.isFinite(Date.parse(row.timestamp)) ? Date.parse(row.timestamp) : text(row.timestamp);
  const comparableItems = (itemId(left) && itemId(right)) || (itemName(left) && itemName(right));
  return timestamp(left) === timestamp(right) && Number(left.rarity) === Number(right.rarity)
    && (!comparableItems || sameItem(left, right)) && compatibleAttributes(left, right);
}

/** Match each existing pull at most once. Batch content is needed when TXT has
 * no source seq, and must keep repeated items inside the same ten-pull. */
export function mergeImportedHistory(records = [], existing = [], pools = []) {
  const poolNames = new Map(pools.map(pool => [text(pool.pool_id || pool.id), text(pool.name)]));
  const canonicalPools = new Map();
  for (const pool of pools) {
    const id = text(pool.pool_id || pool.id), name = text(pool.name);
    if (id.startsWith('endgacha_kwer_') || !name) continue;
    if (!canonicalPools.has(name)) canonicalPools.set(name, new Set());
    canonicalPools.get(name).add(id);
  }
  const canonical = row => {
    const id = text(row.poolId || row.pool_id);
    const candidates = canonicalPools.get(poolNames.get(id));
    const pool = id.startsWith('endgacha_kwer_') && candidates?.size === 1 ? [...candidates][0] : id;
    const serverScope = text(row.serverScope || row.server_scope) || normalizeGameAccountServerId(row) || 'legacy';
    return { ...row, poolId: pool, pool_id: pool, serverScope, server_scope: serverScope };
  };
  const points = existing.map(canonical);
  const exact = new Map(), batches = new Map();
  const batchKey = row => {
    const time = Date.parse(row.timestamp);
    if (!Number.isFinite(time)) return null;
    const region = row.serverScope === 'legacy' ? text(row.region) : '';
    return JSON.stringify([text(row.gameUid || row.game_uid), row.serverScope, region, row.poolId, time, Number(row.rarity)]);
  };
  const index = (map, key, i) => {
    if (!key) return;
    if (!map.has(key)) map.set(key, []);
    map.get(key).push(i);
  };
  points.forEach((row, i) => { index(exact, getHistoryImportDedupKey(row), i); index(batches, batchKey(row), i); });
  const merged = [...existing];
  const used = new Set(), seenKeys = new Map(), unmatched = [], added = new Set();
  let conflicts = 0;
  function accept(index, row) {
    used.add(index);
    const saved = merged[index];
    const updates = {};
    if (weakSequence(saved) && sequence(row) && sequence(row) !== sequence(saved)) {
      updates.seqId = updates.seq_id = sequence(row);
    }
    if (!freeKnown(saved) && freeKnown(row)) {
      updates.isFree = updates.is_free = isFree(row);
      updates.importFreeStatusKnown = updates.import_free_status_known = true;
    }
    if (!specialKnown(saved) && specialType(row)) updates.specialType = updates.special_type = specialType(row);
    if (Object.keys(updates).length) merged[index] = { ...saved, ...updates };
  }

  // Reserve official sequences and scoped source IDs before matching by content.
  records.forEach((raw, recordIndex) => {
    const row = canonical(raw);
    const exactKey = getHistoryImportDedupKey(row);
    if (exactKey && seenKeys.has(exactKey)) {
      if (!exactContentAgrees(row, seenKeys.get(exactKey))) conflicts++;
      return;
    }
    if (exactKey) seenKeys.set(exactKey, row);
    const stableIdentity = !weakSequence(row) || !sequence(row);
    const match = stableIdentity ? (exact.get(exactKey) || []).find(i => !used.has(i)) : undefined;
    if (match == null) unmatched.push({ row, recordIndex });
    else if (exactContentAgrees(row, points[match])) accept(match, row);
    else {
      used.add(match);
      conflicts++;
    }
  });
  // Match explicit attributes first; an omitted TXT flag must not consume the
  // only free/paid result needed by another, more complete source entry.
  const specificity = row => Number(freeKnown(row)) + Number(specialKnown(row));
  unmatched.sort((a, b) => specificity(b.row) - specificity(a.row));
  const needsContentMatch = unmatched.filter(({ row }) => {
    const key = batchKey(row);
    const exactMatch = (exact.get(getHistoryImportDedupKey(row)) || []).find(i => !used.has(i)
      && key === batchKey(points[i])
      && sameItem(row, points[i])
      && compatibleAttributes(row, points[i]));
    if (exactMatch == null) return true;
    accept(exactMatch, row);
    return false;
  });
  for (const { row, recordIndex } of needsContentMatch) {
    const key = batchKey(row);
    const weak = weakSequence(row);
    const match = (batches.get(key) || []).find(i => !used.has(i)
      && (weak !== weakSequence(points[i]) || (weak && kwer(row) && kwer(points[i])))
      && specialType(row) !== 'gift' && sameItem(row, points[i]) && compatibleAttributes(row, points[i]));
    if (match != null) accept(match, row);
    else added.add(recordIndex);
  }

  // Older positional TXT identifiers may have moved to their matching items.
  // A synthetic key still occupied by another item needs review before saving.
  const occupiedKeys = new Set(merged.map(row => getHistoryImportDedupKey(canonical(row))));
  const additions = records.filter((record, i) => {
    if (!added.has(i)) return false;
    const key = getHistoryImportDedupKey(canonical(record));
    if (key && occupiedKeys.has(key)) {
      conflicts++;
      return false;
    }
    return true;
  });
  return { history: [...merged, ...additions], added: additions, existingCount: records.length - additions.length - conflicts, conflicts };
}

export function filterImportedHistory(records, existing, pools) {
  return mergeImportedHistory(records, existing, pools).added;
}
