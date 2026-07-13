import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useI18n } from '@socialsim/ui';
import type { ServiceId, ServiceMeta } from '../../main/types.js';

/**
 * 服务日志面板（原 studio 日志坞并入）：server/client/simulator 三服务的实时 stdout，
 * 按服务与级别（全部/WARN+/ERROR）筛看。自订阅 window.host 的日志流，独立于控制中心面板。
 */

const LOG_ENTRY_CAP = 4000;
const LOG_RENDER_CAP = 1500;

type LogTab = 'all' | ServiceId;
type LevelFilter = 'all' | 'warn' | 'error';

export function ServiceLogsPanel(): ReactNode {
  const { t } = useI18n();
  const [services, setServices] = useState<ServiceMeta[]>([]);
  const [entries, setEntries] = useState<{ svc: ServiceId; chunk: string }[]>([]);
  const [tab, setTab] = useState<LogTab>('all');
  const [level, setLevel] = useState<LevelFilter>('all');
  const [autoscroll, setAutoscroll] = useState(true);
  const bodyRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let alive = true;
    void (async () => {
      const svcs = await window.host.listServices();
      if (!alive) return;
      setServices(svcs);
      const seeded: { svc: ServiceId; chunk: string }[] = [];
      for (const svc of svcs) for (const chunk of await window.host.getLogs(svc.id)) seeded.push({ svc: svc.id, chunk });
      if (!alive) return;
      setEntries(seeded.slice(-LOG_ENTRY_CAP));
    })();
    const offLog = window.host.onLog((p) =>
      setEntries((prev) => {
        const next = [...prev, { svc: p.id, chunk: p.chunk }];
        return next.length > LOG_ENTRY_CAP ? next.slice(next.length - LOG_ENTRY_CAP) : next;
      }),
    );
    return () => {
      alive = false;
      offLog();
    };
  }, []);

  const counts = useMemo(() => {
    const c: Record<string, number> = {};
    for (const e of entries) c[e.svc] = (c[e.svc] ?? 0) + 1;
    return c;
  }, [entries]);

  const rows = useMemo(() => buildLogRows(entries, tab, level), [entries, tab, level]);

  useEffect(() => {
    if (autoscroll && bodyRef.current) bodyRef.current.scrollTop = bodyRef.current.scrollHeight;
  }, [rows, autoscroll]);

  return (
    <div className="flex h-full flex-col min-h-0 text-(--text)">
      <div className="flex h-[38px] shrink-0 flex-wrap items-center gap-1 px-3 border-b border-(--border)">
        <span className="mr-2 text-xs font-semibold">{t('home.log.title')}</span>
        <LogTabBtn label={t('home.log.all')} on={tab === 'all'} onClick={() => setTab('all')} />
        {services.map((s) => (
          <LogTabBtn key={s.id} label={t(`home.${s.labelKey}`)} count={counts[s.id] ?? 0} on={tab === s.id} onClick={() => setTab(s.id)} />
        ))}
        <span className="flex-1" />
        <select value={level} onChange={(e) => setLevel(e.target.value as LevelFilter)} className="rounded-md px-1.5 py-0.5 text-[11px] bg-(--card) border border-(--border) text-(--text)">
          <option value="all">{t('home.log.levelAll')}</option>
          <option value="warn">{t('home.log.levelWarn')}</option>
          <option value="error">{t('home.log.levelError')}</option>
        </select>
        <label className="flex items-center gap-1.5 px-1 text-[11px] text-(--text-dim)">
          <input type="checkbox" checked={autoscroll} onChange={(e) => setAutoscroll(e.target.checked)} />
          {t('home.log.autoscroll')}
        </label>
        <button onClick={() => setEntries([])} className="rounded-md px-2 py-0.5 text-[11px] border border-(--border) bg-(--card)">
          {t('home.log.clear')}
        </button>
      </div>
      <div ref={bodyRef} className="min-h-0 flex-1 overflow-auto px-3 py-1.5" style={{ font: "12px/1.55 'Cascadia Code','Consolas',monospace" }}>
        {rows.length ? rows.map((r, i) => <LogRow key={i} row={r} showSrc={tab === 'all'} />) : <span className="text-(--text-dim)">{t('home.log.empty')}</span>}
      </div>
    </div>
  );
}

function LogTabBtn({ label, count, on, onClick }: { label: string; count?: number; on: boolean; onClick: () => void }) {
  return (
    <button onClick={onClick} className="rounded-[7px] px-2.5 py-1 text-xs" style={{ background: on ? 'var(--elev)' : 'transparent', color: on ? 'var(--text)' : 'var(--text-dim)' }}>
      {label}
      {count != null && count > 0 && <span className="ml-1.5 inline-block min-w-[15px] rounded-lg px-1 text-center text-[10px] bg-(--card) text-(--text-dim)">{count > 999 ? '999+' : count}</span>}
    </button>
  );
}

function LogRow({ row, showSrc }: { row: ParsedRow; showSrc: boolean }) {
  return (
    <div className="flex gap-2.5 whitespace-pre-wrap break-all" style={{ opacity: row.dim ? 0.55 : 1 }}>
      {row.ts && <span className="shrink-0 text-(--text-dim)">{row.ts}</span>}
      {row.tag && <span className="w-11 shrink-0 font-bold" style={{ color: row.color }}>{row.tag}</span>}
      {showSrc && <span className="w-[52px] shrink-0 text-(--c3)">{row.svc}</span>}
      <span style={{ color: row.tag ? 'var(--text)' : row.color }}>{row.text}</span>
    </div>
  );
}

// ── 日志解析 ─────────────────────────────────────────
const LEVEL: Record<number, { tag: string; color: string }> = {
  10: { tag: 'TRACE', color: 'var(--text-dim)' },
  20: { tag: 'DEBUG', color: 'var(--text-dim)' },
  30: { tag: 'INFO', color: 'var(--good)' },
  40: { tag: 'WARN', color: 'var(--warn)' },
  50: { tag: 'ERROR', color: 'var(--crit)' },
  60: { tag: 'FATAL', color: 'var(--crit)' },
};

interface PinoLine {
  level?: number;
  time?: number;
  msg?: unknown;
  req?: { method?: string; url?: string };
  res?: { statusCode?: number };
  responseTime?: number;
  err?: { message?: string };
}

interface ParsedLine {
  ts?: string;
  tag?: string;
  color: string;
  text: string;
  dim?: boolean;
}
interface ParsedRow extends ParsedLine {
  svc: ServiceId;
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function parseLine(line: string): ParsedLine {
  if (line.startsWith('[app]')) return { color: 'var(--accent)', tag: 'APP', text: line.replace(/^\[app\]\s*/, '') };
  const s = line.trim();
  if (s.startsWith('{') && s.endsWith('}')) {
    try {
      const o = JSON.parse(s) as PinoLine;
      if (typeof o.level === 'number') {
        const lv = LEVEL[o.level] ?? { tag: String(o.level), color: 'var(--text)' };
        let ts: string | undefined;
        if (typeof o.time === 'number') {
          const d = new Date(o.time);
          ts = `${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
        }
        const parts: string[] = [];
        if (o.msg != null) parts.push(String(o.msg));
        if (o.req) parts.push(`${o.req.method ?? ''} ${o.req.url ?? ''}`.trim());
        if (o.res?.statusCode != null) parts.push(`→ ${o.res.statusCode}`);
        if (typeof o.responseTime === 'number') parts.push(`${o.responseTime.toFixed(1)}ms`);
        if (o.err?.message) parts.push(o.err.message);
        const base: ParsedLine = { tag: lv.tag, color: lv.color, text: parts.join('  '), dim: o.level < 30 };
        return ts !== undefined ? { ...base, ts } : base;
      }
    } catch {
      /* 非 JSON，按纯文本 */
    }
  }
  // 自带 [HH:MM:SS] [TAG] 前缀的行（模拟器 logger）：抽时间戳 + 按内容判级，套与 pino 同款样式（时间戳/级别标签/配色）。
  const tagged = line.match(/^\[(\d{2}:\d{2}:\d{2})\]\s*\[[^\]]*\]\s*([\s\S]*)$/);
  if (tagged) {
    const ts = tagged[1]!;
    const text = tagged[2]!;
    const err = LEVEL[50]!;
    const warn = LEVEL[40]!;
    const info = LEVEL[30]!;
    if (/(error|fatal|EADDRINUSE|cannot|refused|failed|崩溃|异常)/i.test(text)) return { ts, tag: err.tag, color: err.color, text };
    if (/(warn|retry|down\?|超时|失败|无法|未就绪)/i.test(text)) return { ts, tag: warn.tag, color: warn.color, text };
    return { ts, tag: info.tag, color: info.color, text };
  }
  if (/(error|EADDRINUSE|in use|failed|cannot|refused)/i.test(line)) return { tag: 'ERROR', color: 'var(--crit)', text: line };
  if (/\bwarn/i.test(line)) return { tag: 'WARN', color: 'var(--warn)', text: line };
  return { color: 'var(--text)', text: line };
}

function buildLogRows(entries: { svc: ServiceId; chunk: string }[], tab: LogTab, level: LevelFilter): ParsedRow[] {
  const rows: ParsedRow[] = [];
  for (const e of entries) {
    if (tab !== 'all' && e.svc !== tab) continue;
    for (const raw of e.chunk.split('\n')) {
      if (!raw) continue;
      const p = parseLine(raw);
      if (level === 'warn' && !(p.tag === 'WARN' || p.tag === 'ERROR' || p.tag === 'FATAL')) continue;
      if (level === 'error' && !(p.tag === 'ERROR' || p.tag === 'FATAL')) continue;
      rows.push({ ...p, svc: e.svc });
    }
  }
  return rows.length > LOG_RENDER_CAP ? rows.slice(rows.length - LOG_RENDER_CAP) : rows;
}
