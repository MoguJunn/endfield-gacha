import { useMemo, useState } from 'react';
import { Clipboard, Download, FileJson, Plus, Upload } from 'lucide-react';
import JsonReviewEditor from '../../components/ui/JsonReviewEditor.jsx';
import RecordReviewTimeline from '../../components/ui/RecordReviewTimeline.jsx';
import { isWorkbenchPoolUnopened } from '../../../shared/workbenchPoolAvailability.js';
import { validateWorkbenchEntry } from '../../../shared/dataWorkbench.js';
import { looksLikeLcxWikiExport } from '../../utils/rescueImport.js';
import { resolvePoolCapabilities } from '../../utils/poolCapabilities.js';
import WorkbenchDialog from './WorkbenchDialog.jsx';
import { WorkbenchEntitySelect, WorkbenchPoolSelect } from './WorkbenchCatalogSelect.jsx';
import { buildImportConvertPrompt, buildWorkbenchConversionTemplate } from './importConvertPrompt.js';
import { buildInputLedger, createQuestionnaireAcquisition, parseConvertedWorkbenchJson, poolIdOf } from './workbenchInputAdapters.js';
import './workbench-inputs.css';

const methods = { normal: '普通抽取', free: '免费抽取', info_book: '情报书', gift: '赠礼' };
const counts = { totalPulls: '总抽数', fourStarCount: '四星数量', fiveStarCount: '五星数量', sixStarCount: '六星数量', pity: '当前垫抽', initialPity: '开始时垫抽' };
const EMPTY = [];
const emptyLedger = poolId => ({ entryId: crypto.randomUUID(), kind: 'pool-ledger', source: 'manual', poolId,
  values: { drawMethod: 'normal', coverageMode: 'pool', acquisitions: [] } });
const without = (value, key) => Object.fromEntries(Object.entries(value).filter(([name]) => name !== key));
const ledgerFields = {
  poolId: '卡池 ID', drawMethod: '抽取方式', coverageMode: '覆盖范围', ...counts,
  rangeStart: '覆盖开始', rangeEnd: '覆盖结束', complete: '是否完整', notes: '备注', acquisitions: '高星获得记录',
  entityId: '角色或武器 ID', rarity: '星级', timestamp: '获得时间', timePrecision: '时间精度',
  pullIndex: '池内位置', intervalPulls: '出货间隔', batchIndex: '十连批次', isOffRate: '是否为非目标六星',
};

function LedgerForm({ entry, pools, entities, onChange, onRemove }) {
  const { values } = entry;
  const pool = pools.find(row => poolIdOf(row) === entry.poolId);
  const value = (key, next) => onChange({ ...entry, values: next === '' ? without(values, key) : { ...values, [key]: next } });
  const acquisitions = values.acquisitions || [];
  const changeRow = (index, patch) => value('acquisitions', acquisitions.map((row, position) => position === index ? { ...row, ...patch } : row));
  const methodSelect = (label, current, change) => <label>{label}<select className="wb-input" value={current || 'normal'} onChange={e => change(e.target.value)}>
    {Object.entries(methods).map(([id, text]) => <option key={id} value={id}>{text}</option>)}
  </select></label>;
  return <article className="jr-ledger">
    <div className="jr-ledger-row">
      <label>卡池<WorkbenchPoolSelect label="卡池" pools={pools} value={entry.poolId || ''} onChange={poolId => onChange({ ...entry, poolId })} /></label>
      {methodSelect('汇总抽取方式', values.drawMethod, method => value('drawMethod', method))}
      {onRemove && <button type="button" onClick={onRemove}>移除补录</button>}
    </div>
    <div className="jr-ledger-row">
      {Object.entries(counts).map(([key, label]) => <label key={key}>{label}<input className="wb-input" type="number" min="0" step="1" placeholder="未知"
        value={values[key] ?? ''} onChange={e => value(key, e.target.value === '' ? '' : Number(e.target.value))} /></label>)}
    </div>
    <div className="jr-ledger-row">
      <label>覆盖范围<select className="wb-input" value={values.coverageMode || 'pool'} onChange={e => value('coverageMode', e.target.value)}>
        <option value="pool">整个卡池</option><option value="range">指定区间</option>
      </select></label>
      {values.coverageMode === 'range' && ['rangeStart', 'rangeEnd'].map((key, index) => <label key={key}>{index ? '结束时间' : '开始时间'}
        <input className="wb-input" value={values[key] || ''} placeholder="YYYY-MM-DD 或带时区的时间" onChange={e => value(key, e.target.value)} /></label>)}
      <label>备注<input className="wb-input" value={values.notes || ''} onChange={e => value('notes', e.target.value)} /></label>
      <label>记录完整性<select className="wb-input" value={values.complete == null ? '' : String(values.complete)} onChange={e => value('complete', e.target.value === '' ? '' : e.target.value === 'true')}>
        <option value="">未知</option><option value="true">完整</option><option value="false">已知有缺失</option>
      </select></label>
    </div>
    <h4>已知高星获得</h4>
    {acquisitions.map((row, index) => <div key={row.id} className="jr-ledger-row">
      <label>星级<select className="wb-input" value={row.rarity} onChange={e => changeRow(index, { rarity: Number(e.target.value), entityId: undefined })}>
        <option value={6}>6★</option><option value={5}>5★</option></select></label>
      <label>角色或武器<WorkbenchEntitySelect label="角色或武器" pool={pool} entities={entities} rarity={row.rarity} value={row.entityId || ''}
        onChange={id => changeRow(index, { entityId: id || undefined })} /></label>
      {methodSelect('获得方式', row.drawMethod, method => changeRow(index, { drawMethod: method }))}
      {row.rarity === 6 && <label>目标判定<select className="wb-input" value={row.isOffRate == null ? '' : String(row.isOffRate)}
        onChange={e => changeRow(index, { isOffRate: e.target.value === '' ? undefined : e.target.value === 'true' })}>
        <option value="">未知</option><option value="false">目标六星</option><option value="true">非目标六星</option>
      </select></label>}
      <label>池内位置<input className="wb-input" type="number" min="1" value={row.pullIndex ?? ''} onChange={e => changeRow(index, { pullIndex: e.target.value ? Number(e.target.value) : undefined })} /></label>
      <label>出货间隔<input className="wb-input" type="number" min="1" value={row.intervalPulls ?? ''} onChange={e => changeRow(index, { intervalPulls: e.target.value ? Number(e.target.value) : undefined })} /></label>
      <label>获得时间<input className="wb-input" placeholder="未知 / YYYY-MM-DD" value={row.timestamp || ''} onChange={e => {
        const timestamp = e.target.value;
        changeRow(index, { timestamp: timestamp || undefined, timePrecision: timestamp.length === 10 ? 'day' : timestamp ? 'second' : 'unknown' });
      }} /></label>
      <button type="button" aria-label={`移除第 ${index + 1} 条获得`} onClick={() => value('acquisitions', acquisitions.filter((_, position) => index !== position))}>移除</button>
    </div>)}
    <button type="button" onClick={() => value('acquisitions', [...acquisitions, createQuestionnaireAcquisition()])}><Plus size={15} /> 添加获得记录</button>
  </article>;
}

export default function WorkbenchJsonWorkspace({ scope, pools, entities, selectedPoolId, initial, onApply, onImportOriginal, onClose }) {
  const [entries, setEntries] = useState(initial?.entries || EMPTY);
  const [warnings, setWarnings] = useState(initial?.warnings || EMPTY);
  const [dirty, setDirty] = useState(false);
  const [notice, setNotice] = useState('');
  const [visiblePrompt, setVisiblePrompt] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [originalFile, setOriginalFile] = useState(null);
  const options = useMemo(() => ({ scope, pools, entities, selectedPoolId }), [scope, pools, entities, selectedPoolId]);
  const availablePools = useMemo(() => pools.filter(pool => !isWorkbenchPoolUnopened(pool)), [pools]);
  const defaultPoolId = availablePools.some(pool => poolIdOf(pool) === selectedPoolId) ? selectedPoolId : poolIdOf(availablePools[0]);
  const supplementChanges = initial?.supplementChanges || EMPTY;
  const historyChanges = initial?.historyChanges || EMPTY;
  const editableEntries = [...entries, ...supplementChanges.map(change => change.entry)];
  const [updatedSaved, setUpdatedSaved] = useState({});
  const visibleEntries = useMemo(() => [...entries, ...supplementChanges.map(change => updatedSaved[change.entry.entryId] || change.entry)],
    [entries, supplementChanges, updatedSaved]);
  const events = useMemo(() => {
    const items = new Map(entities.map(entity => [String(entity.id), entity]));
    const banners = new Map(pools.map(pool => [poolIdOf(pool), pool]));
    return visibleEntries.flatMap(entry => {
      const banner = banners.get(entry.poolId);
      const capabilities = banner && resolvePoolCapabilities(banner);
      const location = { pool: banner?.name || entry.poolId, poolId: entry.poolId, poolType: capabilities?.basePoolType };
      return [{ ...location, stageLabel: '汇总', title: entry.values.totalPulls == null ? '补录汇总' : `补录汇总 · ${entry.values.totalPulls} 抽`,
        detail: methods[entry.values.drawMethod], time: entry.values.rangeStart,
        timeLabel: /^\d{4}-\d{2}-\d{2}$/.test(entry.values.rangeStart) ? entry.values.rangeStart : undefined,
      }, ...(entry.values.acquisitions || []).map(row => ({
        ...location, title: items.get(row.entityId)?.name, avatarUrl: items.get(row.entityId)?.avatar_url,
        rarity: row.rarity, time: row.timestamp, interval: row.intervalPulls, pullIndex: row.pullIndex, targetPulls: capabilities?.rules.sixStarPity,
        timeLabel: row.timePrecision === 'day' ? row.timestamp : undefined, detail: methods[row.drawMethod],
      }))];
    });
  }, [pools, entities, visibleEntries]);

  function normalizeEntry(raw, original) {
    if (!raw || raw.kind !== 'pool-ledger' || !raw.values) throw new Error('每条补录需要 pool-ledger 类型、卡池和 values。');
    const { poolId, values, entryId } = raw;
    const entry = buildInputLedger({ poolId, values, entryId: typeof entryId === 'string' && entryId ? entryId : undefined,
      source: original?.source || 'manual' }, options);
    if (original?.evidence) entry.evidence = original.evidence;
    if (!Object.keys(counts).some(key => entry.values[key] != null) && !entry.values.acquisitions.length) throw new Error('请填写至少一项已知抽数或获得记录。');
    const check = validateWorkbenchEntry(entry, options);
    if (!check.valid) throw new Error(check.issues.map(issue => issue.message).join('；'));
    return check.entry;
  }

  function applyJson(value, rawText) {
    if (looksLikeLcxWikiExport(value) && onImportOriginal) {
      setOriginalFile(new File([rawText], '离愁轩原始记录.json', { type: 'application/json' }));
      return;
    }
    setOriginalFile(null);
    if (value?.formatId === 'internal_json_v3') {
      if (supplementChanges.length || historyChanges.length) throw new Error('当前含有问卷修改。请先加入工作台，再读取另一份转换文件。');
      const converted = parseConvertedWorkbenchJson(value, options);
      setEntries(converted.entries);
      setWarnings(converted.warnings);
      return;
    }
    if (!Array.isArray(value?.entries) || value.scope?.gameUid !== scope.gameUid || value.scope?.serverScope !== scope.serverScope) {
      throw new Error('请保留当前账号区服和 entries 数组，或粘贴 AI 转换模板生成的 JSON。');
    }
    const originals = new Map(editableEntries.map(entry => [entry.entryId, entry]));
    const cleaned = value.entries.map(entry => normalizeEntry(entry, originals.get(entry?.entryId)));
    const byId = new Map(cleaned.map(entry => [entry.entryId, entry]));
    if (byId.size !== cleaned.length) throw new Error('补录条目的 entryId 重复。');
    const savedIds = new Set(supplementChanges.map(change => change.entry.entryId));
    if ([...savedIds].some(id => !byId.has(id))) throw new Error('已保存补录的标识必须保留。');
    setUpdatedSaved(Object.fromEntries([...savedIds].map(id => [id, byId.get(id)])));
    setEntries(cleaned.filter(entry => !savedIds.has(entry.entryId)));
  }

  function insertLedger(value) {
    if (!Array.isArray(value?.entries) || value.scope?.gameUid !== scope.gameUid || value.scope?.serverScope !== scope.serverScope) {
      throw new Error('当前 JSON 需要保留账号区服和 entries 数组，才能插入补录模板。');
    }
    const entry = emptyLedger(defaultPoolId);
    return { ...value, entries: [...value.entries, { ...entry, values: { ...entry.values, totalPulls: null } }] };
  }

  function completeJson(context) {
    const prefix = context.matchBefore(/[\w-]*/);
    if (!prefix || (prefix.from === prefix.to && !context.explicit)) return null;
    const before = context.state.sliceDoc(Math.max(0, prefix.from - 60), prefix.from);
    if (!before.endsWith('"')) return null;
    const field = /"(\w+)"\s*:\s*"$/.exec(before)?.[1];
    let choices;
    switch (field) {
      case 'poolId': choices = availablePools.map(pool => [poolIdOf(pool), pool.name]); break;
      case 'entityId': choices = entities.map(entity => [String(entity.id), entity.name]); break;
      case 'drawMethod': choices = Object.entries(methods); break;
      case 'coverageMode': choices = [['pool', '整个卡池'], ['range', '指定区间']]; break;
      case 'timePrecision': choices = [['day', '日期'], ['second', '精确时间'], ['unknown', '未知']]; break;
      case undefined: choices = Object.entries(ledgerFields); break;
      default: return null;
    }
    const suffix = /^[\w-]*/.exec(context.state.sliceDoc(context.pos, context.state.doc.lineAt(context.pos).to))[0];
    return choices.length ? { from: prefix.from, to: context.pos + suffix.length,
      options: choices.map(([label, detail]) => ({ label, detail, type: field ? 'enum' : 'property' })) } : null;
  }

  async function run(action) {
    setError('');
    try { await action(); } catch (failure) { setError(failure.message); }
  }

  async function selectFile(event) {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    setBusy(true);
    await run(async () => {
      if (file.size > 10 * 1024 * 1024) throw new Error('文件过大，最大支持 10MB。');
      const value = JSON.parse((await file.text()).replace(/^\uFEFF/, ''));
      if (looksLikeLcxWikiExport(value) && onImportOriginal) { setOriginalFile(file); return; }
      applyJson(value);
      setNotice(`已读取 ${file.name}`);
    });
    setBusy(false);
  }

  function updateEntry(next) {
    if (supplementChanges.some(change => change.entry.entryId === next.entryId)) {
      setUpdatedSaved(previous => ({ ...previous, [next.entryId]: next }));
    } else setEntries(previous => previous.map(entry => entry.entryId === next.entryId ? next : entry));
  }

  const apply = () => run(async () => {
    setBusy(true);
    try {
      const normalizedEntries = entries.map(entry => normalizeEntry(entry, entry));
      const normalizedChanges = supplementChanges.map(change => ({ ...change, entry: normalizeEntry(updatedSaved[change.entry.entryId] || change.entry, change.entry) }));
      const ledgers = [...normalizedEntries, ...normalizedChanges.map(change => change.entry)];
      if (new Set(ledgers.map(entry => JSON.stringify([entry.poolId, entry.values.drawMethod]))).size !== ledgers.length) {
        throw new Error('同一卡池和抽取方式只能保留一条汇总，请先合并重复补录。');
      }
      await onApply({ entries: normalizedEntries, historyChanges, supplementChanges: normalizedChanges, warnings });
    } finally { setBusy(false); }
  });
  const template = () => JSON.stringify(buildWorkbenchConversionTemplate(options), null, 2);
  async function copyPrompt() {
    const prompt = buildImportConvertPrompt(options);
    try {
      await navigator.clipboard.writeText(prompt);
      setNotice('提示词已复制');
    } catch {
      setVisiblePrompt(prompt);
      setNotice('请手动复制下方提示词。');
    }
  }
  function downloadTemplate() {
    const url = URL.createObjectURL(new Blob([template()], { type: 'application/json;charset=utf-8' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = 'endfield-workbench-conversion-template.json';
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  return <WorkbenchDialog title="补录编辑器" description={`UID ${scope.gameUid} · 区服 ${scope.serverScope}`} busy={busy} onClose={onClose}
    footer={<><button type="button" className="wb-button" disabled={busy} onClick={onClose}>取消</button>
      <button type="button" className="wb-button wb-button--primary" disabled={busy || dirty || Boolean(originalFile) || !(visibleEntries.length || historyChanges.length)} onClick={apply}>加入工作台草稿</button></>}>
    <div className="wb-input-flow">
      <section aria-label="AI 转换与 JSON 模板" className="jr-import-tools">
        <div className="wb-input-actions">
          <button type="button" className="wb-button" onClick={() => run(copyPrompt)}><Clipboard size={15} /> 复制提示词</button>
          <button type="button" className="wb-button" onClick={() => run(async () => { await navigator.clipboard.writeText(template()); setNotice('JSON 模板已复制'); })}><FileJson size={15} /> 复制 JSON 模板</button>
          <button type="button" className="wb-button" onClick={() => run(downloadTemplate)}><Download size={15} /> 下载模板</button>
          <label className="wb-button wb-input-upload"><Upload size={15} /> 读取 JSON 文件<input type="file" aria-label="读取 JSON 文件" accept=".json,.txt" disabled={busy || dirty} onChange={selectFile} /></label>
        </div>
        {visiblePrompt && <textarea className="jr-code" aria-label="AI 转换提示词" readOnly value={visiblePrompt} />}
      </section>
      {notice && <p role="status">{notice}</p>}
      {error && <p className="wb-notice wb-notice--error" role="alert">{error}</p>}
      {originalFile && <div className="wb-notice" role="status">已识别离愁轩原始记录 · {originalFile.name}
        <div className="wb-input-actions">
          <button type="button" className="wb-button" onClick={() => onImportOriginal(originalFile)}>按原始文件导入</button>
          <button type="button" className="wb-button" onClick={() => setOriginalFile(null)}>返回补录</button>
        </div>
      </div>}
      {!!historyChanges.length && <p className="wb-input-help">问卷还包含 {historyChanges.length} 项已有明细修正，加入草稿后可在工作台检查。</p>}
      {warnings.map((warning, index) => <p key={index} className="wb-notice wb-notice--warning">{typeof warning === 'string' ? warning : warning.message}</p>)}
      <JsonReviewEditor value={{ scope, entries: visibleEntries }} onApply={applyJson} onDirty={setDirty} disabled={busy} defaultMode={initial ? 'form' : 'json'}
        onInsert={defaultPoolId ? insertLedger : undefined} complete={completeJson}
        timeline={<RecordReviewTimeline events={events} />}
        form={<div className="jr-ledgers">
          {visibleEntries.map(entry => <LedgerForm key={entry.entryId} entry={entry} pools={availablePools} entities={entities}
            onChange={updateEntry} onRemove={entries.some(row => row.entryId === entry.entryId) ? () => setEntries(previous => previous.filter(row => row.entryId !== entry.entryId)) : null} />)}
          <button type="button" disabled={!defaultPoolId} onClick={() => setEntries(previous => [...previous, emptyLedger(defaultPoolId)])}><Plus size={15} /> 添加卡池补录</button>
        </div>} />
    </div>
  </WorkbenchDialog>;
}
