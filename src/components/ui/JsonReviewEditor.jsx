import { lazy, Suspense, useEffect, useState } from 'react';
import { Braces, Check, Clipboard, Clock3, List, Plus, Wand2 } from 'lucide-react';
import { useI18n } from '../../i18n/index.js';
import './json-review.css';

const serialize = value => JSON.stringify(value, null, 2);
const JsonCodeField = lazy(() => import('./JsonCodeField.jsx'));

export default function JsonReviewEditor({ value, onApply, onDirty, form, timeline, defaultMode = timeline ? 'timeline' : 'form',
  disabled = false, onInsert, complete }) {
  const { isEnglish } = useI18n();
  const tt = (zh, en) => isEnglish ? en : zh;
  const [mode, setMode] = useState(defaultMode);
  const [text, setText] = useState(null);
  const [status, setStatus] = useState(null);
  const base = mode === 'json' ? serialize(value) : '';
  const dirty = text !== null && text !== base;
  useEffect(() => { onDirty?.(dirty); }, [onDirty, dirty]);
  useEffect(() => () => onDirty?.(false), [onDirty]);
  const visibleText = text ?? base;

  function read() {
    return JSON.parse(visibleText.replace(/^\uFEFF/, ''));
  }
  async function run(action, message) {
    try {
      await action();
      setStatus({ message });
    } catch (error) {
      const position = error instanceof SyntaxError && /position (\d+)/.exec(error.message)?.[1];
      const lines = position && visibleText.slice(0, Number(position)).split('\n');
      const location = lines && tt(`第 ${lines.length} 行，第 ${lines.at(-1).length + 1} 列`, `Line ${lines.length}, column ${lines.at(-1).length + 1}`);
      setStatus({ error: true, message: error instanceof SyntaxError
        ? [tt('JSON 语法错误', 'JSON syntax error'), location, error.message].filter(Boolean).join(' · ') : error.message });
    }
  }
  function switchMode(next) {
    if (next === mode) return;
    if (dirty) {
      setStatus({ error: true, message: tt('请先应用 JSON 修改，或恢复当前内容。', 'Apply the JSON changes or restore the current content first.') });
      return;
    }
    setText(null);
    setStatus(null);
    setMode(next);
  }

  return <section className="jr-editor" aria-label={tt('记录编辑器', 'Record editor')}>
    <div className="jr-tabs" aria-label={tt('查看方式', 'Review mode')}>
      {timeline && <button type="button" aria-pressed={mode === 'timeline'} onClick={() => switchMode('timeline')}><Clock3 size={15} /> {tt('时间线', 'Timeline')}</button>}
      {form && <button type="button" aria-pressed={mode === 'form'} onClick={() => switchMode('form')}><List size={15} /> {tt('表单', 'Form')}</button>}
      <button type="button" aria-pressed={mode === 'json'} onClick={() => switchMode('json')}><Braces size={15} /> JSON</button>
    </div>
    {mode === 'timeline' && timeline}
    {mode === 'form' && form}
    {mode === 'json' && <div className="jr-code-panel">
      <div className="jr-tools">
        {onApply && <button type="button" disabled={disabled} onClick={() => run(() => setText(serialize(read())), tt('已格式化', 'Formatted'))}><Wand2 size={14} /> {tt('格式化', 'Format')}</button>}
        {onApply && <button type="button" disabled={disabled} onClick={() => run(() => { read(); }, tt('语法正确', 'Syntax valid'))}>{tt('检查语法', 'Check syntax')}</button>}
        {onInsert && <button type="button" disabled={disabled} onClick={() => run(() => setText(serialize(onInsert(read()))), tt('已插入模板，请填写后应用。', 'Template inserted. Complete it and apply your changes.'))}><Plus size={14} /> {tt('插入补录模板', 'Insert supplement template')}</button>}
        <button type="button" onClick={() => run(() => navigator.clipboard.writeText(visibleText), tt('已复制', 'Copied'))}><Clipboard size={14} /> {tt('复制', 'Copy')}</button>
        {onApply && dirty && <button type="button" disabled={disabled} onClick={() => { setText(null); setStatus(null); }}>{tt('恢复当前内容', 'Restore current content')}</button>}
        {onApply && <button type="button" className="jr-primary" disabled={disabled || !dirty} onClick={() => run(async () => {
          await onApply(read(), visibleText);
          setText(null);
        }, tt('已应用，时间线与表单已更新', 'Applied to the timeline and form'))}><Check size={14} /> {tt('应用 JSON 修改', 'Apply JSON changes')}</button>}
      </div>
      {onApply ? <Suspense fallback={<p role="status">{tt('正在加载 JSON 编辑器…', 'Loading JSON editor…')}</p>}>
        <JsonCodeField value={visibleText} label={tt('记录 JSON', 'Record JSON')} disabled={disabled} complete={complete}
          onChange={next => { setText(next); setStatus(null); }} />
      </Suspense> : <textarea className="jr-code" aria-label={tt('记录 JSON', 'Record JSON')} spellCheck={false} readOnly value={visibleText} />}
      {complete && <p className="jr-status">{tt('在引号内输入字段名、卡池或物品 ID 获取补全。也可按 Ctrl + 空格。', 'Type a field name, banner ID, or item ID inside quotes for suggestions, or press Ctrl + Space.')}</p>}
      {dirty && !status && <p className="jr-status" role="status">{tt('JSON 有未应用的修改。', 'JSON has unapplied changes.')}</p>}
      {status && <p className={status.error ? 'jr-status jr-error' : 'jr-status'} role={status.error ? 'alert' : 'status'}>{status.message}</p>}
    </div>}
  </section>;
}
