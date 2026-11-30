import { normalizeGameAccountRegion, normalizeGameAccountServerId } from './gameAccountMetadata.js';
import { getAkegfAccountScope } from './akegfFormat.js';
import { EXTRA_POOL_SUBTYPES, getCanonicalExtraPoolSubtype } from '../../shared/extraPoolSubtype.js';

const text = value => typeof value === 'string' && /\S/.test(value);
const timestamp = value => Number.isInteger(value) && value >= 1e12 && value < 1e13;
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const boolean = value => typeof value === 'boolean';
const provider = value => typeof value === 'string' && /^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$(?![\s\S])/.test(value);
const signature = value => typeof value === 'string' && /^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]\.(?:[A-Za-z0-9_-]{341}[AQgw]|[A-Za-z0-9_-]{512}|[A-Za-z0-9_-]{682}[AEIMQUYcgkosw048])$(?![\s\S])/.test(value);
const infoFields = { version: value => value === 'v1.1' || value === 'v1.2', export_app: text,
  export_app_version: text, export_timestamp: timestamp };
const accountFields = { uid: text, region: value => value === 'cn' || value === 'global', server_id: text,
  account_uid: text, lang: text, list: Array.isArray };
const pullFields = {
  kind: text, record_type: value => value === 'char' || value === 'weapon', seq_id: text, pool_id: text,
  item_id: text, gacha_ts: timestamp, rarity: value => Number.isInteger(value) && value >= 1 && value <= 99,
  pool_name: text, item_name: text, pool_type: text, weapon_type: text, is_new: boolean, is_free: boolean,
  name_text: text, seq_id_source: value => value === 'batch_end', gift_reward_label: text,
};

function invalid(path, reason, english) {
  const messages = {
    field: english ? 'unknown field or invalid value' : '未知字段或字段值不符合规范',
    missing: english ? 'missing required field' : '缺少必填字段',
    duplicate: english ? 'duplicate account group or record sequence' : '角色分组或分类流水重复',
  };
  throw new Error(`AKEGF ${path || '/'} · ${messages[reason]}`);
}

function checkObject(value, fields, required, path, english) {
  if (!object(value)) invalid(path, 'field', english);
  for (const [key, entry] of Object.entries(value)) {
    if (!Object.hasOwn(fields, key) || !fields[key](entry)) invalid(`${path}/${key}`, 'field', english);
  }
  for (const key of required) {
    if (!Object.hasOwn(value, key)) invalid(`${path}/${key}`, 'missing', english);
  }
}

export function validateAkegfArchive(archive, { english = false } = {}) {
  checkObject(archive, { info: object, endfield: value => Array.isArray(value) && value.length > 0 }, ['info', 'endfield'], '', english);
  const signed = archive.info.version === 'v1.2';
  checkObject(archive.info, signed ? { ...infoFields, export_provider: provider, rsa_signature: signature } : infoFields,
    signed ? ['version', 'export_provider', 'rsa_signature'] : ['version'], '/info', english);
  const accounts = new Set();
  archive.endfield.forEach((account, index) => {
    const path = `/endfield/${index}`;
    checkObject(account, accountFields, ['uid', 'list'], path, english);
    if (account.region === 'global' && !account.server_id) invalid(`${path}/server_id`, 'missing', english);
    const scope = JSON.stringify(getAkegfAccountScope(account));
    if (accounts.has(scope)) invalid(path, 'duplicate', english);
    accounts.add(scope);
    const sequences = new Set();
    account.list.forEach((pull, index) => {
      const recordPath = `${path}/list/${index}`;
      const required = pull?.kind === 'draw' ? ['kind', 'pool_id', 'item_name', 'rarity', 'gacha_ts'] : ['kind'];
      if (pull?.seq_id_source === 'batch_end') required.push('seq_id');
      checkObject(pull, pullFields, required, recordPath, english);
      if (pull.record_type === 'weapon' && Object.hasOwn(pull, 'is_free')) invalid(`${recordPath}/is_free`, 'field', english);
      if (pull.record_type === 'char' && Object.hasOwn(pull, 'weapon_type')) invalid(`${recordPath}/weapon_type`, 'field', english);
      if (pull.record_type && pull.seq_id) {
        const sequence = JSON.stringify([pull.record_type, pull.seq_id]);
        if (sequences.has(sequence)) invalid(`${recordPath}/seq_id`, 'duplicate', english);
        sequences.add(sequence);
      }
    });
  });
  return archive;
}

const present = fields => Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined));
const readable = value => text(value) ? value : undefined;

function toAkegfPull(row, pool) {
  const poolId = row.poolId || row.pool_id;
  const itemId = row.character_id || row.characterId || row.item_id || row.itemId;
  const poolType = pool?.type;
  const explicitType = row.record_type ?? row.recordType;
  let recordType;
  if (explicitType === 'char' || explicitType === 'weapon') recordType = explicitType;
  else if (row.weapon_type || row.weaponType || String(itemId ?? '').startsWith('wpn_') || /^(?:weapon|wepon|reclaim_|rerun_wpn_)/i.test(poolId || '')
    || poolType === 'weapon' || poolType === 'limited_weapon'
    || getCanonicalExtraPoolSubtype(pool) === EXTRA_POOL_SUBTYPES.RECONSTRUCTION_CLAIM) recordType = 'weapon';
  else if (String(itemId ?? '').startsWith('chr_') || ['limited', 'limited_character', 'standard', 'beginner', 'extra', 'joint'].includes(poolType)
    || /^(special_|standard|beginner)/i.test(poolId || '')) recordType = 'char';

  const seq = readable(row.seqId ?? row.seq_id);
  const seqId = /^(endgacha|xlsx):/.test(seq ?? '') ? undefined : seq;
  const time = typeof row.timestamp === 'number' ? row.timestamp : Date.parse(row.timestamp);
  const rarity = Number(row.rarity);
  const specialType = row.specialType ?? row.special_type;
  const kind = readable(row.kind) ?? (specialType === 'gift' ? (String(itemId ?? '').startsWith('wpn_') ? 'gift_weapon' : 'unknown') : 'draw');
  const knownFree = (row.importFreeStatusKnown ?? row.import_free_status_known) !== false;
  const isFree = row.isFree ?? row.is_free;
  const isNew = row.isNew ?? row.is_new;
  return present({
    kind, record_type: recordType, seq_id: seqId, pool_id: readable(poolId), item_id: readable(itemId),
    gacha_ts: timestamp(time) ? time : undefined, rarity: pullFields.rarity(rarity) ? rarity : undefined,
    item_name: readable(row.item_name || row.name || row.character_name || row.itemName || row.characterName || row.weapon_name || row.weaponName),
    pool_name: readable(pool?.name), pool_type: readable(poolType),
    weapon_type: recordType === 'char' ? undefined : readable(row.weapon_type ?? row.weaponType),
    is_new: boolean(isNew) ? isNew : undefined,
    is_free: recordType !== 'weapon' && knownFree && boolean(isFree) ? isFree : undefined,
    name_text: readable(row.name_text ?? row.nameText),
    seq_id_source: seqId && row.seq_id_source === 'batch_end' ? 'batch_end' : undefined,
    gift_reward_label: readable(row.gift_reward_label ?? row.giftRewardLabel),
  });
}

function asUnsignedArchive(endfield) {
  return { info: { version: 'v1.1', export_app: 'Endfield Gacha Analyzer', export_timestamp: Date.now() }, endfield };
}

export function buildAkegfEndfieldFromHistory(history, pools) {
  const poolById = new Map(pools.map(pool => [pool.id ?? pool.pool_id, pool]));
  const accounts = new Map();
  for (const row of history) {
    const scope = row.serverScope ?? row.server_scope;
    const normalizedServer = normalizeGameAccountServerId(row);
    const serverId = (scope !== 'legacy' ? readable(scope) : undefined)
      ?? (normalizedServer === 'bilibili' ? normalizedServer : readable(row.serverId ?? row.server_id));
    const rawRegion = row.region ?? row.serverRegion;
    const isGlobal = rawRegion === 'global' || rawRegion === 'intl'
      || (rawRegion !== 'cn' && normalizeGameAccountRegion({ ...row, serverId }) === 'intl');
    const region = isGlobal ? 'global' : 'cn';
    const uid = row.gameUid ?? row.game_uid;
    const account = { region, server_id: serverId ?? (region === 'cn' ? '1' : undefined), uid };
    const key = JSON.stringify(getAkegfAccountScope(account));
    if (!accounts.has(key)) accounts.set(key, { ...present(account), list: [] });
    const group = accounts.get(key);
    const bindingId = readable(row.hgUid ?? row.hg_uid);
    if (!group.account_uid && bindingId) group.account_uid = bindingId;
    group.list.push(toAkegfPull(row, poolById.get(row.poolId ?? row.pool_id)));
  }
  return [...accounts.values()];
}

export function buildAkegfExportFromHistory(history, pools, options) {
  return buildAkegfDownload(buildAkegfEndfieldFromHistory(history, pools), options);
}

export function buildAkegfDownload(endfield, options) {
  const archive = validateAkegfArchive(asUnsignedArchive(endfield), options);
  return {
    content: JSON.stringify(archive, null, 2), mimeType: 'application/json;charset=utf-8', extension: 'json',
    fileName: `endfield-akegf-${new Date().toISOString().slice(0, 10)}.json`,
  };
}
