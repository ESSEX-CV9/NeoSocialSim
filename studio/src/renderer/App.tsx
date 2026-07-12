import { useEffect, useMemo, useRef, useState } from 'react';
import { useI18n } from './i18n/I18nContext';
import type { Locale, MessageKey } from './i18n/messages';
import { DEFAULT_PORTS, type PortMap, type ServiceId, type ServiceMeta, type ServiceStatus, type StatusPayload } from '../common/types';

const STATUS_COLOR: Record<ServiceStatus, string> = {
  stopped: 'var(--dim)',
  starting: 'var(--amber)',
  running: 'var(--green)',
  crashed: 'var(--red)',
};

const RENDER_LOG_CAP = 2000;

export function App() {
  const { t } = useI18n();
  // preload 未挂上（window.studio 缺失）：给明确指引而非黑屏。改 main/preload 后需完全重启 dev:studio。
  if (typeof window === 'undefined' || !window.studio) {
    return (
      <div className="flex h-full items-center justify-center p-8 text-center">
        <div className="max-w-md">
          <div className="text-sm font-medium" style={{ color: 'var(--amber)' }}>
            {t('error.preloadMissing.title')}
          </div>
          <div className="mt-2 text-xs leading-relaxed" style={{ color: 'var(--dim)' }}>
            {t('error.preloadMissing.body')}
          </div>
        </div>
      </div>
    );
  }
  return <StudioApp />;
}

function StudioApp() {
  const { t, locale, setLocale } = useI18n();
  const [services, setServices] = useState<ServiceMeta[]>([]);
  const [statuses, setStatuses] = useState<Record<string, StatusPayload>>({});
  const [logs, setLogs] = useState<Record<string, string[]>>({});
  const [selected, setSelected] = useState<ServiceId | null>(null);
  const [autoscroll, setAutoscroll] = useState(true);
  const [ports, setPorts] = useState<PortMap>(DEFAULT_PORTS);
  const logRef = useRef<HTMLDivElement>(null);

  // 改某服务端口：写内存 + 持久化（studio-config.json）。运行中禁改由卡片按钮/输入的 disabled 保证。
  const changePort = (id: ServiceId, value: number) => {
    setPorts((prev) => {
      const next = { ...prev, [id]: value };
      void window.studio.setConfig({ ports: next });
      return next;
    });
  };

  // 初次挂载：拉服务清单 + 端口配置 + 现状 + 各服务已缓冲日志，并订阅状态/日志推送。
  useEffect(() => {
    let alive = true;
    void (async () => {
      const svcs = await window.studio.listServices();
      if (!alive) return;
      setServices(svcs);
      setSelected((cur) => cur ?? svcs[0]?.id ?? null);

      const cfg = await window.studio.getConfig();
      if (!alive) return;
      setPorts(cfg.ports);

      const st = await window.studio.getStatuses();
      if (!alive) return;
      setStatuses(Object.fromEntries(st.map((s) => [s.id, s])));

      const seeded: Record<string, string[]> = {};
      for (const svc of svcs) seeded[svc.id] = await window.studio.getLogs(svc.id);
      if (!alive) return;
      setLogs(seeded);
    })();

    const offStatus = window.studio.onStatus((p) => setStatuses((prev) => ({ ...prev, [p.id]: p })));
    const offLog = window.studio.onLog((p) =>
      setLogs((prev) => {
        const next = [...(prev[p.id] ?? []), p.chunk];
        if (next.length > RENDER_LOG_CAP) next.splice(0, next.length - RENDER_LOG_CAP);
        return { ...prev, [p.id]: next };
      }),
    );
    return () => {
      alive = false;
      offStatus();
      offLog();
    };
  }, []);

  // 选中服务日志变化时自动滚到底。
  const selectedLog = selected ? (logs[selected] ?? []) : [];
  useEffect(() => {
    if (autoscroll && logRef.current) logRef.current.scrollTop = logRef.current.scrollHeight;
  }, [selectedLog, autoscroll]);

  const selectedMeta = useMemo(() => services.find((s) => s.id === selected) ?? null, [services, selected]);

  return (
    <div className="flex h-full flex-col" style={{ background: 'var(--bg)' }}>
      {/* 顶栏 */}
      <header
        className="flex items-center justify-between px-4 py-3"
        style={{ borderBottom: '1px solid var(--border)', background: 'var(--panel2)' }}
      >
        <div className="flex items-baseline gap-2">
          <span className="text-[15px] font-semibold">{t('app.title')}</span>
          <span style={{ color: 'var(--dim)' }}>{t('app.subtitle')}</span>
        </div>
        <div className="flex gap-1">
          {(['zh-CN', 'en'] as Locale[]).map((lc) => (
            <button
              key={lc}
              onClick={() => setLocale(lc)}
              className="rounded px-2 py-1 text-xs"
              style={{
                background: locale === lc ? 'var(--chip)' : 'transparent',
                color: locale === lc ? 'var(--text)' : 'var(--dim)',
              }}
            >
              {t(lc === 'zh-CN' ? 'lang.zh' : 'lang.en')}
            </button>
          ))}
        </div>
      </header>

      <div className="flex min-h-0 flex-1">
        {/* 左：服务卡片 */}
        <div
          className="flex w-[340px] shrink-0 flex-col gap-2 overflow-y-auto p-3"
          style={{ borderRight: '1px solid var(--border)' }}
        >
          {services.map((svc) => (
            <ServiceCard
              key={svc.id}
              meta={svc}
              state={statuses[svc.id]}
              port={ports[svc.id]}
              clientPort={ports.client}
              active={selected === svc.id}
              onSelect={() => setSelected(svc.id)}
              onPortChange={(v) => changePort(svc.id, v)}
            />
          ))}
        </div>

        {/* 右：日志 */}
        <div className="flex min-w-0 flex-1 flex-col">
          <div
            className="flex items-center justify-between px-3 py-2"
            style={{ borderBottom: '1px solid var(--border)', background: 'var(--panel2)' }}
          >
            <span className="text-xs font-medium">
              {t('log.title')}
              {selectedMeta ? ` · ${t(selectedMeta.labelKey as MessageKey)}` : ''}
            </span>
            <div className="flex items-center gap-3 text-xs" style={{ color: 'var(--dim)' }}>
              <button
                onClick={() => selected && setLogs((prev) => ({ ...prev, [selected]: [] }))}
                className="rounded px-2 py-0.5"
                style={{ background: 'var(--chip)', color: 'var(--text)' }}
              >
                {t('log.clear')}
              </button>
              <label className="flex items-center gap-1.5">
                <input type="checkbox" checked={autoscroll} onChange={(e) => setAutoscroll(e.target.checked)} />
                {t('log.autoscroll')}
              </label>
            </div>
          </div>
          <div
            ref={logRef}
            className="min-h-0 flex-1 overflow-auto p-2 text-[12px] leading-relaxed"
            style={{ fontFamily: "'Cascadia Code', 'Consolas', monospace" }}
          >
            {selectedLog.length ? (
              <LogLines chunks={selectedLog} />
            ) : (
              <span style={{ color: 'var(--dim)' }}>{t('log.empty')}</span>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

function ServiceCard({
  meta,
  state,
  port,
  clientPort,
  active,
  onSelect,
  onPortChange,
}: {
  meta: ServiceMeta;
  state: StatusPayload | undefined;
  port: number;
  clientPort: number;
  active: boolean;
  onSelect: () => void;
  onPortChange: (value: number) => void;
}) {
  const { t } = useI18n();
  const status: ServiceStatus = state?.status ?? 'stopped';
  const external = state?.external ?? false;

  const canStart = status === 'stopped' || status === 'crashed';
  const canStop = status === 'running' || status === 'starting';
  const canRestart = (status === 'running' || status === 'crashed') && !external;
  const portLocked = status === 'running' || status === 'starting'; // 运行/启动中不能改端口

  return (
    <div
      onClick={onSelect}
      className="cursor-pointer rounded-lg p-3"
      style={{
        background: 'var(--panel)',
        border: `1px solid ${active ? 'var(--blue)' : 'var(--border)'}`,
      }}
    >
      <div className="flex items-center gap-2">
        <span
          className="inline-block h-2.5 w-2.5 shrink-0 rounded-full"
          style={{ background: STATUS_COLOR[status] }}
        />
        <span className="text-sm font-medium">{t(meta.labelKey as MessageKey)}</span>
        <span className="ml-auto text-[11px]" style={{ color: 'var(--dim)' }}>
          {t((external ? 'status.external' : `status.${status}`) as MessageKey)}
        </span>
      </div>

      <div
        className="mt-1 flex items-center gap-2 pl-[18px] text-[11px]"
        style={{ color: 'var(--dim)' }}
        onClick={(e) => e.stopPropagation()}
      >
        <span>{t(meta.descKey as MessageKey)}</span>
        <span className="ml-auto flex items-center gap-1">
          {t('port.label')}
          <PortInput value={port} disabled={portLocked} onCommit={onPortChange} />
        </span>
      </div>
      {portLocked && (
        <div className="mt-0.5 pl-[18px] text-right text-[10px]" style={{ color: 'var(--dim)' }}>
          {t('port.lockedHint')}
        </div>
      )}

      <div className="mt-2 flex gap-1.5 pl-[18px]" onClick={(e) => e.stopPropagation()}>
        <ActionBtn label={t('action.start')} disabled={!canStart} onClick={() => window.studio.start(meta.id)} />
        <ActionBtn label={t('action.stop')} disabled={!canStop} onClick={() => window.studio.stop(meta.id)} />
        <ActionBtn
          label={t('action.restart')}
          disabled={!canRestart}
          onClick={() => window.studio.restart(meta.id)}
        />
        {meta.id === 'client' && status === 'running' && (
          <ActionBtn
            label={t('action.openWeb')}
            onClick={() => window.studio.openExternal(`http://localhost:${clientPort}`)}
          />
        )}
      </div>

      {external && (
        <div className="mt-1.5 pl-[18px] text-[11px]" style={{ color: 'var(--amber)' }}>
          {t('hint.externalRunning')}
        </div>
      )}
    </div>
  );
}

/** 端口输入：本地编辑，失焦/回车时校验（1–65535）后提交；非法或空则回退原值。 */
function PortInput({
  value,
  disabled,
  onCommit,
}: {
  value: number;
  disabled: boolean;
  onCommit: (value: number) => void;
}) {
  const [draft, setDraft] = useState(String(value));
  useEffect(() => setDraft(String(value)), [value]);

  const commit = () => {
    const n = Math.floor(Number(draft));
    if (Number.isInteger(n) && n >= 1 && n <= 65535 && n !== value) onCommit(n);
    else setDraft(String(value));
  };

  return (
    <input
      value={draft}
      disabled={disabled}
      inputMode="numeric"
      onChange={(e) => setDraft(e.target.value.replace(/[^0-9]/g, ''))}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === 'Enter') e.currentTarget.blur();
      }}
      className="w-14 rounded px-1.5 py-0.5 text-center text-[11px] tabular-nums outline-none"
      style={{
        background: disabled ? 'transparent' : 'var(--panel2)',
        border: `1px solid ${disabled ? 'transparent' : 'var(--border)'}`,
        color: disabled ? 'var(--dim)' : 'var(--text)',
      }}
    />
  );
}

function ActionBtn({
  label,
  disabled,
  onClick,
}: {
  label: string;
  disabled?: boolean;
  onClick: () => void;
}) {
  return (
    <button
      disabled={disabled}
      onClick={onClick}
      className="rounded px-2.5 py-1 text-xs"
      style={{
        background: disabled ? 'transparent' : 'var(--chip)',
        color: disabled ? 'var(--dim)' : 'var(--text)',
        opacity: disabled ? 0.5 : 1,
        cursor: disabled ? 'default' : 'pointer',
      }}
    >
      {label}
    </button>
  );
}

// ── 日志解析与着色 ──────────────────────────────────────────────
// 服务日志混两类：pino JSON（后端/带 level+time）与纯文本（vite/tsx/模拟器）。
// pino 行拆成 时间 + 分级色标 + 正文；纯文本原样；studio 自己的 [studio] 行高亮。

const MAX_RENDER_LINES = 1500;

const LEVEL: Record<number, { tag: string; color: string }> = {
  10: { tag: 'TRACE', color: 'var(--dim)' },
  20: { tag: 'DEBUG', color: 'var(--dim)' },
  30: { tag: 'INFO', color: 'var(--green)' },
  40: { tag: 'WARN', color: 'var(--amber)' },
  50: { tag: 'ERROR', color: 'var(--red)' },
  60: { tag: 'FATAL', color: 'var(--red)' },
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

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function parseLine(line: string): ParsedLine {
  if (line.startsWith('[studio]')) return { color: 'var(--blue)', text: line };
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
      /* 不是 JSON，按纯文本 */
    }
  }
  return { color: 'var(--text)', text: line };
}

function LogLines({ chunks }: { chunks: string[] }) {
  const lines = useMemo(() => {
    const all = chunks.join('').split('\n');
    return all.length > MAX_RENDER_LINES ? all.slice(all.length - MAX_RENDER_LINES) : all;
  }, [chunks]);
  return (
    <>
      {lines.map((line, i) => (line === '' ? null : <LogRow key={i} line={line} />))}
    </>
  );
}

function LogRow({ line }: { line: string }) {
  const p = parseLine(line);
  return (
    <div className="flex gap-2 whitespace-pre-wrap break-all">
      {p.ts && (
        <span className="shrink-0 tabular-nums" style={{ color: 'var(--dim)' }}>
          {p.ts}
        </span>
      )}
      {p.tag && (
        <span className="w-12 shrink-0 font-semibold" style={{ color: p.color }}>
          {p.tag}
        </span>
      )}
      <span style={{ color: p.tag ? 'var(--text)' : p.color, opacity: p.dim ? 0.6 : 1 }}>{p.text}</span>
    </div>
  );
}
