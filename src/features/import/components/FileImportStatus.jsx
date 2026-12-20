import React, { useEffect, useRef, useState } from 'react';
import { useLocation } from 'react-router-dom';
import { CheckCircle2, AlertTriangle, FileUp, ChevronUp, ChevronDown, X } from 'lucide-react';
import { useI18n } from '../../../i18n/index.js';
import { useAuthStore } from '../../../stores/index.js';
import {
  FILE_JOB_EVENT,
  cancelPartialUpload,
  fileJobsEnabled,
  listFileImports,
} from '../../../services/fileImportJobs.js';
import { isActiveFileImport } from '../../../../shared/fileImportJob.js';

function message(job, en) {
  const text = (zh, english) => (en ? english : zh);
  const progress = `${job.inserted + job.existing}/${job.total}`;
  switch (job.state) {
    case 'uploading':
      return text(
        '上传中断时可在原预览重试，或取消后重新选文件。',
        'Retry the original preview or cancel the incomplete upload.'
      );
    case 'queued':
      return text('等待后台处理，可以关闭页面。', 'Queued. You can close this page.');
    case 'running':
      return job.inserted + job.existing === job.total && job.supplements
        ? text('正在核对补录条目…', 'Checking supplemental entries…')
        : text(`已确认 ${progress} 条，可以关闭页面。`, `${progress} confirmed. You can close this page.`);
    case 'retry':
      return text(`已确认 ${progress} 条，服务繁忙，将自动重试。`, `${progress} confirmed. Retrying automatically.`);
    case 'completed':
      return text(
        `新增 ${job.inserted} 条，已有 ${job.existing} 条${job.supplements ? `，已核对 ${job.supplements} 条补录` : ''}。`,
        `${job.inserted} new, ${job.existing} existing, ${job.supplements} supplemental entries checked.`
      );
    case 'conflict':
      return text(
        `已确认 ${progress} 条，${job.conflicts} 条冲突。云端原记录已保留，请在工作台核对。`,
        `${progress} confirmed. ${job.conflicts} conflicts. Check the existing records in the workspace.`
      );
    default: {
      const reasons = {
        history_changed: text(
          '原记录已变化，请核对后重新选文件。',
          'History changed. Check your records before retrying.'
        ),
        pool_not_open: text('卡池尚未开放，请检查卡池和日期。', 'Check the banner and its opening date.'),
        database_busy: text('数据库处理超时，请稍后重新选择文件。', 'Database timed out. Select the file again later.'),
        expired: text('任务已过期，请重新选择文件。', 'Task expired. Select the file again.'),
        supplement_review: text('补录需要核对，请打开数据工作台。', 'Review supplemental entries in the workspace.'),
        invalid_file: text(
          '文件校验失败，请核对内容后重新选择。',
          'Validation failed. Check the file before retrying.'
        ),
      };
      return (
        text(`已确认 ${progress} 条。`, `${progress} confirmed. `) +
        (reasons[job.error_code] || text('请保留原文件，稍后重试。', 'Keep the original file and retry later.'))
      );
    }
  }
}

function OwnerStatus({ user, refreshPersonalData }) {
  const { locale } = useI18n();
  const en = locale === 'en-US';
  const { pathname } = useLocation();
  const workspace = pathname.includes('data-workbench');
  const [jobs, setJobs] = useState([]);
  const [offline, setOffline] = useState(false);
  const [collapsed, setCollapsed] = useState(false);
  const [dismissed, setDismissed] = useState('');
  const [expanded, setExpanded] = useState(false);
  const latest = useRef({ user, refreshPersonalData });
  useEffect(() => {
    latest.current = { user, refreshPersonalData };
  }, [user, refreshPersonalData]);
  const owner = user.id;
  const key = `file-import-result-v1:${owner}`;
  useEffect(() => {
    let timer, request, knownResult;
    let active = true;
    const current = () => active && useAuthStore.getState().user?.id === owner;
    try {
      knownResult = localStorage.getItem(key);
    } catch {
      /* optional */
    }
    async function poll(event) {
      clearTimeout(timer);
      request?.abort();
      if (document.hidden || !current()) return;
      const operation = new AbortController();
      request = operation;
      const stale = () => !current() || operation.signal.aborted;
      try {
        const rows = (await listFileImports(owner, operation.signal)).filter((row) => row.state !== 'cancelled');
        if (stale()) return;
        setJobs(rows);
        setOffline(false);
        const job = rows[0];
        if (!job) return;
        if (event?.type === FILE_JOB_EVENT) {
          setCollapsed(false);
          setDismissed('');
        }
        if (isActiveFileImport(job.state)) {
          timer = setTimeout(poll, job.state === 'running' ? 3000 : 6000);
          return;
        }
        if (job.upload_id === knownResult) {
          if (!workspace) setDismissed(job.upload_id);
          return;
        }
        setCollapsed(false);
        if (job.inserted || job.existing || job.state === 'completed') {
          const refreshed = await latest.current.refreshPersonalData(latest.current.user, {
            kind: 'mutation',
            reason: 'file_import_complete',
          });
          if (stale()) return;
          if (refreshed?.ok === false && !refreshed.stale) throw new Error('refresh_failed');
        }
        knownResult = job.upload_id;
        try {
          localStorage.setItem(key, knownResult);
        } catch {
          /* keep the result in memory */
        }
      } catch {
        if (stale()) return;
        setOffline(true);
        timer = setTimeout(poll, 15000);
      }
    }
    void poll();
    window.addEventListener(FILE_JOB_EVENT, poll);
    document.addEventListener('visibilitychange', poll);
    return () => {
      active = false;
      clearTimeout(timer);
      request?.abort();
      window.removeEventListener(FILE_JOB_EVENT, poll);
      document.removeEventListener('visibilitychange', poll);
    };
  }, [owner, key, workspace]);
  const job = jobs[0];
  if (!job && !(offline && workspace)) return null;
  if (job && dismissed === job.upload_id && !isActiveFileImport(job.state) && !workspace) return null;
  const running = job && isActiveFileImport(job.state);
  const Icon = running ? FileUp : job?.state === 'completed' ? CheckCircle2 : AlertTriangle;
  const heading = running
    ? en
      ? 'File import'
      : '文件导入'
    : job?.state === 'completed'
      ? en
        ? 'Import complete'
        : '导入完成'
      : en
        ? 'Import needs attention'
        : '导入待处理';
  const Toggle = collapsed ? ChevronUp : ChevronDown;
  return (
    <aside className="fixed right-3 bottom-24 md:bottom-6 z-40 max-w-[calc(100vw-1.5rem)] w-80 border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 text-slate-900 dark:text-zinc-100 shadow-lg p-3 text-sm">
      <div className="flex items-center gap-2">
        <button
          type="button"
          className="flex flex-1 items-center gap-2 font-semibold"
          aria-expanded={!collapsed}
          onClick={() => setCollapsed((value) => !value)}
        >
          <Icon size={17} />
          {heading}
          <Toggle size={16} />
        </button>
        {job && !running && !workspace && (
          <button type="button" aria-label={en ? 'Close' : '关闭'} onClick={() => setDismissed(job.upload_id)}>
            <X size={18} />
          </button>
        )}
      </div>
      {!collapsed && (
        <div className="mt-2 space-y-2 max-h-[40vh] overflow-auto">
          {job && <p role="status">{message(job, en)}</p>}
          {offline && <p>{en ? 'Could not refresh. Retrying…' : '刷新失败，正在自动重试…'}</p>}
          {job?.state === 'uploading' && (
            <button
              type="button"
              className="underline"
              onClick={() => cancelPartialUpload(owner, job.upload_id).catch(() => setOffline(true))}
            >
              {en ? 'Cancel incomplete upload' : '取消未完成的上传'}
            </button>
          )}
          {workspace && jobs.length > 1 && (
            <button type="button" className="underline" onClick={() => setExpanded((v) => !v)}>
              {en ? 'Recent imports' : '最近导入'}
            </button>
          )}
          {workspace &&
            expanded &&
            jobs.slice(1).map((row) => (
              <p key={row.upload_id} className="border-t pt-1 text-xs">
                <time>{new Date(row.created_at).toLocaleString(locale)}</time> · {message(row, en)}
              </p>
            ))}
        </div>
      )}
    </aside>
  );
}

export default function FileImportStatus({ user, refreshPersonalData }) {
  return user?.id && fileJobsEnabled() ? (
    <OwnerStatus key={user.id} user={user} refreshPersonalData={refreshPersonalData} />
  ) : null;
}
