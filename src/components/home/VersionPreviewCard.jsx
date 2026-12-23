import React, { useEffect, useState } from 'react';
import { ArrowUpRight, Radio } from 'lucide-react';
import { useI18n } from '../../i18n/index.js';
import { ACTIVE_VERSION_PREVIEW } from '../../constants/versionPreview.js';
import './versionPreviewCard.css';

export default function VersionPreviewCard({ preview = ACTIVE_VERSION_PREVIEW }) {
  const { isEnglish } = useI18n();
  const tt = (zh, en) => isEnglish ? en : zh;
  const [now, setNow] = useState(Date.now);
  const broadcastAt = new Date(preview.startsAt);
  const title = (isEnglish ? preview.titleEn : preview.title) || tt('版本前瞻', 'Version preview');
  const dateParts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).formatToParts(broadcastAt);
  const date = Object.fromEntries(dateParts.map(({ type, value }) => [type, value]));
  const remaining = Math.max(0, Math.ceil((broadcastAt.getTime() - now) / 1000));
  const started = remaining === 0;
  useEffect(() => {
    if (started) return undefined;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [started, preview.startsAt]);
  const parts = [
    Math.floor(remaining / 86400),
    Math.floor(remaining / 3600) % 24,
    Math.floor(remaining / 60) % 60,
    remaining % 60,
  ];

  return (
    <article className="version-preview" aria-label={title} data-preview-state={started ? 'started' : 'upcoming'}>
      <div className="version-preview__art" lang={isEnglish ? 'en' : 'zh-CN'}>
        <svg className="version-preview__wings" viewBox="0 0 600 360" fill="none" preserveAspectRatio="xMidYMid slice" aria-hidden="true">
          <g stroke="#376cbb" opacity=".38">
            <circle cx="300" cy="180" r="158" strokeDasharray="1 6" strokeWidth="7" />
            <circle cx="300" cy="180" r="150" strokeWidth=".6" />
            <circle cx="300" cy="180" r="120" strokeDasharray="76 25 4 23" />
          </g>
          {[0, 180].map(angle => <g key={angle} transform={`rotate(${angle} 300 180)`}>
            <path fill="#fff" d="M-20 60 144 85 304 180 170 157 28 125Z" />
            <path fill="#8ea3c2" opacity=".5" d="M-20 68 147 93 241 147 0 94Z" />
            <path stroke="#6883b4" opacity=".5" d="m0 103 131 32 8-5 72 17m-195-34 31 10 10-2 26 13" />
            <path fill="#fafcff" d="M297 190 312 0 399-28 355 76Z" />
            <path fill="#a4b5ce" opacity=".65" d="m308 144 13-150 68-13-49 84Z" />
            <path fill="#508df8" opacity=".36" d="M292 179 387 84 426 75Z" />
            <path fill="#103bb1" d="m479 45 9-27-2 24 20-7-19 12-1 18-5-16-10 2zM509 87l20-16-13 17 9 2-17 1-7-14z" />
          </g>)}
        </svg>
        <div className="version-preview__brand" aria-hidden="true">ARKNIGHTS<br /><b>ENDFIELD</b></div>
        <div className="version-preview__lockup">
          <div className="version-preview__edition">{tt('周年庆典', '1ST ANNIVERSARY')}</div>
          <div className="version-preview__program-mark uppercase">
            <b>{preview.versionNumber}</b>{tt(preview.versionLabel, preview.versionLabelEn)}
          </div>
          <h3 aria-label={title}>{tt('前瞻特别节目', 'SPECIAL PROGRAM')}</h3>
        </div>
        <div className="version-preview__art-footer" aria-hidden="true"><b>1<sup>ST</sup></b> ENDFIELD INDUSTRIES</div>
      </div>
      <div className="version-preview__details">
        <div className="version-preview__schedule">
          <span className="version-preview__eyebrow">{tt(`${preview.versionNumber} ${preview.versionLabel}前瞻`, 'ANNIVERSARY LIVE')}</span>
          <time dateTime={preview.startsAt}><b>{date.month}.{date.day}</b><span>{date.hour}:{date.minute}</span><small>{tt('北京时间', 'UTC+8')} · {date.year}</small></time>
        </div>
        <div className="version-preview__countdown">
          {!started && <span className="version-preview__countdown-label">{tt('距离开播', 'STARTS IN')}</span>}
          {remaining > 0 ? (
            <div className="version-preview__clock" role="timer" aria-label={tt('距离前瞻播出', 'Until the special program')}>
              {parts.map((part, index) => <span key={index}>
                <b>{String(part).padStart(2, '0')}</b>
                <small>{(isEnglish ? ['DAYS', 'HRS', 'MIN', 'SEC'] : ['天', '时', '分', '秒'])[index]}</small>
              </span>)}
            </div>
          ) : <p className="version-preview__started">{tt('已到播出时间', 'Broadcast time reached')}</p>}
        </div>
        <a href={preview.liveUrl} target="_blank" rel="noopener noreferrer">
          <Radio size={13} />{tt('B站直播间', 'Bilibili live')}<ArrowUpRight size={13} />
        </a>
      </div>
    </article>
  );
}
