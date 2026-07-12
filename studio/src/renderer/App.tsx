import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { LlmConfigPanel, UsagePanel, useTheme, PALETTES } from '@socialsim/ui';
import { useI18n } from './i18n/I18nContext';
import { studioLlmApi } from './llm-api';
import type { MessageKey } from './i18n/messages';
import {
  DEFAULT_PORTS,
  type ActiveWorld,
  type PortMap,
  type ServiceId,
  type ServiceMeta,
  type ServiceStatus,
  type SnapshotInfo,
  type StatusPayload,
  type WorldSummary,
} from '../common/types';

type Section = 'overview' | 'worlds' | 'settings';
type LogTab = 'all' | ServiceId;
type LevelFilter = 'all' | 'warn' | 'error';

const LOG_ENTRY_CAP = 4000;
const LOG_RENDER_CAP = 1500;

const STATUS_COLOR: Record<ServiceStatus, string> = {
  stopped: 'var(--text-dim)',
  starting: 'var(--warn)',
  running: 'var(--good)',
  crashed: 'var(--crit)',
};

export function App() {
  const { t } = useI18n();
  // preload 未挂上（window.studio 缺失）：给明确指引而非黑屏。改 main/preload 后需完全重启 dev:studio。
  if (typeof window === 'undefined' || !window.studio) {
    return (
      <div className="flex h-full items-center justify-center p-8 text-center">
        <div className="max-w-md">
          <div className="text-sm font-medium" style={{ color: 'var(--warn)' }}>
            {t('error.preloadMissing.title')}
          </div>
          <div className="mt-2 text-xs leading-relaxed" style={{ color: 'var(--text-dim)' }}>
            {t('error.preloadMissing.body')}
          </div>
        </div>
      </div>
    );
  }
  return <StudioApp />;
}

function StudioApp() {
  const { t } = useI18n();
  const [services, setServices] = useState<ServiceMeta[]>([]);
  const [statuses, setStatuses] = useState<Record<string, StatusPayload>>({});
  const [ports, setPorts] = useState<PortMap>(DEFAULT_PORTS);
  const [section, setSection] = useState<Section>('overview');
  const [entries, setEntries] = useState<{ svc: ServiceId; chunk: string }[]>([]);
  const [activeWorld, setActiveWorld] = useState<ActiveWorld | null>(null);

  const changePort = (id: ServiceId, value: number) => {
    setPorts((prev) => {
      const next = { ...prev, [id]: value };
      void window.studio.setConfig({ ports: next });
      return next;
    });
  };

  useEffect(() => {
    let alive = true;
    void (async () => {
      const svcs = await window.studio.listServices();
      if (!alive) return;
      setServices(svcs);

      const cfg = await window.studio.getConfig();
      if (!alive) return;
      setPorts(cfg.ports);

      const st = await window.studio.getStatuses();
      if (!alive) return;
      setStatuses(Object.fromEntries(st.map((s) => [s.id, s])));

      const seeded: { svc: ServiceId; chunk: string }[] = [];
      for (const svc of svcs) for (const chunk of await window.studio.getLogs(svc.id)) seeded.push({ svc: svc.id, chunk });
      if (!alive) return;
      setEntries(seeded.slice(-LOG_ENTRY_CAP));
    })();

    const offStatus = window.studio.onStatus((p) => setStatuses((prev) => ({ ...prev, [p.id]: p })));
    const offLog = window.studio.onLog((p) =>
      setEntries((prev) => {
        const next = [...prev, { svc: p.id, chunk: p.chunk }];
        return next.length > LOG_ENTRY_CAP ? next.slice(next.length - LOG_ENTRY_CAP) : next;
      }),
    );
    return () => {
      alive = false;
      offStatus();
      offLog();
    };
  }, []);

  const runningCount = services.filter((s) => statuses[s.id]?.status === 'running').length;

  // 顶栏活动世界：轮询（后端起来才拿得到，起停之间自动跟随）。
  useEffect(() => {
    let alive = true;
    const load = () => void window.studio.activeWorld().then((w) => alive && setActiveWorld(w));
    load();
    const id = setInterval(load, 5000);
    return () => {
      alive = false;
      clearInterval(id);
    };
  }, []);

  return (
    <div className="flex h-full flex-col" style={{ background: 'var(--surface)' }}>
      <TopBar running={runningCount} activeWorld={activeWorld} />
      <div className="flex min-h-0 flex-1">
        <Rail section={section} onSelect={setSection} />
        <div className="flex min-w-0 flex-1 flex-col">
          <div className="min-h-0 flex-1 overflow-auto">
            {section === 'overview' && (
              <Overview
                services={services}
                statuses={statuses}
                ports={ports}
                running={runningCount}
                onPortChange={changePort}
              />
            )}
            {section === 'worlds' && <WorldsView />}
            {section === 'settings' && <SettingsView activeWorld={activeWorld} />}
          </div>
          <LogDock services={services} entries={entries} onClear={() => setEntries([])} />
        </div>
      </div>
    </div>
  );
}

// ── 顶栏 ─────────────────────────────────────────────
function TopBar({ running, activeWorld }: { running: number; activeWorld: ActiveWorld | null }) {
  const { t, locale, setLocale } = useI18n();
  const theme = useTheme(); // 在 <html> 打 data-palette/data-mode，驱动 theme.css 令牌（studio 顶栏常驻，调用一次即可）
  return (
    <header
      className="flex h-[52px] shrink-0 items-center gap-4 px-4"
      style={{ background: 'var(--card)', borderBottom: '1px solid var(--border)' }}
    >
      <div className="flex items-center gap-2.5">
        <span
          className="grid h-[22px] w-[22px] place-items-center rounded-md text-[13px]"
          style={{ background: 'linear-gradient(135deg,var(--accent),var(--c3))' }}
        >
          ◆
        </span>
        <span className="text-[15px] font-semibold">{t('app.title')}</span>
        <span className="text-xs" style={{ color: 'var(--text-dim)' }}>
          {t('app.subtitle')}
        </span>
      </div>
      <div
        className="flex items-center gap-2 rounded-lg px-2.5 py-1.5 text-xs"
        style={{ background: 'var(--card)', border: '1px solid var(--border)', color: 'var(--text-dim)' }}
      >
        {activeWorld && <span className="h-[7px] w-[7px] rounded-full" style={{ background: 'var(--good)' }} />}
        {t('topbar.world')}：
        <span style={{ color: activeWorld ? 'var(--text)' : 'var(--text-faint)' }}>
          {activeWorld ? activeWorld.name : t('topbar.noWorld')}
        </span>
      </div>
      <div className="flex-1" />
      <button
        onClick={() => void window.studio.startAll()}
        className="rounded-lg px-3 py-1.5 text-xs font-semibold"
        style={{ background: 'var(--accent)', color: '#fff' }}
      >
        ▶ {t('topbar.startAll')}
      </button>
      <button
        onClick={() => void window.studio.stopAll()}
        className="rounded-lg px-3 py-1.5 text-xs"
        style={{ border: '1px solid var(--border)', color: running ? 'var(--text)' : 'var(--text-dim)' }}
      >
        ■ {t('topbar.stopAll')}
      </button>
      {/* 主题：色板 + 明暗（与 editor 同一设计系统） */}
      <div className="flex items-center gap-0.5 rounded-lg px-1.5 py-1" style={{ border: '1px solid var(--border)' }} role="group" aria-label={t('topbar.theme')}>
        {PALETTES.map((p) => (
          <button
            key={p.id}
            onClick={() => theme.setPalette(p.id)}
            title={p.label}
            aria-pressed={theme.palette === p.id}
            className="grid h-5 w-5 place-items-center rounded"
            style={{ background: theme.palette === p.id ? 'var(--card)' : 'transparent' }}
          >
            <span className="h-3 w-3 rounded-full" style={{ background: p.swatch }} />
          </button>
        ))}
      </div>
      <button
        onClick={() => theme.setMode(theme.resolvedMode === 'dark' ? 'light' : 'dark')}
        title={theme.resolvedMode === 'dark' ? t('topbar.toLight') : t('topbar.toDark')}
        className="grid h-8 w-8 place-items-center rounded-lg text-sm"
        style={{ border: '1px solid var(--border)', color: 'var(--text-dim)' }}
      >
        <i className={theme.resolvedMode === 'dark' ? 'ri-moon-line' : 'ri-sun-line'} />
      </button>
      <div className="flex overflow-hidden rounded-lg" style={{ border: '1px solid var(--border)' }}>
        {(['zh-CN', 'en'] as const).map((lc) => (
          <button
            key={lc}
            onClick={() => setLocale(lc)}
            className="px-2.5 py-1.5 text-xs"
            style={{ background: locale === lc ? 'var(--card)' : 'transparent', color: locale === lc ? 'var(--text)' : 'var(--text-dim)' }}
          >
            {t(lc === 'zh-CN' ? 'lang.zh' : 'lang.en')}
          </button>
        ))}
      </div>
    </header>
  );
}

// ── 左 rail ──────────────────────────────────────────
function Rail({ section, onSelect }: { section: Section; onSelect: (s: Section) => void }) {
  const { t } = useI18n();
  const items: { id: Section; icon: string; key: MessageKey }[] = [
    { id: 'overview', icon: '▣', key: 'nav.overview' },
    { id: 'worlds', icon: '◍', key: 'nav.worlds' },
    { id: 'settings', icon: '⚙', key: 'nav.settings' },
  ];
  return (
    <div
      className="flex w-[76px] shrink-0 flex-col items-center gap-1 py-2.5"
      style={{ background: 'var(--card)', borderRight: '1px solid var(--border)' }}
    >
      {items.map((it) => {
        const on = section === it.id;
        return (
          <button
            key={it.id}
            onClick={() => onSelect(it.id)}
            className="flex w-[60px] flex-col items-center gap-1 rounded-[10px] py-2 text-[11px]"
            style={{
              background: on ? 'var(--elev)' : 'transparent',
              color: on ? 'var(--text)' : 'var(--text-dim)',
              border: `1px solid ${on ? 'var(--border)' : 'transparent'}`,
            }}
          >
            <span className="text-[19px] leading-none">{it.icon}</span>
            {t(it.key)}
          </button>
        );
      })}
      <div className="flex-1" />
      <div className="text-[10px]" style={{ color: 'var(--text-dim)' }}>
        v0.1
      </div>
    </div>
  );
}

// ── 总览 ─────────────────────────────────────────────
function Overview({
  services,
  statuses,
  ports,
  running,
  onPortChange,
}: {
  services: ServiceMeta[];
  statuses: Record<string, StatusPayload>;
  ports: PortMap;
  running: number;
  onPortChange: (id: ServiceId, v: number) => void;
}) {
  const { t } = useI18n();
  const base = services.find((s) => s.id === 'server');
  const deps = services.filter((s) => s.id !== 'server');

  const card = (svc: ServiceMeta, isBase: boolean) => (
    <ServiceCard
      key={svc.id}
      meta={svc}
      state={statuses[svc.id]}
      port={ports[svc.id]}
      clientPort={ports.client}
      isBase={isBase}
      onPortChange={(v) => onPortChange(svc.id, v)}
    />
  );

  return (
    <div className="p-6">
      <h2 className="text-lg font-semibold">{t('overview.title')}</h2>
      <p className="mb-5 mt-0.5 text-xs" style={{ color: 'var(--text-dim)' }}>
        {t('overview.lead')}
      </p>

      <HealthStrip total={services.length} running={running} clientPort={ports.client} />

      {base && (
        <>
          <SectionLabel text={t('section.base')} />
          <div className="mb-5">{card(base, true)}</div>
        </>
      )}
      <SectionLabel text={t('section.dependsBackend')} />
      <div className="grid grid-cols-3 gap-3">{deps.map((s) => card(s, false))}</div>
    </div>
  );
}

function SectionLabel({ text }: { text: string }) {
  return (
    <div className="mb-2.5 flex items-center gap-2 text-[11px] uppercase tracking-wide" style={{ color: 'var(--text-dim)' }}>
      {text}
      <span className="h-px flex-1" style={{ background: 'var(--border)' }} />
    </div>
  );
}

function HealthStrip({ total, running, clientPort }: { total: number; running: number; clientPort: number }) {
  const { t } = useI18n();
  const [uptime, setUptime] = useState('00:00:00');
  const startRef = useRef<number | null>(null);
  useEffect(() => {
    if (running > 0 && startRef.current === null) startRef.current = Date.now();
    if (running === 0) startRef.current = null;
  }, [running]);
  useEffect(() => {
    const id = setInterval(() => {
      const s = startRef.current;
      if (s === null) {
        setUptime('00:00:00');
        return;
      }
      const secs = Math.floor((Date.now() - s) / 1000);
      const h = String(Math.floor(secs / 3600)).padStart(2, '0');
      const m = String(Math.floor((secs % 3600) / 60)).padStart(2, '0');
      const ss = String(secs % 60).padStart(2, '0');
      setUptime(`${h}:${m}:${ss}`);
    }, 1000);
    return () => clearInterval(id);
  }, []);

  const pct = total ? Math.round((running / total) * 100) : 0;
  const color = running === total && total > 0 ? 'var(--good)' : running === 0 ? 'var(--crit)' : 'var(--warn)';
  const text = running === total && total > 0 ? t('health.allRunning') : running === 0 ? t('health.allStopped') : t('health.partial');

  return (
    <div
      className="mb-5 flex items-center gap-6 rounded-2xl p-4"
      style={{ background: 'linear-gradient(180deg,var(--surface),var(--card))', border: '1px solid var(--border)' }}
    >
      <div
        className="relative grid h-[58px] w-[58px] place-items-center rounded-full"
        style={{ background: `conic-gradient(${color} 0 ${pct}%, var(--elev) ${pct}% 100%)` }}
      >
        <span className="absolute rounded-full" style={{ inset: 7, background: 'var(--surface)' }} />
        <b className="relative text-[15px]">
          {running}/{total}
        </b>
      </div>
      <div>
        <div className="text-[15px] font-semibold">{text}</div>
        <div className="mt-1.5 flex gap-6 text-xs" style={{ color: 'var(--text-dim)' }}>
          <span>
            {t('health.uptime')} <b style={{ color: 'var(--text)' }}>{uptime}</b>
          </span>
          <span>
            {t('health.site')}{' '}
            <a
              onClick={() => void window.studio.openExternal(`http://localhost:${clientPort}`)}
              className="cursor-pointer"
              style={{ color: 'var(--accent)' }}
            >
              localhost:{clientPort} ↗
            </a>
          </span>
        </div>
      </div>
      <div className="ml-auto flex gap-2">
        <button
          onClick={() => void window.studio.startAll()}
          className="rounded-lg px-3 py-1.5 text-xs"
          style={{ border: '1px solid var(--border)', background: 'var(--card)' }}
        >
          ▶ {t('topbar.startAll')}
        </button>
        <button
          onClick={() => void window.studio.stopAll()}
          className="rounded-lg px-3 py-1.5 text-xs"
          style={{ border: '1px solid var(--border)' }}
        >
          ■ {t('topbar.stopAll')}
        </button>
      </div>
    </div>
  );
}

// ── 服务卡 ───────────────────────────────────────────
function ServiceCard({
  meta,
  state,
  port,
  clientPort,
  isBase,
  onPortChange,
}: {
  meta: ServiceMeta;
  state: StatusPayload | undefined;
  port: number;
  clientPort: number;
  isBase: boolean;
  onPortChange: (value: number) => void;
}) {
  const { t } = useI18n();
  const status: ServiceStatus = state?.status ?? 'stopped';
  const external = state?.external ?? false;
  const running = status === 'running' || status === 'starting';
  const canStart = status === 'stopped' || status === 'crashed';
  const canRestart = (status === 'running' || status === 'crashed') && !external;
  const portLocked = running;
  const isEditor = meta.id === 'editor';

  const dotShadow: Record<ServiceStatus, string> = {
    running: '0 0 0 3px rgba(0,186,124,.18)',
    starting: '0 0 0 3px rgba(245,166,35,.18)',
    crashed: '0 0 0 3px rgba(244,33,46,.18)',
    stopped: 'none',
  };

  return (
    <div
      className="rounded-xl p-[14px]"
      style={{
        background: isBase ? 'linear-gradient(180deg,var(--elev),var(--surface))' : 'var(--surface)',
        border: '1px solid var(--border)',
      }}
    >
      <div className="flex items-center gap-2.5">
        <span
          className="h-2.5 w-2.5 shrink-0 rounded-full"
          style={{
            background: STATUS_COLOR[status],
            boxShadow: dotShadow[status],
            animation: status === 'starting' ? 'studio-pulse 1s infinite' : undefined,
          }}
        />
        <span className="text-[13.5px] font-semibold">{t(meta.labelKey as MessageKey)}</span>
        <span
          className="ml-auto text-[11px]"
          style={{
            color:
              status === 'running'
                ? 'var(--good)'
                : status === 'crashed'
                  ? 'var(--crit)'
                  : status === 'starting'
                    ? 'var(--warn)'
                    : 'var(--text-dim)',
          }}
        >
          {t((external ? 'status.external' : `status.${status}`) as MessageKey)}
        </span>
      </div>
      <div className="ml-[18px] mt-0.5 text-[11.5px]" style={{ color: 'var(--text-dim)' }}>
        {t(meta.descKey as MessageKey)}
      </div>
      <div className="ml-[18px] mt-0.5 text-[10.5px]" style={{ color: 'var(--text-faint)' }}>
        {t(`svc.${meta.id}.dep` as MessageKey)}
      </div>

      <div className="ml-[18px] mt-3 flex items-center gap-1.5">
        <span className="flex items-center gap-1.5 text-[11px]" style={{ color: 'var(--text-dim)' }}>
          {t(isEditor ? 'port.backend' : 'port.label')}
          <PortInput value={port} disabled={portLocked} onCommit={onPortChange} />
        </span>
        <span className="flex-1" />
        {meta.id === 'client' && status === 'running' && (
          <a
            onClick={() => void window.studio.openExternal(`http://localhost:${clientPort}`)}
            className="cursor-pointer text-[11px]"
            style={{ color: 'var(--accent)' }}
          >
            {t('action.open')} ↗
          </a>
        )}
        {running ? (
          <MiniBtn label={t(isEditor ? 'action.close' : 'action.stop')} danger onClick={() => window.studio.stop(meta.id)} />
        ) : (
          <MiniBtn label={t('action.start')} accent disabled={!canStart} onClick={() => window.studio.start(meta.id)} />
        )}
        {canRestart && <MiniBtn label={t('action.restart')} onClick={() => window.studio.restart(meta.id)} />}
      </div>

      {external && (
        <div className="ml-[18px] mt-1.5 text-[11px]" style={{ color: 'var(--warn)' }}>
          {t('hint.externalRunning')}
        </div>
      )}
      {portLocked && (
        <div className="ml-[18px] mt-1 text-[10px]" style={{ color: 'var(--text-dim)' }}>
          {t('port.lockedHint')}
        </div>
      )}
    </div>
  );
}

function MiniBtn({
  label,
  disabled,
  accent,
  danger,
  onClick,
}: {
  label: string;
  disabled?: boolean;
  accent?: boolean;
  danger?: boolean;
  onClick: () => void;
}) {
  return (
    <button
      disabled={disabled}
      onClick={onClick}
      className="rounded-[7px] px-[9px] py-1 text-[11px]"
      style={{
        border: '1px solid var(--border)',
        background: disabled ? 'transparent' : 'var(--card)',
        color: disabled ? 'var(--text-dim)' : accent ? 'var(--good)' : danger ? 'var(--text)' : 'var(--text)',
        opacity: disabled ? 0.45 : 1,
        cursor: disabled ? 'default' : 'pointer',
      }}
    >
      {label}
    </button>
  );
}

function PortInput({ value, disabled, onCommit }: { value: number; disabled: boolean; onCommit: (v: number) => void }) {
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
      className="w-[52px] rounded-md px-1 py-0.5 text-center text-[11px] tabular-nums outline-none"
      style={{
        background: disabled ? 'transparent' : 'var(--card)',
        border: `1px solid ${disabled ? 'transparent' : 'var(--border)'}`,
        color: disabled ? 'var(--text-dim)' : 'var(--text)',
      }}
    />
  );
}

function WorldsView() {
  const { t } = useI18n();
  const [worlds, setWorlds] = useState<WorldSummary[]>([]);
  const [snapshots, setSnapshots] = useState<SnapshotInfo[]>([]);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ kind: 'info' | 'error'; text: string } | null>(null);

  const active = worlds.find((w) => w.active) ?? null;

  const refresh = async () => {
    try {
      const ws = await window.studio.listWorlds();
      setWorlds(ws);
      const act = ws.find((w) => w.active);
      setSnapshots(act ? await window.studio.listSnapshots(act.id) : []);
    } catch (e) {
      setNote({ kind: 'error', text: errText(e, t) });
    }
  };

  useEffect(() => {
    void refresh();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 包裹一次会停模拟器的操作：置忙 → 跑 → 刷新 + 提示。
  const run = async (fn: () => Promise<void>, stopsSim = false) => {
    setBusy(true);
    setNote(null);
    try {
      await fn();
      await refresh();
      if (stopsSim) setNote({ kind: 'info', text: t('worlds.simStoppedNote') });
    } catch (e) {
      setNote({ kind: 'error', text: errText(e, t) });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="p-6">
      <div className="flex items-center gap-3">
        <h2 className="text-lg font-semibold">{t('worlds.title')}</h2>
        <button
          onClick={() => void refresh()}
          className="rounded-md px-2 py-0.5 text-[11px]"
          style={{ border: '1px solid var(--border)', color: 'var(--text-dim)' }}
        >
          {t('worlds.refresh')}
        </button>
        {busy && (
          <span className="text-xs" style={{ color: 'var(--warn)' }}>
            {t('worlds.busy')}
          </span>
        )}
      </div>
      <p className="mb-4 mt-0.5 text-xs" style={{ color: 'var(--text-dim)' }}>
        {t('worlds.lead')} · {t('worlds.snapNote')}
      </p>

      {note && (
        <div
          className="mb-4 rounded-lg px-3 py-2 text-xs"
          style={{
            border: `1px solid ${note.kind === 'error' ? 'var(--crit)' : 'var(--border)'}`,
            color: note.kind === 'error' ? 'var(--crit)' : 'var(--text-dim)',
          }}
        >
          {note.text}
        </div>
      )}

      {/* 活动世界：快照 / 基线 / 复制 */}
      <SectionLabel text={t('worlds.active')} />
      {active ? (
        <ActiveWorldCard active={active} snapshots={snapshots} busy={busy} run={run} />
      ) : (
        <div className="mb-5 rounded-xl p-4 text-xs" style={{ background: 'var(--surface)', border: '1px solid var(--border)', color: 'var(--text-dim)' }}>
          {t('worlds.noActive')}
        </div>
      )}

      {/* 其它世界：激活 / 复制 */}
      <SectionLabel text={t('worlds.others')} />
      <div className="rounded-xl overflow-hidden" style={{ border: '1px solid var(--border)' }}>
        {worlds.filter((w) => !w.active).length === 0 ? (
          <div className="px-4 py-3 text-xs" style={{ color: 'var(--text-dim)' }}>
            {t('worlds.none')}
          </div>
        ) : (
          worlds
            .filter((w) => !w.active)
            .map((w) => <OtherWorldRow key={w.id} world={w} busy={busy} run={run} />)
        )}
      </div>
    </div>
  );
}

function ActiveWorldCard({
  active,
  snapshots,
  busy,
  run,
}: {
  active: WorldSummary;
  snapshots: SnapshotInfo[];
  busy: boolean;
  run: (fn: () => Promise<void>, stopsSim?: boolean) => Promise<void>;
}) {
  const { t } = useI18n();
  const [snapName, setSnapName] = useState('');
  const [copyId, setCopyId] = useState('');

  return (
    <div className="mb-5 rounded-xl p-4" style={{ background: 'var(--surface)', border: '1px solid var(--border)' }}>
      <div className="flex items-center gap-2">
        <span className="text-sm font-semibold">{active.name}</span>
        <span className="text-[11px]" style={{ color: 'var(--text-dim)' }}>
          {active.id}
        </span>
      </div>

      {/* 存快照 */}
      <div className="mt-3 flex flex-wrap items-center gap-2">
        <input
          value={snapName}
          onChange={(e) => setSnapName(e.target.value.toLowerCase().replace(/[^a-z0-9_-]/g, ''))}
          placeholder={t('worlds.snapNamePlaceholder')}
          className="w-64 rounded-md px-2 py-1 text-xs outline-none"
          style={{ background: 'var(--card)', border: '1px solid var(--border)', color: 'var(--text)' }}
        />
        <MiniBtn
          label={t('worlds.snapshot')}
          disabled={busy || !snapName}
          onClick={() => void run(() => window.studio.createSnapshot(snapName), true).then(() => setSnapName(''))}
        />
        <MiniBtn label={t('worlds.setBaseline')} disabled={busy} onClick={() => void run(() => window.studio.setBaseline(active.id), true)} />
        <ConfirmMiniBtn
          label={t('worlds.restoreBaseline')}
          disabled={busy}
          onConfirm={() => void run(() => window.studio.restoreBaseline(active.id), true)}
        />
      </div>
      <div className="mt-1 text-[11px]" style={{ color: 'var(--text-dim)' }}>
        {t('worlds.baselineNote')}
      </div>

      {/* 复制 */}
      <div className="mt-3 flex flex-wrap items-center gap-2">
        <input
          value={copyId}
          onChange={(e) => setCopyId(e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, ''))}
          placeholder={t('worlds.newIdPlaceholder')}
          className="w-64 rounded-md px-2 py-1 text-xs outline-none"
          style={{ background: 'var(--card)', border: '1px solid var(--border)', color: 'var(--text)' }}
        />
        <MiniBtn
          label={t('worlds.copy')}
          disabled={busy || copyId.length < 2}
          onClick={() => void run(() => window.studio.copyWorld(active.id, copyId), true).then(() => setCopyId(''))}
        />
      </div>

      {/* 快照列表 */}
      <div className="mt-4">
        <SectionLabel text={t('worlds.snapshots')} />
        {snapshots.length === 0 ? (
          <div className="text-xs" style={{ color: 'var(--text-dim)' }}>
            {t('worlds.noSnapshots')}
          </div>
        ) : (
          <div className="flex flex-col gap-1.5">
            {snapshots.map((s) => (
              <div
                key={s.name}
                className="flex items-center gap-3 rounded-lg px-3 py-2"
                style={{ background: 'var(--card)', border: '1px solid var(--border)' }}
              >
                <span className="text-xs font-medium">{s.name}</span>
                {s.description && (
                  <span className="text-[11px]" style={{ color: 'var(--text-dim)' }}>
                    {s.description}
                  </span>
                )}
                <span className="ml-auto flex gap-1.5">
                  <ConfirmMiniBtn
                    label={t('worlds.restore')}
                    disabled={busy}
                    onConfirm={() => void run(() => window.studio.restoreSnapshot(active.id, s.name), true)}
                  />
                  <ConfirmMiniBtn
                    label={t('worlds.delete')}
                    disabled={busy}
                    onConfirm={() => void run(() => window.studio.deleteSnapshot(active.id, s.name))}
                  />
                </span>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

function OtherWorldRow({
  world,
  busy,
  run,
}: {
  world: WorldSummary;
  busy: boolean;
  run: (fn: () => Promise<void>, stopsSim?: boolean) => Promise<void>;
}) {
  const { t } = useI18n();
  const [copyId, setCopyId] = useState('');
  const [copying, setCopying] = useState(false);
  return (
    <div className="flex items-center gap-3 px-4 py-3" style={{ borderBottom: '1px solid var(--border)' }}>
      <span className="text-sm font-medium">{world.name}</span>
      <span className="text-[11px]" style={{ color: 'var(--text-dim)' }}>
        {world.id}
      </span>
      <span className="ml-auto flex items-center gap-1.5">
        {copying && (
          <input
            value={copyId}
            onChange={(e) => setCopyId(e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, ''))}
            placeholder={t('worlds.newIdPlaceholder')}
            className="w-48 rounded-md px-2 py-1 text-xs outline-none"
            style={{ background: 'var(--card)', border: '1px solid var(--border)', color: 'var(--text)' }}
          />
        )}
        <MiniBtn
          label={t('worlds.copy')}
          disabled={busy || (copying && copyId.length < 2)}
          onClick={() =>
            copying
              ? void run(() => window.studio.copyWorld(world.id, copyId), true).then(() => {
                  setCopyId('');
                  setCopying(false);
                })
              : setCopying(true)
          }
        />
        <MiniBtn label={t('worlds.activate')} disabled={busy} onClick={() => void run(() => window.studio.activateWorld(world.id))} />
      </span>
    </div>
  );
}

/** 二次点击确认的破坏性操作按钮（替代原生 confirm，见 memory no-native-dialogs）。首击进入确认态、再击执行、3 秒自动复位。 */
function ConfirmMiniBtn({ label, disabled, onConfirm }: { label: string; disabled?: boolean; onConfirm: () => void }) {
  const { t } = useI18n();
  const [armed, setArmed] = useState(false);
  useEffect(() => {
    if (!armed) return;
    const id = setTimeout(() => setArmed(false), 3000);
    return () => clearTimeout(id);
  }, [armed]);
  return (
    <button
      disabled={disabled}
      onClick={() => {
        if (armed) {
          setArmed(false);
          onConfirm();
        } else setArmed(true);
      }}
      className="rounded-[7px] px-[9px] py-1 text-[11px]"
      style={{
        border: `1px solid ${armed ? 'var(--crit)' : 'var(--border)'}`,
        background: disabled ? 'transparent' : armed ? 'rgba(244,33,46,.12)' : 'var(--card)',
        color: disabled ? 'var(--text-dim)' : armed ? 'var(--crit)' : 'var(--text)',
        opacity: disabled ? 0.45 : 1,
        cursor: disabled ? 'default' : 'pointer',
      }}
    >
      {armed ? t('common.confirm') : label}
    </button>
  );
}

function errText(e: unknown, t: (k: MessageKey) => string): string {
  const msg = e instanceof Error ? e.message : String(e);
  if (msg.includes('SERVER_DOWN')) return t('err.serverDown');
  if (msg.includes('SIM_EXTERNAL')) return t('err.simExternal');
  return msg.replace(/^Error:\s*/, '');
}

type SettingsTab = 'media' | 'video' | 'llm' | 'prefs';

function SettingsView({ activeWorld }: { activeWorld: ActiveWorld | null }) {
  const { t } = useI18n();
  const [tab, setTab] = useState<SettingsTab>('media');
  const tabs: { id: SettingsTab; key: MessageKey; descKey: MessageKey }[] = [
    { id: 'media', key: 'settings.media', descKey: 'settings.mediaDesc' },
    { id: 'video', key: 'settings.video', descKey: 'settings.videoDesc' },
    { id: 'llm', key: 'settings.llm', descKey: 'settings.llmDesc' },
    { id: 'prefs', key: 'settings.studio', descKey: 'settings.studioDesc' },
  ];
  return (
    <div className="p-6">
      <h2 className="text-lg font-semibold">{t('settings.title')}</h2>
      <p className="mb-4 mt-0.5 text-xs" style={{ color: 'var(--text-dim)' }}>
        {t('settings.lead')}
      </p>
      <div className="mb-4 flex flex-wrap gap-1.5">
        {tabs.map((tb) => (
          <button
            key={tb.id}
            onClick={() => setTab(tb.id)}
            className="rounded-lg px-3 py-1.5 text-xs"
            style={{
              background: tab === tb.id ? 'var(--elev)' : 'transparent',
              border: `1px solid ${tab === tb.id ? 'var(--border-2)' : 'var(--border)'}`,
              color: tab === tb.id ? 'var(--text)' : 'var(--text-dim)',
            }}
          >
            {t(tb.key)}
          </button>
        ))}
      </div>
      {tab === 'media' ? (
        <MediaSettings />
      ) : tab === 'video' ? (
        <VideoSettings />
      ) : tab === 'llm' ? (
        <LlmSettings activeWorld={activeWorld} />
      ) : (
        <div className="rounded-xl p-4" style={{ background: 'var(--surface)', border: '1px solid var(--border)' }}>
          <div className="flex items-center gap-2 text-sm font-semibold">
            {t(tabs.find((x) => x.id === tab)!.key)}
            <span className="rounded-md px-1.5 text-[10px]" style={{ background: 'var(--card)', border: '1px solid var(--border)', color: 'var(--warn)' }}>
              {t('settings.comingSoon')}
            </span>
          </div>
          <p className="mt-1 text-xs" style={{ color: 'var(--text-dim)' }}>
            {t(tabs.find((x) => x.id === tab)!.descKey)}
          </p>
        </div>
      )}
    </div>
  );
}

interface MediaConfig {
  proxy?: string;
  pixivLoggedIn?: boolean;
  pixivAllowR18G?: boolean;
  pinterestHasCookies?: boolean;
  pexelsHasKey?: boolean;
}
interface SourceStatus {
  id: string;
  ok: boolean;
  reason?: string;
}
interface PixivLogin {
  state: 'idle' | 'launching' | 'waiting' | 'exchanging' | 'success' | 'error';
  message?: string;
  loginUrl?: string;
}

const settingsInput = 'w-full rounded-lg px-3 py-1.5 text-xs outline-none';
const settingsInputStyle = { background: 'var(--card)', border: '1px solid var(--border)', color: 'var(--text)' } as const;

function MediaSettings() {
  const { t } = useI18n();
  const [config, setConfig] = useState<MediaConfig | null>(null);
  const [sources, setSources] = useState<SourceStatus[]>([]);
  const [proxy, setProxy] = useState<string | null>(null);
  const [pinterest, setPinterest] = useState('');
  const [pexels, setPexels] = useState('');
  const [saveMsg, setSaveMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [login, setLogin] = useState<PixivLogin | null>(null);
  const [manualCode, setManualCode] = useState('');
  const poll = useRef<ReturnType<typeof setInterval> | null>(null);

  const load = async () => {
    setErr(null);
    try {
      const c = (await window.studio.api('GET', '/api/media-search/config')) as { config: MediaConfig };
      setConfig(c.config);
      const s = (await window.studio.api('GET', '/api/media-search/sources')) as { sources: SourceStatus[] };
      setSources(s.sources);
    } catch (e) {
      setErr(errText(e, t));
    }
  };
  useEffect(() => {
    void load();
    return () => {
      if (poll.current) clearInterval(poll.current);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const save = async () => {
    setSaveMsg(null);
    setErr(null);
    const patch: Record<string, unknown> = {};
    if (proxy !== null) patch['proxy'] = proxy.trim();
    if (pinterest.trim()) patch['pinterest'] = { cookies: pinterest.trim() };
    if (pexels.trim()) patch['pexels'] = { apiKey: pexels.trim() };
    if (Object.keys(patch).length === 0) return;
    try {
      await window.studio.api('PATCH', '/api/media-search/config', patch);
      setPinterest('');
      setPexels('');
      setSaveMsg(t('settings.saved'));
      await load();
    } catch (e) {
      setErr(errText(e, t));
    }
  };

  const toggleR18G = async (v: boolean) => {
    try {
      await window.studio.api('PATCH', '/api/media-search/config', { pixiv: { allowR18G: v } });
      await load();
    } catch (e) {
      setErr(errText(e, t));
    }
  };

  const startPixiv = async () => {
    setErr(null);
    try {
      setLogin((await window.studio.api('POST', '/api/media-search/pixiv/login')) as PixivLogin);
      if (poll.current) clearInterval(poll.current);
      poll.current = setInterval(() => {
        void window.studio.api('GET', '/api/media-search/pixiv/login/status').then((s) => {
          const st = s as PixivLogin;
          setLogin(st);
          if (st.state === 'success' || st.state === 'error') {
            if (poll.current) clearInterval(poll.current);
            if (st.state === 'success') void load();
          }
        });
      }, 2000);
    } catch (e) {
      setErr(errText(e, t));
    }
  };

  const submitCode = async () => {
    if (!manualCode.trim()) return;
    try {
      const st = (await window.studio.api('POST', '/api/media-search/pixiv/code', { code: manualCode.trim() })) as PixivLogin;
      setLogin(st);
      setManualCode('');
      if (st.state === 'success') await load();
    } catch (e) {
      setErr(errText(e, t));
    }
  };

  const loginText = (s: PixivLogin): string => {
    switch (s.state) {
      case 'launching':
      case 'waiting':
        return t('media.pixivWaiting');
      case 'exchanging':
        return t('media.pixivExchanging');
      case 'success':
        return t('media.pixivSuccess');
      case 'error':
        return `${t('media.pixivFailed')}：${s.message ?? ''}`;
      default:
        return '';
    }
  };

  return (
    <div className="flex flex-col gap-5">
      {err && (
        <div className="rounded-lg px-3 py-2 text-xs" style={{ border: '1px solid var(--crit)', color: 'var(--crit)' }}>
          {err}
        </div>
      )}

      {/* 各源状态 */}
      <div>
        <SectionLabel text={t('media.sources')} />
        <div className="flex flex-wrap gap-2">
          {sources.map((s) => (
            <span
              key={s.id}
              className="flex items-center gap-1.5 rounded-full px-3 py-1 text-xs"
              style={{ border: '1px solid var(--border)' }}
            >
              <span className="h-2 w-2 rounded-full" style={{ background: s.ok ? 'var(--good)' : 'var(--text-dim)' }} />
              {s.id}
              {!s.ok && (
                <span style={{ color: 'var(--text-dim)' }}>
                  ({s.reason === 'needs-login' ? t('media.needsLogin') : t('media.needsKey')})
                </span>
              )}
            </span>
          ))}
        </div>
      </div>

      {/* Pixiv */}
      <div>
        <SectionLabel text="Pixiv" />
        <div className="flex flex-col gap-2">
          <div className="flex items-center gap-3">
            <MiniBtn
              label={config?.pixivLoggedIn ? t('media.pixivRelogin') : t('media.pixivLogin')}
              disabled={login?.state === 'waiting' || login?.state === 'exchanging'}
              onClick={() => void startPixiv()}
            />
            {config?.pixivLoggedIn && (
              <span className="text-xs" style={{ color: 'var(--good)' }}>
                ✓ {t('media.pixivLoggedIn')}
              </span>
            )}
          </div>
          {login && login.state !== 'idle' && (
            <div className="text-xs" style={{ color: 'var(--text-dim)' }}>
              {loginText(login)}
            </div>
          )}
          {(login?.state === 'waiting' || login?.state === 'error') && (
            <div className="flex items-center gap-2">
              <input
                value={manualCode}
                onChange={(e) => setManualCode(e.target.value)}
                placeholder={t('media.manualCode')}
                className={settingsInput}
                style={settingsInputStyle}
              />
              <MiniBtn label={t('media.submitCode')} disabled={!manualCode.trim()} onClick={() => void submitCode()} />
            </div>
          )}
          {login?.loginUrl && login.state === 'error' && (
            <a onClick={() => login.loginUrl && void window.studio.openExternal(login.loginUrl)} className="cursor-pointer text-xs" style={{ color: 'var(--accent)' }}>
              {t('media.openLoginUrl')} ↗
            </a>
          )}
          <label className="flex cursor-pointer items-center gap-2 text-xs" style={{ color: 'var(--text-dim)' }}>
            <input type="checkbox" checked={config?.pixivAllowR18G ?? false} onChange={(e) => void toggleR18G(e.target.checked)} />
            {t('media.allowR18G')}
          </label>
        </div>
      </div>

      {/* 代理与凭证 */}
      <div>
        <SectionLabel text={t('media.credentials')} />
        <div className="flex max-w-xl flex-col gap-3">
          <Field label={t('media.proxy')}>
            <input
              value={proxy ?? config?.proxy ?? ''}
              onChange={(e) => setProxy(e.target.value)}
              placeholder={t('media.proxyPlaceholder')}
              className={settingsInput}
              style={settingsInputStyle}
            />
          </Field>
          <Field label={t('media.pinterestCookies')} configured={!!config?.pinterestHasCookies}>
            <textarea
              value={pinterest}
              onChange={(e) => setPinterest(e.target.value)}
              placeholder="csrftoken=...; _pinterest_sess=..."
              rows={2}
              className={settingsInput}
              style={settingsInputStyle}
            />
          </Field>
          <Field label={t('media.pexelsKey')} configured={!!config?.pexelsHasKey}>
            <input value={pexels} onChange={(e) => setPexels(e.target.value)} className={settingsInput} style={settingsInputStyle} />
          </Field>
          <div className="flex items-center justify-end gap-3">
            {saveMsg && (
              <span className="text-xs" style={{ color: 'var(--text-dim)' }}>
                {saveMsg}
              </span>
            )}
            <MiniBtn label={t('settings.save')} accent onClick={() => void save()} />
          </div>
        </div>
      </div>
    </div>
  );
}

interface ToolJob {
  state: 'downloading' | 'extracting' | 'error' | 'done';
  file?: string;
  url?: string;
  progress?: number;
  downloadedBytes?: number;
  totalBytes?: number;
  speedBps?: number;
  message?: string;
}
interface ToolStatus {
  id: string;
  installed: boolean;
  version?: string | null;
  defaultUrl?: string;
  job?: ToolJob | null;
}
interface MediaConfigTools {
  toolsYtdlpUrl?: string;
  toolsFfmpegUrl?: string;
  bilibiliHasCookies?: boolean;
}

function fmtBytes(n: number): string {
  if (n >= 1024 ** 3) return `${(n / 1024 ** 3).toFixed(2)} GB`;
  if (n >= 1024 ** 2) return `${(n / 1024 ** 2).toFixed(1)} MB`;
  return `${(n / 1024).toFixed(0)} KB`;
}

function VideoSettings() {
  const { t } = useI18n();
  const [tools, setTools] = useState<ToolStatus[]>([]);
  const [loading, setLoading] = useState(true);
  const [latestYtdlp, setLatestYtdlp] = useState<string | null>(null);
  const [cfg, setCfg] = useState<MediaConfigTools | null>(null);
  const [ytdlpUrl, setYtdlpUrl] = useState<string | null>(null);
  const [ffmpegUrl, setFfmpegUrl] = useState<string | null>(null);
  const [mirrorMsg, setMirrorMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [bili, setBili] = useState<PixivLogin | null>(null);
  const [biliManual, setBiliManual] = useState(false);
  const [biliCookies, setBiliCookies] = useState('');
  const [biliMsg, setBiliMsg] = useState<string | null>(null);
  const poll = useRef<ReturnType<typeof setInterval> | null>(null);
  const biliPoll = useRef<ReturnType<typeof setInterval> | null>(null);

  const loadStatus = async () => {
    const s = (await window.studio.api('GET', '/api/tools/status')) as { tools: ToolStatus[] };
    setTools(s.tools);
    return s.tools;
  };
  const loadAll = () => {
    setErr(null);
    // 三个请求各自独立拉、谁先好谁先显示——尤其 /api/tools/latest 要打 GitHub 查最新版（慢/无网时更久），
    // 不能串行 await 把工具状态与镜像/B站配置一起拖住（首次进入卡顿的根因）。
    void loadStatus()
      .catch((e) => setErr(errText(e, t)))
      .finally(() => setLoading(false));
    void window.studio
      .api('GET', '/api/media-search/config')
      .then((c) => setCfg((c as { config: MediaConfigTools }).config))
      .catch((e) => setErr(errText(e, t)));
    void window.studio
      .api('GET', '/api/tools/latest')
      .then((l) => setLatestYtdlp((l as { latest: { ytdlp?: string } }).latest.ytdlp ?? null))
      .catch(() => {});
  };
  useEffect(() => {
    void loadAll();
    return () => {
      if (poll.current) clearInterval(poll.current);
      if (biliPoll.current) clearInterval(biliPoll.current);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const anyRunning = (ts: ToolStatus[]) => ts.some((tl) => tl.job && (tl.job.state === 'downloading' || tl.job.state === 'extracting'));
  const startInstall = async (id: string) => {
    setErr(null);
    try {
      await window.studio.api('POST', `/api/tools/${id}/install`);
      if (poll.current) clearInterval(poll.current);
      poll.current = setInterval(() => {
        void loadStatus().then((ts) => {
          if (!anyRunning(ts) && poll.current) {
            clearInterval(poll.current);
            poll.current = null;
          }
        });
      }, 1000);
    } catch (e) {
      setErr(errText(e, t));
    }
  };

  const saveMirrors = async () => {
    setMirrorMsg(null);
    try {
      await window.studio.api('PATCH', '/api/media-search/config', {
        tools: {
          ...(ytdlpUrl !== null ? { ytdlpUrl: ytdlpUrl.trim() } : {}),
          ...(ffmpegUrl !== null ? { ffmpegUrl: ffmpegUrl.trim() } : {}),
        },
      });
      setMirrorMsg(t('settings.saved'));
      await loadAll();
    } catch (e) {
      setMirrorMsg(errText(e, t));
    }
  };

  const startBili = async () => {
    setErr(null);
    try {
      setBili((await window.studio.api('POST', '/api/media-search/bilibili/login')) as PixivLogin);
      if (biliPoll.current) clearInterval(biliPoll.current);
      biliPoll.current = setInterval(() => {
        void window.studio.api('GET', '/api/media-search/bilibili/login/status').then((s) => {
          const st = s as PixivLogin;
          setBili(st);
          if (st.state === 'success' || st.state === 'error') {
            if (biliPoll.current) clearInterval(biliPoll.current);
            if (st.state === 'success') void loadAll();
          }
        });
      }, 2000);
    } catch (e) {
      setErr(errText(e, t));
    }
  };

  const saveBiliCookies = async () => {
    if (!biliCookies.trim()) return;
    setBiliMsg(null);
    try {
      await window.studio.api('PATCH', '/api/media-search/config', { bilibili: { cookies: biliCookies.trim() } });
      setBiliCookies('');
      setBiliMsg(t('settings.saved'));
      await loadAll();
    } catch (e) {
      setBiliMsg(errText(e, t));
    }
  };

  const byId = (id: string) => tools.find((tl) => tl.id === id);

  return (
    <div className="flex flex-col gap-5">
      <p className="text-xs" style={{ color: 'var(--text-dim)' }}>
        {t('video.intro')}
      </p>
      {err && (
        <div className="rounded-lg px-3 py-2 text-xs" style={{ border: '1px solid var(--crit)', color: 'var(--crit)' }}>
          {err}
        </div>
      )}

      {/* 工具行 */}
      <div className="flex flex-col gap-2">
        {loading && tools.length === 0 && (
          <div
            className="flex items-center gap-2 rounded-xl p-4 text-xs"
            style={{ background: 'var(--surface)', border: '1px solid var(--border)', color: 'var(--text-dim)' }}
          >
            <i className="ri-loader-4-line animate-spin" /> {t('settings.loading')}
          </div>
        )}
        {tools.map((tool) => {
          const job = tool.job ?? null;
          const running = !!job && (job.state === 'downloading' || job.state === 'extracting');
          const latest = tool.id === 'yt-dlp' ? latestYtdlp : null;
          const updatable = tool.installed && latest && tool.version && tool.version !== latest;
          const knownTotal = (job?.totalBytes ?? 0) > 0;
          return (
            <div key={tool.id} className="flex flex-col gap-1.5 rounded-xl p-3" style={{ background: 'var(--surface)', border: '1px solid var(--border)' }}>
              <div className="flex items-center gap-2">
                <span className="h-2 w-2 rounded-full" style={{ background: tool.installed ? 'var(--good)' : 'var(--text-dim)' }} />
                <span className="text-sm font-semibold">{tool.id}</span>
                <span className="text-[11px]" style={{ color: 'var(--text-dim)' }}>
                  {tool.installed ? `${t('video.installed')} ${tool.version ?? '?'}` : t('video.notInstalled')}
                  {latest && `（${t('video.latest')} ${latest}）`}
                </span>
                {updatable && (
                  <span className="rounded-md px-1.5 text-[10px]" style={{ background: 'var(--card)', color: 'var(--accent)' }}>
                    {t('video.updateAvailable')}
                  </span>
                )}
                <span className="ml-auto">
                  <MiniBtn
                    label={tool.installed ? t('video.update') : t('video.install')}
                    accent={!tool.installed}
                    disabled={running}
                    onClick={() => void startInstall(tool.id)}
                  />
                </span>
              </div>
              {running && job && (
                <div className="flex flex-col gap-1">
                  <div className="text-[11px]" style={{ color: 'var(--text-dim)' }}>
                    {job.state === 'extracting' ? t('video.extracting') : `${t('video.downloading')} ${job.file ?? ''}`}
                  </div>
                  {job.state === 'downloading' && (
                    <>
                      <div className="h-1 w-full overflow-hidden rounded-full" style={{ background: 'var(--elev)' }}>
                        <div
                          className="h-full"
                          style={{ background: 'var(--accent)', width: knownTotal ? `${job.progress ?? 0}%` : '33%' }}
                        />
                      </div>
                      <div className="flex justify-between text-[11px]" style={{ color: 'var(--text-dim)' }}>
                        <span>
                          {fmtBytes(job.downloadedBytes ?? 0)}
                          {knownTotal && ` / ${fmtBytes(job.totalBytes!)} (${job.progress}%)`}
                        </span>
                        <span>{job.speedBps !== undefined ? `${fmtBytes(job.speedBps)}/s` : t('video.connecting')}</span>
                      </div>
                    </>
                  )}
                </div>
              )}
              {job?.state === 'error' && (
                <div className="text-[11px]" style={{ color: 'var(--crit)' }}>
                  {t('video.installFailed')}：{job.message ?? ''}
                </div>
              )}
            </div>
          );
        })}
      </div>

      {/* 镜像源 */}
      <div>
        <SectionLabel text={t('video.mirrorTitle')} />
        <p className="mb-2 text-[11px]" style={{ color: 'var(--text-dim)' }}>
          {t('video.mirrorHint')}
        </p>
        <div className="flex max-w-xl flex-col gap-3">
          <Field label={t('video.mirrorYtdlp')}>
            <input
              value={ytdlpUrl ?? cfg?.toolsYtdlpUrl ?? ''}
              onChange={(e) => setYtdlpUrl(e.target.value)}
              placeholder={byId('yt-dlp')?.defaultUrl ?? ''}
              className={settingsInput}
              style={settingsInputStyle}
            />
          </Field>
          <Field label={t('video.mirrorFfmpeg')}>
            <input
              value={ffmpegUrl ?? cfg?.toolsFfmpegUrl ?? ''}
              onChange={(e) => setFfmpegUrl(e.target.value)}
              placeholder={byId('ffmpeg')?.defaultUrl ?? ''}
              className={settingsInput}
              style={settingsInputStyle}
            />
          </Field>
          <div className="flex items-center justify-end gap-3">
            {mirrorMsg && (
              <span className="text-xs" style={{ color: 'var(--text-dim)' }}>
                {mirrorMsg}
              </span>
            )}
            <MiniBtn label={t('settings.save')} accent disabled={ytdlpUrl === null && ffmpegUrl === null} onClick={() => void saveMirrors()} />
          </div>
        </div>
      </div>

      {/* B站登录 */}
      <div>
        <SectionLabel text={t('video.biliTitle')} />
        <p className="mb-2 text-[11px]" style={{ color: 'var(--text-dim)' }}>
          {t('video.biliHint')}
        </p>
        <div className="flex flex-col gap-2">
          <div className="flex items-center gap-3">
            <MiniBtn
              label={cfg?.bilibiliHasCookies ? t('video.biliRelogin') : t('video.biliLogin')}
              disabled={bili?.state === 'waiting' || bili?.state === 'exchanging'}
              onClick={() => void startBili()}
            />
            {cfg?.bilibiliHasCookies && (
              <span className="text-xs" style={{ color: 'var(--good)' }}>
                ✓ {t('settings.configured')}
              </span>
            )}
          </div>
          {bili && bili.state !== 'idle' && (
            <div className="text-xs" style={{ color: 'var(--text-dim)' }}>
              {bili.state === 'waiting' || bili.state === 'launching'
                ? t('video.biliWaiting')
                : bili.state === 'exchanging'
                  ? t('video.biliSaving')
                  : bili.state === 'success'
                    ? t('video.biliSuccess')
                    : `${t('video.biliFailed')}：${bili.message ?? ''}`}
            </div>
          )}
          <button onClick={() => setBiliManual((v) => !v)} className="self-start text-xs" style={{ color: 'var(--text-dim)' }}>
            {t('video.biliManualToggle')}
          </button>
          {biliManual && (
            <div className="flex max-w-xl flex-col gap-2">
              <textarea
                value={biliCookies}
                onChange={(e) => setBiliCookies(e.target.value)}
                placeholder="buvid3=...; SESSDATA=...; bili_jct=..."
                rows={2}
                className={settingsInput}
                style={settingsInputStyle}
              />
              <div className="flex items-center justify-end gap-3">
                {biliMsg && (
                  <span className="text-xs" style={{ color: 'var(--text-dim)' }}>
                    {biliMsg}
                  </span>
                )}
                <MiniBtn label={t('settings.save')} accent disabled={!biliCookies.trim()} onClick={() => void saveBiliCookies()} />
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

function LlmSettings({ activeWorld }: { activeWorld: ActiveWorld | null }) {
  const { t, locale } = useI18n();
  const [sub, setSub] = useState<'config' | 'usage'>('config');
  const world = activeWorld ? { id: activeWorld.id, name: activeWorld.name } : null;
  return (
    <div>
      {/* 配置/用量：明显的分段控件 + 下方分割线，与其下的面板拉开层次 */}
      <div className="mb-4 flex items-center border-b pb-3" style={{ borderColor: 'var(--border)' }}>
        <div className="flex overflow-hidden rounded-lg" style={{ border: '1px solid var(--border)' }}>
          {(['config', 'usage'] as const).map((s) => (
            <button
              key={s}
              onClick={() => setSub(s)}
              className="px-5 py-1.5 text-xs font-semibold"
              style={{
                background: sub === s ? 'var(--accent)' : 'var(--card)',
                color: sub === s ? '#fff' : 'var(--text-dim)',
              }}
            >
              {t(s === 'config' ? 'llm.config' : 'llm.usage')}
            </button>
          ))}
        </div>
      </div>
      {sub === 'config' ? (
        <LlmConfigPanel api={studioLlmApi} activeWorld={world} locale={locale} />
      ) : (
        <UsagePanel api={studioLlmApi} activeWorld={world} locale={locale} />
      )}
    </div>
  );
}

function Field({ label, configured, children }: { label: string; configured?: boolean; children: ReactNode }) {
  const { t } = useI18n();
  return (
    <label className="flex flex-col gap-1 text-xs" style={{ color: 'var(--text-dim)' }}>
      <span className="flex items-center gap-2">
        {label}
        {configured && <span style={{ color: 'var(--good)' }}>{t('settings.configured')}</span>}
      </span>
      {children}
    </label>
  );
}

// ── 底部日志坞 ───────────────────────────────────────
function LogDock({
  services,
  entries,
  onClear,
}: {
  services: ServiceMeta[];
  entries: { svc: ServiceId; chunk: string }[];
  onClear: () => void;
}) {
  const { t } = useI18n();
  const [tab, setTab] = useState<LogTab>('all');
  const [level, setLevel] = useState<LevelFilter>('all');
  const [autoscroll, setAutoscroll] = useState(true);
  const [collapsed, setCollapsed] = useState(false);
  const bodyRef = useRef<HTMLDivElement>(null);

  const counts = useMemo(() => {
    const c: Record<string, number> = {};
    for (const e of entries) c[e.svc] = (c[e.svc] ?? 0) + 1;
    return c;
  }, [entries]);

  const rows = useMemo(() => buildLogRows(entries, tab, level), [entries, tab, level]);

  useEffect(() => {
    if (autoscroll && !collapsed && bodyRef.current) bodyRef.current.scrollTop = bodyRef.current.scrollHeight;
  }, [rows, autoscroll, collapsed]);

  return (
    <div
      className="flex shrink-0 flex-col"
      style={{ height: collapsed ? 38 : 216, background: 'var(--card)', borderTop: '1px solid var(--border)' }}
    >
      <div className="flex h-[38px] shrink-0 items-center gap-1 px-3">
        <span className="mr-2 text-xs font-semibold">{t('log.title')}</span>
        <LogTabBtn label={t('log.all')} on={tab === 'all'} onClick={() => setTab('all')} />
        {services.map((s) => (
          <LogTabBtn
            key={s.id}
            label={t(s.labelKey as MessageKey)}
            count={counts[s.id] ?? 0}
            on={tab === s.id}
            onClick={() => setTab(s.id)}
          />
        ))}
        <span className="flex-1" />
        <select
          value={level}
          onChange={(e) => setLevel(e.target.value as LevelFilter)}
          className="rounded-md px-1.5 py-0.5 text-[11px]"
          style={{ background: 'var(--card)', border: '1px solid var(--border)', color: 'var(--text)' }}
        >
          <option value="all">{t('log.levelAll')}</option>
          <option value="warn">{t('log.levelWarn')}</option>
          <option value="error">{t('log.levelError')}</option>
        </select>
        <label className="flex items-center gap-1.5 px-1 text-[11px]" style={{ color: 'var(--text-dim)' }}>
          <input type="checkbox" checked={autoscroll} onChange={(e) => setAutoscroll(e.target.checked)} />
          {t('log.autoscroll')}
        </label>
        <button
          onClick={onClear}
          className="rounded-md px-2 py-0.5 text-[11px]"
          style={{ border: '1px solid var(--border)', background: 'var(--card)' }}
        >
          {t('log.clear')}
        </button>
        <button
          onClick={() => setCollapsed((c) => !c)}
          className="rounded-md px-2 py-0.5 text-[11px]"
          style={{ border: '1px solid var(--border)' }}
        >
          {collapsed ? '▴' : '▾'}
        </button>
      </div>
      {!collapsed && (
        <div
          ref={bodyRef}
          className="min-h-0 flex-1 overflow-auto px-3 py-1.5"
          style={{ font: "12px/1.55 'Cascadia Code','Consolas',monospace" }}
        >
          {rows.length ? (
            rows.map((r, i) => <LogRow key={i} row={r} showSrc={tab === 'all'} />)
          ) : (
            <span style={{ color: 'var(--text-dim)' }}>{t('log.empty')}</span>
          )}
        </div>
      )}
    </div>
  );
}

function LogTabBtn({ label, count, on, onClick }: { label: string; count?: number; on: boolean; onClick: () => void }) {
  return (
    <button
      onClick={onClick}
      className="rounded-[7px] px-2.5 py-1 text-xs"
      style={{ background: on ? 'var(--elev)' : 'transparent', color: on ? 'var(--text)' : 'var(--text-dim)' }}
    >
      {label}
      {count != null && count > 0 && (
        <span
          className="ml-1.5 inline-block min-w-[15px] rounded-lg px-1 text-center text-[10px]"
          style={{ background: 'var(--card)', color: 'var(--text-dim)' }}
        >
          {count > 999 ? '999+' : count}
        </span>
      )}
    </button>
  );
}

function LogRow({ row, showSrc }: { row: ParsedRow; showSrc: boolean }) {
  return (
    <div className="flex gap-2.5 whitespace-pre-wrap break-all" style={{ opacity: row.dim ? 0.55 : 1 }}>
      {row.ts && (
        <span className="shrink-0" style={{ color: 'var(--text-dim)' }}>
          {row.ts}
        </span>
      )}
      {row.tag && (
        <span className="w-11 shrink-0 font-bold" style={{ color: row.color }}>
          {row.tag}
        </span>
      )}
      {showSrc && (
        <span className="w-[52px] shrink-0" style={{ color: 'var(--c3)' }}>
          {row.svc}
        </span>
      )}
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
  if (line.startsWith('[studio]')) return { color: 'var(--accent)', tag: 'STUDIO', text: line.replace(/^\[studio\]\s*/, '') };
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
  // 纯文本：报错/警告着色，便于按级别筛。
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
