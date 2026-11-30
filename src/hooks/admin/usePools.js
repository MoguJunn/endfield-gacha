/**
 * 卡池管理 Hook
 * 集中管理状态和业务逻辑
 */
import { useState, useEffect, useMemo, useCallback } from 'react';
import * as poolService from '../../services/admin/poolService';
import { invalidatePublicCache } from '../../services/admin/publicCacheService';
import { useAuthStore } from '../../stores';
import { characterCache } from '../../utils/characterUtils';
import { identifyWeaponCharacterPool } from '../../../shared/weaponPoolSchedule.js';
import { resolvePoolRosterStatus } from '../../../shared/poolRosterStatus.js';
import { isReservedPoolTypeId } from '../../../shared/poolIdValidation.js';
import { buildManualCharacterId, buildManualPoolId } from '../../utils/canonicalEntityUtils.js';
import {
  canonicalizeExtraPoolSubtype,
  getExpectedExtraPoolSubtype,
} from '../../../shared/extraPoolSubtype.js';

// 表单初始状态
export const INITIAL_POOL_FORM = {
  pool_id: '',
  roster_status: 'missing',
  confirm_roster_complete: false,
  name: '',
  name_en: '',
  type: 'limited',
  extra_subtype: '',
  extra_rule_profile: '',
  extra_series_key: '',
  extra_series_phase: '',
  up_character: '',
  featured_characters_text: '',
  banner_url: '',
  description: '',
  start_time: '',
  end_time: '',
  character_pool_id: '',
  is_limited_weapon: true,
  locked: false,
};

function normalizePoolType(type) {
  if (type === 'limited_character') return 'limited';
  if (type === 'limited_weapon') return 'weapon';
  return type || 'limited';
}

function normalizeText(value) {
  return String(value || '').trim();
}

function normalizeNullableText(value) {
  const normalized = normalizeText(value);
  return normalized || null;
}

function normalizeDateInput(value) {
  if (!value) return null;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  return date.toISOString();
}

function normalizeComparableValue(value) {
  if (Array.isArray(value)) {
    return value.map((item) => normalizeText(item)).filter(Boolean);
  }

  if (value === undefined || value === '') {
    return null;
  }

  return value;
}

function areValuesEqual(left, right) {
  const normalizedLeft = normalizeComparableValue(left);
  const normalizedRight = normalizeComparableValue(right);

  if (Array.isArray(normalizedLeft) || Array.isArray(normalizedRight)) {
    return JSON.stringify(normalizedLeft || []) === JSON.stringify(normalizedRight || []);
  }

  return normalizedLeft === normalizedRight;
}

export function parseFeaturedCharactersInput(value) {
  return Array.from(
    new Set(
      String(value || '')
        .split(/[\n,，、；;|]+/u)
        .map((item) => item.trim())
        .filter(Boolean)
    )
  );
}

function buildFeaturedCharacterSet(poolType, upCharacter, featuredCharactersInput) {
  const normalizedPoolType = normalizePoolType(poolType);
  if (normalizedPoolType === 'extra') {
    const featuredCharacters = parseFeaturedCharactersInput(featuredCharactersInput);
    return new Set(featuredCharacters.length > 0 ? featuredCharacters : [normalizeText(upCharacter)].filter(Boolean));
  }

  const normalizedUpCharacter = String(upCharacter || '').trim();
  return normalizedUpCharacter ? new Set([normalizedUpCharacter]) : new Set();
}

function getExpectedCharacterType(poolType, extraRuleProfile = null) {
  if (extraRuleProfile === 'reconstruction_weapon_v1') return 'weapon';
  return normalizePoolType(poolType) === 'weapon' ? 'weapon' : 'character';
}

function buildCharacterNameMap(characters = [], expectedType = 'character') {
  const result = new Map();
  (Array.isArray(characters) ? characters : []).forEach((character) => {
    if (character?.type !== expectedType) {
      return;
    }

    const name = String(character.name || '').trim();
    if (name) {
      result.set(name, character);
    }
  });
  return result;
}

export function normalizeDraftPoolCharacters(
  rows = [],
  characters = [],
  poolType,
  featuredNames = [],
  extraRuleProfile = null
) {
  const expectedType = getExpectedCharacterType(poolType, extraRuleProfile);
  const validCharactersById = new Map(
    (Array.isArray(characters) ? characters : [])
      .filter((character) => character?.id && character.type === expectedType)
      .map((character) => [character.id, character])
  );
  const validCharactersByName = buildCharacterNameMap(characters, expectedType);
  const featuredNameSet = new Set(featuredNames.map((name) => String(name || '').trim()).filter(Boolean));
  const dedupedRows = new Map();

  (Array.isArray(rows) ? rows : []).forEach((row) => {
    const characterId = String(row?.character_id || '').trim();
    const character = validCharactersById.get(characterId);
    if (!character) {
      return;
    }

    dedupedRows.set(characterId, {
      character_id: characterId,
      is_up: featuredNameSet.has(character.name) || featuredNameSet.has(character.id),
    });
  });

  featuredNameSet.forEach((name) => {
    const character = validCharactersById.get(name) || validCharactersByName.get(name);
    if (character) {
      dedupedRows.set(character.id, {
        character_id: character.id,
        is_up: true,
      });
    }
  });

  return Array.from(dedupedRows.values());
}

export function buildPoolDataFromForm(poolForm = {}, pools = []) {
  const normalizedPoolType = normalizePoolType(poolForm.type);
  const extraRuleProfile = normalizedPoolType === 'extra'
    ? normalizeText(poolForm.extra_rule_profile)
    : '';
  const isBrillianceFestival = extraRuleProfile === 'brilliance_festival_v1';
  const typedUpCharacter = normalizeText(poolForm.up_character);
  const featuredCharacters = normalizedPoolType === 'extra'
    ? isBrillianceFestival
      ? parseFeaturedCharactersInput(poolForm.featured_characters_text)
      : [typedUpCharacter].filter(Boolean)
    : [];
  const upCharacterName = isBrillianceFestival
    ? featuredCharacters[0] || ''
    : typedUpCharacter;
  const rawSeriesPhase = poolForm.extra_series_phase;
  const extraSeriesPhase = rawSeriesPhase !== null
    && rawSeriesPhase !== undefined
    && rawSeriesPhase !== ''
    && Number.isInteger(Number(rawSeriesPhase))
    ? Number(rawSeriesPhase)
    : null;
  const extraSubtype = normalizedPoolType === 'extra'
    ? getExpectedExtraPoolSubtype(extraRuleProfile)
      || canonicalizeExtraPoolSubtype(poolForm.extra_subtype, extraRuleProfile)
    : null;
  const isReconstructionProduct = ['reconstruction', 'reconstruction_claim'].includes(extraSubtype);

  return {
    normalizedPoolType,
    expectedCharacterType: getExpectedCharacterType(normalizedPoolType, extraRuleProfile),
    featuredCharacters,
    upCharacterName,
    poolData: {
      ...(normalizeText(poolForm.pool_id) ? { pool_id: normalizeText(poolForm.pool_id) } : {}),
      roster_status: poolForm.roster_status || 'partial',
      name: normalizeText(poolForm.name),
      name_en: normalizeNullableText(poolForm.name_en),
      type: normalizedPoolType,
      extra_subtype: extraSubtype,
      extra_rule_profile: normalizedPoolType === 'extra' ? extraRuleProfile || null : null,
      extra_series_key:
        isReconstructionProduct ? normalizeNullableText(poolForm.extra_series_key) : null,
      extra_series_phase: isReconstructionProduct ? extraSeriesPhase : null,
      up_character: upCharacterName || null,
      featured_characters: normalizedPoolType === 'extra' ? featuredCharacters : null,
      banner_url: normalizeNullableText(poolForm.banner_url),
      description: normalizeNullableText(poolForm.description),
      start_time: normalizeDateInput(poolForm.start_time),
      end_time: normalizeDateInput(poolForm.end_time),
      character_pool_id: normalizedPoolType === 'weapon' && poolForm.is_limited_weapon
        ? normalizeNullableText(poolForm.character_pool_id) || identifyWeaponCharacterPool(poolForm, pools)
        : null,
      is_limited_weapon: normalizedPoolType === 'weapon' ? Boolean(poolForm.is_limited_weapon) : null,
      locked: Boolean(poolForm.locked),
    },
  };
}

function getCharacterLabel(characterId, characterMap) {
  const character = characterMap.get(characterId);
  return character?.name || characterId;
}

function buildRosterDiff(currentRows = [], originalRows = [], characters = []) {
  const characterMap = new Map(
    (Array.isArray(characters) ? characters : [])
      .filter((character) => character?.id)
      .map((character) => [character.id, character])
  );
  const currentMap = new Map(
    (Array.isArray(currentRows) ? currentRows : [])
      .filter((row) => row?.character_id)
      .map((row) => [row.character_id, Boolean(row.is_up)])
  );
  const originalMap = new Map(
    (Array.isArray(originalRows) ? originalRows : [])
      .filter((row) => row?.character_id)
      .map((row) => [row.character_id, Boolean(row.is_up)])
  );

  const added = [];
  const removed = [];
  const upChanged = [];

  currentMap.forEach((isUp, characterId) => {
    if (!originalMap.has(characterId)) {
      added.push({
        id: characterId,
        name: getCharacterLabel(characterId, characterMap),
        is_up: isUp,
      });
      return;
    }

    if (originalMap.get(characterId) !== isUp) {
      upChanged.push({
        id: characterId,
        name: getCharacterLabel(characterId, characterMap),
        before: originalMap.get(characterId),
        after: isUp,
      });
    }
  });

  originalMap.forEach((isUp, characterId) => {
    if (!currentMap.has(characterId)) {
      removed.push({
        id: characterId,
        name: getCharacterLabel(characterId, characterMap),
        is_up: isUp,
      });
    }
  });

  return {
    added,
    removed,
    upChanged,
    currentCount: currentMap.size,
    originalCount: originalMap.size,
    changed: added.length > 0 || removed.length > 0 || upChanged.length > 0,
  };
}

export function buildPoolDraftDiff({
  editingPool = null,
  poolForm = INITIAL_POOL_FORM,
  editingPoolCharacters = [],
  originalPoolCharacters = [],
  characters = [],
  pools = [],
} = {}) {
  const { normalizedPoolType, expectedCharacterType, featuredCharacters, upCharacterName, poolData } = buildPoolDataFromForm(poolForm, pools);
  poolData.pool_id = poolData.pool_id || editingPool?.pool_id || buildManualPoolId({
    type: poolData.type, name: poolData.name, upCharacter: poolData.up_character,
    startTime: poolData.start_time, endTime: poolData.end_time,
  });
  const featuredNamesForSave = normalizedPoolType === 'extra' ? featuredCharacters : [upCharacterName].filter(Boolean);
  const createsUpCharacter = upCharacterName && (
    ['limited', 'weapon'].includes(normalizedPoolType)
    || ['reconstruction_character_v1', 'reconstruction_weapon_v1'].includes(poolData.extra_rule_profile)
  ) && !characters.some((character) => character.type === expectedCharacterType
    && (character.name === upCharacterName || character.id === upCharacterName));
  const previewCharacters = createsUpCharacter ? [...characters, {
    id: buildManualCharacterId(upCharacterName, expectedCharacterType),
    name: upCharacterName, type: expectedCharacterType, rarity: 6,
  }] : characters;
  const normalizedCurrentRows = normalizeDraftPoolCharacters(
    editingPoolCharacters,
    previewCharacters,
    normalizedPoolType,
    featuredNamesForSave,
    poolData.extra_rule_profile
  );
  const normalizedOriginalRows = editingPool ? originalPoolCharacters : [];

  const fieldLabels = {
    pool_id: '卡池 ID',
    roster_status: '名单完整性',
    name: '卡池名称',
    name_en: '英文名称',
    type: '卡池类型',
    extra_subtype: '附加寻访子类型',
    extra_rule_profile: '附加寻访模板',
    extra_series_key: '重构系列 key',
    extra_series_phase: '重构阶段',
    up_character: 'UP 项',
    featured_characters: '附加寻访 6★',
    banner_url: 'Banner',
    description: '描述',
    start_time: '开始时间',
    end_time: '结束时间',
    character_pool_id: '同期限定角色池',
    is_limited_weapon: '限定武器',
    locked: '锁定状态',
  };
  const fieldChanges = [];

  if (editingPool) {
    Object.entries(fieldLabels).forEach(([key, label]) => {
      const before = key === 'roster_status'
        ? resolvePoolRosterStatus(editingPool[key], originalPoolCharacters)
        : key === 'locked' ? Boolean(editingPool[key])
          : ['start_time', 'end_time'].includes(key) ? normalizeDateInput(editingPool[key]) : editingPool[key];
      if (!areValuesEqual(before, poolData[key])) {
        fieldChanges.push({
          key,
          label,
          before: normalizeComparableValue(before),
          after: normalizeComparableValue(poolData[key]),
        });
      }
    });
  } else {
    [
      'pool_id',
      'roster_status',
      'name',
      'type',
      'extra_subtype',
      'extra_rule_profile',
      'extra_series_key',
      'extra_series_phase',
      'up_character',
      'featured_characters',
      'start_time',
      'end_time',
      'character_pool_id',
    ].forEach((key) => {
      const value = normalizeComparableValue(poolData[key]);
      if (value !== null && !(Array.isArray(value) && value.length === 0)) {
        fieldChanges.push({
          key,
          label: fieldLabels[key],
          before: null,
          after: value,
        });
      }
    });
  }

  const roster = buildRosterDiff(normalizedCurrentRows, normalizedOriginalRows, previewCharacters);

  return {
    mode: editingPool ? 'edit' : 'create',
    fieldChanges,
    roster,
    normalizedPoolType,
    poolData,
    currentRows: normalizedCurrentRows,
    hasChanges: !editingPool || fieldChanges.length > 0 || roster.changed,
  };
}

/**
 * 卡池管理主 Hook
 */
export const usePools = (showToast, {
  service = poolService,
  invalidateCache = invalidatePublicCache,
  refreshCharacterCatalog = () => characterCache.refresh(),
} = {}) => {
  const userRole = useAuthStore((state) => state.userRole);

  // 数据状态
  const [pools, setPools] = useState([]);
  const [loading, setLoading] = useState(true);
  const [actionLoading, setActionLoading] = useState(null);

  // 角色数据状态
  const [characters, setCharacters] = useState([]);
  const [charactersLoading, setCharactersLoading] = useState(true);
  const [charactersError, setCharactersError] = useState('');

  // 池子-角色关联数据
  const [poolCharacters, setPoolCharacters] = useState({});
  const [poolCharactersLoading, setPoolCharactersLoading] = useState(true);
  const [poolCharactersError, setPoolCharactersError] = useState('');
  const [editingPoolCharacters, setEditingPoolCharacters] = useState([]);
  const [editingPoolOriginalCharacters, setEditingPoolOriginalCharacters] = useState([]);

  // 搜索和筛选状态
  const [searchQuery, setSearchQuery] = useState('');
  const [typeFilter, setTypeFilter] = useState('all');
  const [sortField, setSortField] = useState('created_at');
  const [sortOrder, setSortOrder] = useState('desc');

  // 编辑对话框状态
  const [showEditDialog, setShowEditDialog] = useState(false);
  const [editingPool, setEditingPool] = useState(null);
  const [poolForm, setPoolFormState] = useState(INITIAL_POOL_FORM);
  const setPoolForm = useCallback((update) => {
    setPoolFormState((previous) => {
      const next = typeof update === 'function' ? update(previous) : update;
      const changedRosterContext = ['type', 'up_character', 'featured_characters_text', 'start_time', 'end_time',
        'extra_rule_profile', 'extra_series_key', 'extra_series_phase'].some((key) => next[key] !== previous[key]);
      return changedRosterContext ? { ...next, confirm_roster_complete: false } : next;
    });
  }, []);

  const ensureSuperAdmin = useCallback(() => {
    if (userRole !== 'super_admin') {
      showToast('只有超级管理员可以执行该操作', 'error');
      return false;
    }
    return true;
  }, [showToast, userRole]);

  // 加载数据
  const loadPoolsData = useCallback(async () => {
    setLoading(true);
    const result = await service.loadPools();
    if (result.success) {
      setPools(result.data);
    } else {
      showToast('加载卡池失败: ' + result.error, 'error');
    }
    setLoading(false);
  }, [service, showToast]);

  const loadCharactersData = useCallback(async () => {
    setCharactersLoading(true);
    setCharactersError('');
    try {
      const result = await service.loadCharacters();
      if (!result.success) throw new Error(result.error);
      setCharacters(result.data);
    } catch (error) {
      setCharactersError(error.message || '角色目录读取失败');
    } finally {
      setCharactersLoading(false);
    }
  }, [service]);

  const loadAllPoolCharactersData = useCallback(async () => {
    setPoolCharactersLoading(true);
    setPoolCharactersError('');
    try {
      const result = await service.loadAllPoolCharacters();
      if (!result.success) throw new Error(result.error);
      setPoolCharacters(result.data);
    } catch (error) {
      setPoolCharactersError(error.message || '卡池名单读取失败');
    } finally {
      setPoolCharactersLoading(false);
    }
  }, [service]);

  const reloadRoster = useCallback(() => Promise.all([
    loadCharactersData(), loadAllPoolCharactersData(),
  ]), [loadCharactersData, loadAllPoolCharactersData]);

  // 初始加载
  useEffect(() => {
    loadPoolsData();
    loadCharactersData();
    loadAllPoolCharactersData();
  }, [loadPoolsData, loadCharactersData, loadAllPoolCharactersData]);

  // 过滤并排序后的卡池列表
  const filteredPools = useMemo(() => {
    const result = pools.filter((pool) => {
      const matchesSearch =
        pool.name?.toLowerCase().includes(searchQuery.toLowerCase()) ||
        pool.up_character?.toLowerCase().includes(searchQuery.toLowerCase()) ||
        (Array.isArray(pool.featured_characters) &&
          pool.featured_characters.some((name) => name?.toLowerCase().includes(searchQuery.toLowerCase())));
      const matchesType = typeFilter === 'all' || pool.type === typeFilter;
      return matchesSearch && matchesType;
    });

    result.sort((a, b) => {
      let aVal, bVal;
      switch (sortField) {
        case 'start_time':
          aVal = a.start_time ? new Date(a.start_time).getTime() : 0;
          bVal = b.start_time ? new Date(b.start_time).getTime() : 0;
          break;
        case 'end_time':
          aVal = a.end_time ? new Date(a.end_time).getTime() : 0;
          bVal = b.end_time ? new Date(b.end_time).getTime() : 0;
          break;
        case 'name':
          aVal = a.name || '';
          bVal = b.name || '';
          return sortOrder === 'asc' ? aVal.localeCompare(bVal, 'zh-CN') : bVal.localeCompare(aVal, 'zh-CN');
        default:
          aVal = a.created_at ? new Date(a.created_at).getTime() : 0;
          bVal = b.created_at ? new Date(b.created_at).getTime() : 0;
      }
      return sortOrder === 'asc' ? aVal - bVal : bVal - aVal;
    });

    return result;
  }, [pools, searchQuery, typeFilter, sortField, sortOrder]);

  // 检查UP角色/武器是否存在
  const checkUpCharacterExists = useCallback(
    (upCharacterName, expectedType = null) => {
      if (!upCharacterName || !upCharacterName.trim()) return true;
      return characters.some((c) => (c.name === upCharacterName.trim() || c.id === upCharacterName.trim())
        && (!expectedType || c.type === expectedType));
    },
    [characters]
  );

  // 重置表单
  const resetForm = useCallback(() => {
    setPoolForm(INITIAL_POOL_FORM);
    setEditingPool(null);
    setEditingPoolCharacters([]);
    setEditingPoolOriginalCharacters([]);
    setShowEditDialog(false);
  }, [setPoolForm]);

  // 开始编辑
  const startEdit = useCallback(async (pool) => {
    const formatDateTimeLocal = (utcDateString) => {
      if (!utcDateString) return '';
      const date = new Date(utcDateString);
      const year = date.getFullYear();
      const month = String(date.getMonth() + 1).padStart(2, '0');
      const day = String(date.getDate()).padStart(2, '0');
      const hours = String(date.getHours()).padStart(2, '0');
      const minutes = String(date.getMinutes()).padStart(2, '0');
      return `${year}-${month}-${day}T${hours}:${minutes}`;
    };

    const result = await service.loadPoolCharactersForEdit(pool.pool_id);
    if (!result.success) {
      showToast('读取卡池名单失败，未打开编辑: ' + result.error, 'error');
      return;
    }
    setEditingPoolCharacters(result.data);
    setEditingPoolOriginalCharacters(result.data);
    const featuredCharacterLabels = Array.isArray(pool.featured_characters)
      ? pool.featured_characters
          .map((value) => characters.find((character) => character.id === value)?.name || value)
          .filter(Boolean)
      : [];

    setPoolForm({
      pool_id: pool.pool_id,
      roster_status: resolvePoolRosterStatus(pool.roster_status, result.data),
      confirm_roster_complete: false,
      name: pool.name || '',
      name_en: pool.name_en || '',
      type: pool.type || 'limited',
      extra_subtype: canonicalizeExtraPoolSubtype(pool.extra_subtype, pool.extra_rule_profile) || '',
      extra_rule_profile: pool.extra_rule_profile || '',
      extra_series_key: pool.extra_series_key || '',
      extra_series_phase: pool.extra_series_phase ?? '',
      up_character: pool.up_character || '',
      featured_characters_text: featuredCharacterLabels.join('\n'),
      banner_url: pool.banner_url || '',
      description: pool.description || '',
      start_time: formatDateTimeLocal(pool.start_time),
      end_time: formatDateTimeLocal(pool.end_time),
      character_pool_id: pool.character_pool_id || '',
      is_limited_weapon: pool.is_limited_weapon !== false,
      locked: pool.locked || false,
    });
    setEditingPool(pool);
    setShowEditDialog(true);
  }, [characters, service, setPoolForm, showToast]);

  const startCreate = useCallback(() => {
    setPoolForm(INITIAL_POOL_FORM);
    setEditingPool(null);
    setEditingPoolCharacters([]);
    setEditingPoolOriginalCharacters([]);
    setShowEditDialog(true);
  }, [setPoolForm]);

  const poolDraftDiff = useMemo(
    () =>
      buildPoolDraftDiff({
        editingPool,
        poolForm,
        editingPoolCharacters,
        originalPoolCharacters: editingPoolOriginalCharacters,
        characters,
        pools,
      }),
    [editingPool, poolForm, editingPoolCharacters, editingPoolOriginalCharacters, characters, pools]
  );

  // 保存卡池
  const handleSavePool = useCallback(async () => {
    if (!ensureSuperAdmin()) return null;

    if (!poolForm.name.trim()) {
      showToast('卡池名称不能为空', 'error');
      return null;
    }
    if (poolForm.name.trim().length > 120) {
      showToast('卡池名称不能超过 120 字', 'error');
      return null;
    }
    if (poolForm.pool_id && (
      !/^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,199}$/u.test(poolForm.pool_id.trim()) || isReservedPoolTypeId(poolForm.pool_id)
    )) {
      showToast('卡池 ID 无效或使用了类型保留字', 'error');
      return null;
    }
    if (['start_time', 'end_time'].some((key) => poolForm[key] && !normalizeDateInput(poolForm[key]))) {
      showToast('卡池时间格式无效', 'error');
      return null;
    }
    if (poolForm.start_time && poolForm.end_time && new Date(poolForm.start_time) >= new Date(poolForm.end_time)) {
      showToast('结束时间必须晚于开始时间', 'error');
      return null;
    }
    if (poolForm.roster_status === 'complete' && !poolForm.confirm_roster_complete) {
      showToast('请明确确认本期完整名单已核对', 'error');
      return null;
    }
    if ((poolForm.roster_status === 'missing') !== (poolDraftDiff.currentRows.length === 0)) {
      showToast(poolDraftDiff.currentRows.length ? '已有名单请标记为不完整或确认完整' : '尚未录入名单，请标记为名单缺失', 'error');
      return null;
    }

    setActionLoading('save');

    try {
      const { normalizedPoolType, expectedCharacterType, featuredCharacters, upCharacterName } =
        buildPoolDataFromForm(poolForm, pools);

      if (normalizedPoolType === 'extra') {
        if (!['reconstruction_character_v1', 'reconstruction_weapon_v1', 'brilliance_festival_v1'].includes(
          poolForm.extra_rule_profile
        )) {
          showToast('请选择附加寻访模板', 'error');
          setActionLoading(null);
          return;
        }

        if (poolForm.extra_rule_profile === 'brilliance_festival_v1') {
          if (featuredCharacters.length !== 4) {
            showToast('辉光庆典必须填写 4 个不重复的 6★角色名称', 'error');
            setActionLoading(null);
            return;
          }

          const invalidFeaturedCharacters = featuredCharacters.filter((name) => !characters.some(
            (character) => character.name === name && character.type === 'character' && Number(character.rarity) === 6
          ));
          if (invalidFeaturedCharacters.length > 0) {
            showToast(`以下项目不是已登记的 6★角色：${invalidFeaturedCharacters.join('、')}`, 'error');
            setActionLoading(null);
            return;
          }
        } else {
          if (!normalizeText(poolForm.extra_series_key)) {
            showToast('重构寻访必须填写系列 key', 'error');
            setActionLoading(null);
            return;
          }
          if (!Number.isInteger(Number(poolForm.extra_series_phase)) || Number(poolForm.extra_series_phase) <= 0) {
            showToast('重构寻访阶段必须是正整数', 'error');
            setActionLoading(null);
            return;
          }
          if (!upCharacterName) {
            showToast('重构寻访必须填写且仅填写 1 个 UP 项', 'error');
            setActionLoading(null);
            return;
          }
          const existingUpCandidate = characters.find(
            (character) => character.name === upCharacterName && character.type === expectedCharacterType
          );
          if (existingUpCandidate && Number(existingUpCandidate.rarity) !== 6) {
            showToast('重构寻访的单 UP 必须是 6★角色或武器', 'error');
            setActionLoading(null);
            return;
          }
        }
      }

      let charactersForSave = characters;
      let editingPoolCharactersForSave = editingPoolCharacters;
      const featuredNamesForSave =
        normalizedPoolType === 'extra' ? featuredCharacters : [upCharacterName].filter(Boolean);

      // 检查UP角色是否存在
      const isReconstructionPool = normalizedPoolType === 'extra'
        && ['reconstruction_character_v1', 'reconstruction_weapon_v1'].includes(poolForm.extra_rule_profile);
      if (
        upCharacterName
        && (normalizedPoolType === 'limited' || normalizedPoolType === 'weapon' || isReconstructionPool)
      ) {
        const upExists = checkUpCharacterExists(upCharacterName, expectedCharacterType);

        if (!upExists) {
          try {
            const poolStartTime = poolForm.start_time
              ? new Date(poolForm.start_time).toISOString()
              : new Date().toISOString();
            const createdCharacter = await service.createUpCharacter(
              upCharacterName,
              normalizedPoolType,
              poolStartTime,
              0,
              expectedCharacterType,
              normalizedPoolType === 'extra' ? poolForm.extra_rule_profile : null
            );
            charactersForSave = [...characters, createdCharacter];
            if (!editingPoolCharactersForSave.some((row) => row.character_id === createdCharacter.id)) {
              editingPoolCharactersForSave = [
                ...editingPoolCharactersForSave,
                { character_id: createdCharacter.id, is_up: true },
              ];
            }
            showToast(`已自动创建UP角色「${upCharacterName}」并加入本次卡池草稿`, 'success');
            await loadCharactersData();
            await refreshCharacterCatalog();
            await invalidateCache('characters', 'admin:pool:create-up-character');
          } catch (createError) {
            showToast('创建UP角色失败: ' + createError.message, 'error');
            setActionLoading(null);
            return;
          }
        }
      }

      editingPoolCharactersForSave = normalizeDraftPoolCharacters(
        editingPoolCharactersForSave,
        charactersForSave,
        normalizedPoolType,
        featuredNamesForSave,
        poolForm.extra_rule_profile
      );

      const { poolData } = buildPoolDataFromForm(poolForm, pools);

      const result = await service.savePool(poolData, editingPool, charactersForSave, editingPoolCharactersForSave, {
        confirmRosterComplete: poolForm.confirm_roster_complete === true,
      });

      if (result.success) {
        if (result.isNew) {
          showToast(`卡池已创建，已保存 ${result.addedCount} 个池中项目`, 'success');
        } else {
          showToast(`卡池已更新，已保存 ${result.addedCount} 个池中项目`, 'success');
        }
        await loadPoolsData();
        await loadAllPoolCharactersData();
        await invalidateCache('pools', 'admin:pool:save');
        const savedPool = {
          ...poolData,
          pool_id: result.poolId || poolData.pool_id || editingPool?.pool_id,
        };
        resetForm();
        return { ...result, pool: savedPool };
      } else {
        showToast('保存失败: ' + result.error, 'error');
        return result;
      }
    } finally {
      setActionLoading(null);
    }
  }, [
    poolForm,
    pools,
    poolDraftDiff,
    editingPool,
    editingPoolCharacters,
    characters,
    checkUpCharacterExists,
    ensureSuperAdmin,
    showToast,
    loadPoolsData,
    loadCharactersData,
    loadAllPoolCharactersData,
    resetForm,
    service,
    invalidateCache,
    refreshCharacterCatalog,
  ]);

  // 删除卡池
  const handleDeletePool = useCallback(
    async (pool) => {
      if (!ensureSuperAdmin()) return;

      if (!window.confirm(`确定要删除卡池「${pool.name}」吗？此操作将删除该卡池的所有相关数据，且无法撤销。`)) {
        return;
      }

      setActionLoading(pool.pool_id);

      const result = await service.deletePool(pool.pool_id, pool.updated_at);
      if (result.success) {
        showToast('卡池已删除', 'success');
        await loadPoolsData();
        await invalidateCache('pools', 'admin:pool:delete');
      } else {
        showToast('删除失败: ' + result.error, 'error');
      }

      setActionLoading(null);
    },
    [ensureSuperAdmin, invalidateCache, loadPoolsData, service, showToast]
  );

  // 重新计算限定/常驻
  const handleRecalculateIsStandard = useCallback(async () => {
    if (!ensureSuperAdmin()) return;

    setActionLoading('recalculate');

    const preview = await service.recalculateIsStandard({ mode: 'preview' });
    if (!preview.success || preview.changedCount === 0) {
      showToast(preview.success ? (preview.message || '所有记录已是最新状态，无需更新') : '预览失败: ' + preview.error,
        preview.success ? 'info' : 'error');
      setActionLoading(null);
      return;
    }
    const scope = preview.scope;
    if (!preview.previewToken || !scope || !window.confirm(
      `全服重算预览：扫描所有用户的 ${scope.recordCount} 条六星记录，` +
      `将更新 ${scope.affectedUserCount} 位用户的 ${preview.changedCount} 条记录。\n` +
      `涉及卡池：${scope.affectedPoolIds.join('、')}\n确认应用本次预览？范围变化后将要求重新预览。`
    )) {
      setActionLoading(null);
      return;
    }
    const result = await service.recalculateIsStandard({ mode: 'apply', previewToken: preview.previewToken });
    if (result.success) {
      if (result.changedCount === 0) {
        showToast(result.message || '所有记录已是最新状态，无需更新', 'info');
      } else {
        await invalidateCache('stats', 'admin:pool:recalculate-is-standard');
        showToast(`已更新 ${result.changedCount} 条记录的限定/常驻状态。刷新页面后生效。`, 'success');
      }
    } else {
      showToast('重新计算失败: ' + result.error, 'error');
    }

    setActionLoading(null);
  }, [ensureSuperAdmin, invalidateCache, service, showToast]);

  // 角色池子管理操作
  const toggleCharacterInPool = useCallback(
    (char, isInPool) => {
      if (!ensureSuperAdmin()) return;

      const featuredCharacterSet = buildFeaturedCharacterSet(
        poolForm.type,
        poolForm.up_character,
        poolForm.featured_characters_text
      );
      const isUp = featuredCharacterSet.has(char.name);
      setEditingPoolCharacters((prev) =>
        isInPool ? prev.filter((pc) => pc.character_id !== char.id) : [...prev, { character_id: char.id, is_up: isUp }]
      );
      setPoolForm((prev) => ({ ...prev, confirm_roster_complete: false,
        roster_status: !isInPool && prev.roster_status === 'missing' ? 'partial' : prev.roster_status }));
    },
    [ensureSuperAdmin, poolForm.featured_characters_text, poolForm.type, poolForm.up_character, setPoolForm]
  );

  const addAllCharactersToPool = useCallback(
    (charList) => {
      if (!ensureSuperAdmin()) return;

      const currentIds = editingPoolCharacters.map((pc) => pc.character_id);
      const toAdd = charList.filter((c) => !currentIds.includes(c.id));

      if (toAdd.length === 0) {
        showToast('所有角色已在池中', 'info');
        return;
      }

      const featuredCharacterSet = buildFeaturedCharacterSet(
        poolForm.type,
        poolForm.up_character,
        poolForm.featured_characters_text
      );
      setEditingPoolCharacters((prev) => [
        ...prev,
        ...toAdd.map((c) => ({ character_id: c.id, is_up: featuredCharacterSet.has(c.name) })),
      ]);
      setPoolForm((prev) => ({ ...prev, confirm_roster_complete: false,
        roster_status: prev.roster_status === 'missing' ? 'partial' : prev.roster_status }));
    },
    [
      ensureSuperAdmin,
      editingPoolCharacters,
      poolForm.featured_characters_text,
      poolForm.type,
      poolForm.up_character,
      showToast,
      setPoolForm,
    ]
  );

  const removeAllCharactersFromPool = useCallback(
    (charList) => {
      if (!ensureSuperAdmin()) return;

      const currentIds = editingPoolCharacters.map((pc) => pc.character_id);
      const toRemove = charList.filter((c) => currentIds.includes(c.id));

      if (toRemove.length === 0) {
        showToast('没有角色需要移除', 'info');
        return;
      }

      const removeIds = toRemove.map((c) => c.id);
      setEditingPoolCharacters((prev) => prev.filter((pc) => !removeIds.includes(pc.character_id)));
      setPoolForm((prev) => ({ ...prev, confirm_roster_complete: false }));
    },
    [ensureSuperAdmin, editingPoolCharacters, setPoolForm, showToast]
  );

  return {
    // 数据
    pools,
    characters,
    poolCharacters,
    filteredPools,

    // 状态
    loading,
    actionLoading,
    rosterLoading: charactersLoading || poolCharactersLoading,
    rosterError: charactersError || poolCharactersError,
    reloadRoster,

    // 搜索筛选排序
    searchQuery,
    setSearchQuery,
    typeFilter,
    setTypeFilter,
    sortField,
    setSortField,
    sortOrder,
    setSortOrder,

    // 编辑对话框
    showEditDialog,
    setShowEditDialog,
    editingPool,
    poolForm,
    setPoolForm,
    editingPoolCharacters,
    poolDraftDiff,

    // 操作
    checkUpCharacterExists,
    resetForm,
    startCreate,
    startEdit,
    handleSavePool,
    handleDeletePool,
    handleRecalculateIsStandard,

    // 角色池子管理
    toggleCharacterInPool,
    addAllCharactersToPool,
    removeAllCharactersFromPool,
  };
};

export default usePools;
