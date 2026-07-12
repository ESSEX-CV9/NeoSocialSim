import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useI18n } from './i18n/I18nContext';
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
  stopped: 'var(--dim)',
  starting: 'var(--amber)',
  running: 'var(--green)',
  crashed: 'var(--red)',
};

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
    <div className="flex h-full flex-col" style={{ background: 'var(--bg)' }}>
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
            {section === 'settings' && <SettingsView />}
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
  return (
    <header
      className="flex h-[52px] shrink-0 items-center gap-4 px-4"
      style={{ background: 'var(--panel2)', borderBottom: '1px solid var(--border)' }}
    >
      <div className="flex items-center gap-2.5">
        <span
          className="grid h-[22px] w-[22px] place-items-center rounded-md text-[13px]"
          style={{ background: 'linear-gradient(135deg,var(--blue),var(--purple))' }}
        >
          ◆
        </span>
        <span className="text-[15px] font-semibold">{t('app.title')}</span>
        <span className="text-xs" style={{ color: 'var(--dim)' }}>
          {t('app.subtitle')}
        </span>
      </div>
      <div
        className="flex items-center gap-2 rounded-lg px-2.5 py-1.5 text-xs"
        style={{ background: 'var(--chip)', border: '1px solid var(--border)', color: 'var(--dim)' }}
      >
        {activeWorld && <span className="h-[7px] w-[7px] rounded-full" style={{ background: 'var(--green)' }} />}
        {t('topbar.world')}：
        <span style={{ color: activeWorld ? 'var(--text)' : 'var(--dim2)' }}>
          {activeWorld ? activeWorld.name : t('topbar.noWorld')}
        </span>
      </div>
      <div className="flex-1" />
      <button
        onClick={() => void window.studio.startAll()}
        className="rounded-lg px-3 py-1.5 text-xs font-semibold"
        style={{ background: 'var(--blue)', color: '#fff' }}
      >
        ▶ {t('topbar.startAll')}
      </button>
      <button
        onClick={() => void window.studio.stopAll()}
        className="rounded-lg px-3 py-1.5 text-xs"
        style={{ border: '1px solid var(--border)', color: running ? 'var(--text)' : 'var(--dim)' }}
      >
        ■ {t('topbar.stopAll')}
      </button>
      <div className="flex overflow-hidden rounded-lg" style={{ border: '1px solid var(--border)' }}>
        {(['zh-CN', 'en'] as const).map((lc) => (
          <button
            key={lc}
            onClick={() => setLocale(lc)}
            className="px-2.5 py-1.5 text-xs"
            style={{ background: locale === lc ? 'var(--chip)' : 'transparent', color: locale === lc ? 'var(--text)' : 'var(--dim)' }}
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
      style={{ background: 'var(--panel2)', borderRight: '1px solid var(--border)' }}
    >
      {items.map((it) => {
        const on = section === it.id;
        return (
          <button
            key={it.id}
            onClick={() => onSelect(it.id)}
            className="flex w-[60px] flex-col items-center gap-1 rounded-[10px] py-2 text-[11px]"
            style={{
              background: on ? 'var(--panel3)' : 'transparent',
              color: on ? 'var(--text)' : 'var(--dim)',
              border: `1px solid ${on ? 'var(--border)' : 'transparent'}`,
            }}
          >
            <span className="text-[19px] leading-none">{it.icon}</span>
            {t(it.key)}
          </button>
        );
      })}
      <div className="flex-1" />
      <div className="text-[10px]" style={{ color: 'var(--dim)' }}>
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
      <p className="mb-5 mt-0.5 text-xs" style={{ color: 'var(--dim)' }}>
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
    <div className="mb-2.5 flex items-center gap-2 text-[11px] uppercase tracking-wide" style={{ color: 'var(--dim)' }}>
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
  const color = running === total && total > 0 ? 'var(--green)' : running === 0 ? 'var(--red)' : 'var(--amber)';
  const text = running === total && total > 0 ? t('health.allRunning') : running === 0 ? t('health.allStopped') : t('health.partial');

  return (
    <div
      className="mb-5 flex items-center gap-6 rounded-2xl p-4"
      style={{ background: 'linear-gradient(180deg,var(--panel),var(--panel2))', border: '1px solid var(--border)' }}
    >
      <div
        className="relative grid h-[58px] w-[58px] place-items-center rounded-full"
        style={{ background: `conic-gradient(${color} 0 ${pct}%, var(--panel3) ${pct}% 100%)` }}
      >
        <span className="absolute rounded-full" style={{ inset: 7, background: 'var(--panel)' }} />
        <b className="relative text-[15px]">
          {running}/{total}
        </b>
      </div>
      <div>
        <div className="text-[15px] font-semibold">{text}</div>
        <div className="mt-1.5 flex gap-6 text-xs" style={{ color: 'var(--dim)' }}>
          <span>
            {t('health.uptime')} <b style={{ color: 'var(--text)' }}>{uptime}</b>
          </span>
          <span>
            {t('health.site')}{' '}
            <a
              onClick={() => void window.studio.openExternal(`http://localhost:${clientPort}`)}
              className="cursor-pointer"
              style={{ color: 'var(--blue)' }}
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
          style={{ border: '1px solid var(--border)', background: 'var(--chip)' }}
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
        background: isBase ? 'linear-gradient(180deg,var(--panel3),var(--panel))' : 'var(--panel)',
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
                ? 'var(--green)'
                : status === 'crashed'
                  ? 'var(--red)'
                  : status === 'starting'
                    ? 'var(--amber)'
                    : 'var(--dim)',
          }}
        >
          {t((external ? 'status.external' : `status.${status}`) as MessageKey)}
        </span>
      </div>
      <div className="ml-[18px] mt-0.5 text-[11.5px]" style={{ color: 'var(--dim)' }}>
        {t(meta.descKey as MessageKey)}
      </div>
      <div className="ml-[18px] mt-0.5 text-[10.5px]" style={{ color: 'var(--dim2)' }}>
        {t(`svc.${meta.id}.dep` as MessageKey)}
      </div>

      <div className="ml-[18px] mt-3 flex items-center gap-1.5">
        <span className="flex items-center gap-1.5 text-[11px]" style={{ color: 'var(--dim)' }}>
          {t(isEditor ? 'port.backend' : 'port.label')}
          <PortInput value={port} disabled={portLocked} onCommit={onPortChange} />
        </span>
        <span className="flex-1" />
        {meta.id === 'client' && status === 'running' && (
          <a
            onClick={() => void window.studio.openExternal(`http://localhost:${clientPort}`)}
            className="cursor-pointer text-[11px]"
            style={{ color: 'var(--blue)' }}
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
        <div className="ml-[18px] mt-1.5 text-[11px]" style={{ color: 'var(--amber)' }}>
          {t('hint.externalRunning')}
        </div>
      )}
      {portLocked && (
        <div className="ml-[18px] mt-1 text-[10px]" style={{ color: 'var(--dim)' }}>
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
        background: disabled ? 'transparent' : 'var(--chip)',
        color: disabled ? 'var(--dim)' : accent ? 'var(--green)' : danger ? 'var(--text)' : 'var(--text)',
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
        background: disabled ? 'transparent' : 'var(--panel2)',
        border: `1px solid ${disabled ? 'transparent' : 'var(--border)'}`,
        color: disabled ? 'var(--dim)' : 'var(--text)',
      }}
    />
  );
}

// ── 世界 / 设置（后续阶段落实，先占位说明动线）──────────
function ComingView({ titleKey, leadKey, children }: { titleKey: MessageKey; leadKey: MessageKey; children: ReactNode }) {
  const { t } = useI18n();
  return (
    <div className="p-6">
      <h2 className="text-lg font-semibold">{t(titleKey)}</h2>
      <p className="mb-5 mt-0.5 text-xs" style={{ color: 'var(--dim)' }}>
        {t(leadKey)}
      </p>
      {children}
    </div>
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
          style={{ border: '1px solid var(--border)', color: 'var(--dim)' }}
        >
          {t('worlds.refresh')}
        </button>
        {busy && (
          <span className="text-xs" style={{ color: 'var(--amber)' }}>
            {t('worlds.busy')}
          </span>
        )}
      </div>
      <p className="mb-4 mt-0.5 text-xs" style={{ color: 'var(--dim)' }}>
        {t('worlds.lead')} · {t('worlds.snapNote')}
      </p>

      {note && (
        <div
          className="mb-4 rounded-lg px-3 py-2 text-xs"
          style={{
            border: `1px solid ${note.kind === 'error' ? 'var(--red)' : 'var(--border)'}`,
            color: note.kind === 'error' ? 'var(--red)' : 'var(--dim)',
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
        <div className="mb-5 rounded-xl p-4 text-xs" style={{ background: 'var(--panel)', border: '1px solid var(--border)', color: 'var(--dim)' }}>
          {t('worlds.noActive')}
        </div>
      )}

      {/* 其它世界：激活 / 复制 */}
      <SectionLabel text={t('worlds.others')} />
      <div className="rounded-xl overflow-hidden" style={{ border: '1px solid var(--border)' }}>
        {worlds.filter((w) => !w.active).length === 0 ? (
          <div className="px-4 py-3 text-xs" style={{ color: 'var(--dim)' }}>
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
    <div className="mb-5 rounded-xl p-4" style={{ background: 'var(--panel)', border: '1px solid var(--border)' }}>
      <div className="flex items-center gap-2">
        <span className="text-sm font-semibold">{active.name}</span>
        <span className="text-[11px]" style={{ color: 'var(--dim)' }}>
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
          style={{ background: 'var(--panel2)', border: '1px solid var(--border)', color: 'var(--text)' }}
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
      <div className="mt-1 text-[11px]" style={{ color: 'var(--dim)' }}>
        {t('worlds.baselineNote')}
      </div>

      {/* 复制 */}
      <div className="mt-3 flex flex-wrap items-center gap-2">
        <input
          value={copyId}
          onChange={(e) => setCopyId(e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, ''))}
          placeholder={t('worlds.newIdPlaceholder')}
          className="w-64 rounded-md px-2 py-1 text-xs outline-none"
          style={{ background: 'var(--panel2)', border: '1px solid var(--border)', color: 'var(--text)' }}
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
          <div className="text-xs" style={{ color: 'var(--dim)' }}>
            {t('worlds.noSnapshots')}
          </div>
        ) : (
          <div className="flex flex-col gap-1.5">
            {snapshots.map((s) => (
              <div
                key={s.name}
                className="flex items-center gap-3 rounded-lg px-3 py-2"
                style={{ background: 'var(--panel2)', border: '1px solid var(--border)' }}
              >
                <span className="text-xs font-medium">{s.name}</span>
                {s.description && (
                  <span className="text-[11px]" style={{ color: 'var(--dim)' }}>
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
      <span className="text-[11px]" style={{ color: 'var(--dim)' }}>
        {world.id}
      </span>
      <span className="ml-auto flex items-center gap-1.5">
        {copying && (
          <input
            value={copyId}
            onChange={(e) => setCopyId(e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, ''))}
            placeholder={t('worlds.newIdPlaceholder')}
            className="w-48 rounded-md px-2 py-1 text-xs outline-none"
            style={{ background: 'var(--panel2)', border: '1px solid var(--border)', color: 'var(--text)' }}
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
        border: `1px solid ${armed ? 'var(--red)' : 'var(--border)'}`,
        background: disabled ? 'transparent' : armed ? 'rgba(244,33,46,.12)' : 'var(--chip)',
        color: disabled ? 'var(--dim)' : armed ? 'var(--red)' : 'var(--text)',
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

function SettingsView() {
  const { t } = useI18n();
  const cards: { titleKey: MessageKey; descKey: MessageKey }[] = [
    { titleKey: 'settings.media', descKey: 'settings.mediaDesc' },
    { titleKey: 'settings.video', descKey: 'settings.videoDesc' },
    { titleKey: 'settings.llm', descKey: 'settings.llmDesc' },
    { titleKey: 'settings.studio', descKey: 'settings.studioDesc' },
  ];
  return (
    <ComingView titleKey="settings.title" leadKey="settings.lead">
      <div className="grid grid-cols-2 gap-3.5">
        {cards.map((c) => (
          <div key={c.titleKey} className="rounded-xl p-4" style={{ background: 'var(--panel)', border: '1px solid var(--border)' }}>
            <div className="flex items-center gap-2 text-sm font-semibold">
              {t(c.titleKey)}
              <span
                className="rounded-md px-1.5 text-[10px]"
                style={{ background: 'var(--chip)', border: '1px solid var(--border)', color: 'var(--amber)' }}
              >
                {t('settings.comingSoon')}
              </span>
            </div>
            <p className="mt-1 text-xs" style={{ color: 'var(--dim)' }}>
              {t(c.descKey)}
            </p>
          </div>
        ))}
      </div>
    </ComingView>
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
      style={{ height: collapsed ? 38 : 216, background: 'var(--panel2)', borderTop: '1px solid var(--border)' }}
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
          style={{ background: 'var(--chip)', border: '1px solid var(--border)', color: 'var(--text)' }}
        >
          <option value="all">{t('log.levelAll')}</option>
          <option value="warn">{t('log.levelWarn')}</option>
          <option value="error">{t('log.levelError')}</option>
        </select>
        <label className="flex items-center gap-1.5 px-1 text-[11px]" style={{ color: 'var(--dim)' }}>
          <input type="checkbox" checked={autoscroll} onChange={(e) => setAutoscroll(e.target.checked)} />
          {t('log.autoscroll')}
        </label>
        <button
          onClick={onClear}
          className="rounded-md px-2 py-0.5 text-[11px]"
          style={{ border: '1px solid var(--border)', background: 'var(--chip)' }}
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
            <span style={{ color: 'var(--dim)' }}>{t('log.empty')}</span>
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
      style={{ background: on ? 'var(--panel3)' : 'transparent', color: on ? 'var(--text)' : 'var(--dim)' }}
    >
      {label}
      {count != null && count > 0 && (
        <span
          className="ml-1.5 inline-block min-w-[15px] rounded-lg px-1 text-center text-[10px]"
          style={{ background: 'var(--chip)', color: 'var(--dim)' }}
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
        <span className="shrink-0" style={{ color: 'var(--dim)' }}>
          {row.ts}
        </span>
      )}
      {row.tag && (
        <span className="w-11 shrink-0 font-bold" style={{ color: row.color }}>
          {row.tag}
        </span>
      )}
      {showSrc && (
        <span className="w-[52px] shrink-0" style={{ color: 'var(--purple)' }}>
          {row.svc}
        </span>
      )}
      <span style={{ color: row.tag ? 'var(--text)' : row.color }}>{row.text}</span>
    </div>
  );
}

// ── 日志解析 ─────────────────────────────────────────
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
interface ParsedRow extends ParsedLine {
  svc: ServiceId;
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function parseLine(line: string): ParsedLine {
  if (line.startsWith('[studio]')) return { color: 'var(--blue)', tag: 'STUDIO', text: line.replace(/^\[studio\]\s*/, '') };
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
  if (/(error|EADDRINUSE|in use|failed|cannot|refused)/i.test(line)) return { tag: 'ERROR', color: 'var(--red)', text: line };
  if (/\bwarn/i.test(line)) return { tag: 'WARN', color: 'var(--amber)', text: line };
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
