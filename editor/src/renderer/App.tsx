import { useEffect, useState } from 'react';
import { useTheme, useI18n, PaletteDropdown, GlassSlider } from '@socialsim/ui';
import type { ServiceStatus } from '../main/types.js';
import { Rail } from './shell/Rail.js';
import { DockLayout } from './shell/DockLayout.js';
import { ErrorBoundary } from './shell/ErrorBoundary.js';
import { InfoBar } from './shell/InfoBar.js';
import { WindowControls } from './shell/WindowControls.js';
import { useActiveWorld } from './hooks/useActiveWorld.js';
import { loadShellLayout, resetWorkspaceLayout, hasWorkspaceOverride, useShellState, setWorkspace } from './state/layout-store.js';
import { applyEditorBackground } from './state/editor-bg.js';
import { infoOn } from './state/info-store.js';
import { openTutorial } from './state/tutorial.js';
import { workspaceById } from './workspaces/workspaces.js';
import logoUrl from './assets/logo.png';

/**
 * 编辑器外壳：顶栏 + 左竖 rail 工作区导航 + 面板区（dockview，自由停靠）+ 底部状态条含 Info 栏。
 * 设计见 docs/editor-redesign.md。布局跟随活动世界（layout-store 落该世界 editor-layouts.json 的 last）。
 */
function formatTime(ms: number): string {
  const d = new Date(ms);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

export function App() {
  const theme = useTheme(); // 在 <html> 打 data-palette/data-mode（默认 Slate/dark），驱动 theme.css 令牌系统
  const { t, locale, setLocale } = useI18n();
  const world = useActiveWorld();
  const { workspace } = useShellState();
  const hasOverride = hasWorkspaceOverride(workspace);

  // 后端服务器（:3000）运行态：非主页页面在它没起时锁住（编辑器数据全依赖它）。
  const [serverStatus, setServerStatus] = useState<ServiceStatus>('stopped');
  useEffect(() => {
    let alive = true;
    void window.host.getStatuses().then((st) => {
      if (!alive) return;
      const s = st.find((x) => x.id === 'server');
      if (s) setServerStatus(s.status);
    });
    const off = window.host.onStatus((p) => {
      if (p.id === 'server') setServerStatus(p.status);
    });
    return () => {
      alive = false;
      off();
    };
  }, []);
  // 主页本身是启动后端的地方，不锁；其余工作区在后端未运行时锁住。
  const gated = workspace !== 'home' && serverStatus !== 'running';

  // 编辑器背景图是编辑器全局外观（纯前端、不依赖后端），启动应用一次。
  useEffect(() => {
    void applyEditorBackground();
  }, []);
  // 跟随活动世界加载外壳布局；world.id 变化时重载。
  useEffect(() => {
    void loadShellLayout();
  }, [world.id]);

  const wsDef = workspaceById[workspace];
  const wsName = wsDef ? t(wsDef.name) : workspace;

  return (
    <div className="h-screen flex flex-col text-(--text)">
      {/* 顶栏 = 自绘标题栏（无边框窗口）：整条为拖动区，交互控件标 app-no-drag。玻璃质感透出画布。 */}
      <header className="app-drag flex items-center gap-3 pl-3 h-12 shrink-0 bg-(--glass-2) border-b border-(--border) glass-blur">
        <span className="flex items-center gap-2 font-semibold tracking-tight">
          <img src={logoUrl} alt="" className="w-[22px] h-[22px] shrink-0" draggable={false} />
          {t('shell.brand')} <span className="text-(--text-dim) font-medium">{t('shell.brandSuffix')}</span>
        </span>
        {/* 左上角只读世界信息（切换/新建在总览的世界管理面板）。 */}
        <span className="flex items-center gap-2 bg-(--card) border border-(--border) rounded-lg px-2.5 py-1 text-xs">
          <span className="w-1.5 h-1.5 rounded-full" style={{ background: !world.connected ? 'var(--warn)' : world.paused ? 'var(--warn)' : 'var(--good)' }} />
          {world.id ? (
            <><b>{world.id}</b><span className="text-(--text-dim)">{world.name}</span></>
          ) : (
            // 三态区分：有 error=后端真连不上；否则=后端在、只是还没打开世界（别张冠李戴报"后端未连接"）。
            <span className="text-(--text-dim)">{world.error ? t('shell.backendDown') : t('shell.noWorld')}</span>
          )}
        </span>
        {world.connected && (
          <span className="text-(--text-dim) text-xs tabular-nums">
            <i className="ri-time-line" /> <b className="text-(--text)">{formatTime(world.currentSimMs)}</b> ×{world.scale}
          </span>
        )}
        <div className="flex-1" />
        <div className="app-no-drag flex items-center gap-2 pr-1">
          {/* 配色下拉 + 玻璃虚实拉杆 + 明暗（明暗独立保留） */}
          <div {...infoOn(t('shell.palette.info'))}><PaletteDropdown title={t('shell.palette')} /></div>
          <div {...infoOn(t('shell.glass.info'))}><GlassSlider title={t('shell.glass')} /></div>
          <button
            className="ui-iconbtn"
            onClick={() => theme.setMode(theme.resolvedMode === 'dark' ? 'light' : 'dark')}
            title={theme.resolvedMode === 'dark' ? t('shell.mode.toLight') : t('shell.mode.toDark')}
            {...infoOn(t('shell.mode.info'))}
          >
            <i className={theme.resolvedMode === 'dark' ? 'ri-moon-line' : 'ri-sun-line'} />
          </button>
          <div className="ui-seg" role="group" aria-label={t('shell.lang')} {...infoOn(t('shell.lang.info'))}>
            <button aria-pressed={locale === 'zh-CN'} onClick={() => setLocale('zh-CN')}>中</button>
            <button aria-pressed={locale === 'en'} onClick={() => setLocale('en')}>EN</button>
          </div>
          <button
            onClick={() => resetWorkspaceLayout(workspace)}
            disabled={!hasOverride}
            {...infoOn(t('shell.resetLayout.info'))}
            className={`flex items-center gap-1 px-2 h-7 rounded-[9px] border text-xs transition-colors ${
              hasOverride
                ? 'border-(--border) text-(--text-dim) hover:text-(--text) hover:border-(--border-2) cursor-pointer'
                : 'border-(--border) text-(--text-dim) opacity-40 cursor-default'
            }`}
          >
            <i className="ri-layout-grid-line" /> {t('shell.resetLayout')}
          </button>
          {/* 手册：常驻入口，任何工作区任何时候都在这。逐章入口另在世界总览的进度清单上。 */}
          <button
            className="ui-iconbtn"
            onClick={() => openTutorial(locale)}
            title={t('shell.help')}
            aria-label={t('shell.help')}
            {...infoOn(t('shell.help.info'))}
          >
            <i className="ri-question-line" />
          </button>
        </div>
        <WindowControls />
      </header>

      {/* 主区：rail + 面板区（dockview） */}
      <div className="flex-1 min-h-0 flex">
        <Rail />
        <div className="flex-1 min-w-0 relative">
          {/* 面板崩溃只塌这块、不塌整个 App（key=workspace：切工作区自动清错） */}
          <ErrorBoundary key={workspace} title={t('err.boundary.title')} hint={t('err.boundary.hint')} retryLabel={t('err.boundary.retry')}>
            <DockLayout colorScheme={theme.resolvedMode} />
          </ErrorBoundary>
          {gated && <BackendGate t={t} status={serverStatus} />}
        </div>
      </div>

      {/* 底部状态条：左 Info 栏 · 右 运行态 + 当前工作区 */}
      <footer className="flex items-center gap-4 px-3 h-6 shrink-0 bg-(--glass-2) border-t border-(--border) glass-blur text-[11px]">
        <InfoBar />
        <span className="ml-auto flex items-center gap-3 text-(--text-dim)">
          {world.connected ? (
            <>
              <span className="flex items-center gap-1.5">
                <span className="w-1.5 h-1.5 rounded-full" style={{ background: world.paused ? 'var(--warn)' : 'var(--good)' }} />
                {world.paused ? t('shell.paused') : t('shell.running')}
              </span>
              <span>
                {t('shell.world')} {world.id} · ×{world.scale}
              </span>
            </>
          ) : (
            // 三态与顶栏一致：真连不上才报「未连接」；后端在、只是没有活动世界时如实说「未打开世界」。
            <span className="flex items-center gap-1.5">
              <span className="w-1.5 h-1.5 rounded-full" style={{ background: world.error ? 'var(--warn)' : 'var(--text-faint)' }} />
              {world.error ? t('shell.backendDown') : t('shell.noWorld')}
            </span>
          )}
          <span className="flex items-center gap-1.5">
            <i className="ri-layout-grid-line" />
            {wsName}
          </span>
        </span>
      </footer>
    </div>
  );
}

/**
 * 后端未启动时，非主页页面上的磨砂变暗锁层：说明 + 启动/重启后端 + 返回主页按钮。
 * 只铺在面板区（不含左侧 rail 与顶栏，rail 始终可点导航）。后端起来（server→running）即自动消失。
 */
function BackendGate({ t, status }: { t: (k: string) => string; status: ServiceStatus }) {
  const starting = status === 'starting';
  return (
    <div className="absolute inset-0 z-20 grid place-items-center backdrop-blur-md bg-black/40">
      <div className="w-[360px] max-w-[85%] rounded-2xl border border-(--border) bg-(--glass-2) glass-blur p-6 text-center shadow-lg">
        <div className="w-11 h-11 mx-auto mb-3 grid place-items-center rounded-xl bg-(--card) text-(--warn) text-xl">
          <i className="ri-plug-line" />
        </div>
        <div className="text-sm font-semibold text-(--text)">{t('home.backendGate.title')}</div>
        <div className="mt-1.5 text-xs text-(--text-dim) leading-relaxed">{t('home.backendGate.body')}</div>
        <div className="mt-4 flex items-center justify-center gap-2">
          <button
            disabled={starting}
            onClick={() => void window.host.start('server')}
            className="rounded-lg px-3 py-1.5 text-xs font-semibold text-(--accent-ink) disabled:opacity-60"
            style={{ background: 'var(--grad-accent)' }}
          >
            {starting ? t('home.backendGate.starting') : t('home.backendGate.start')}
          </button>
          <button
            onClick={() => void window.host.restart('server')}
            className="rounded-lg px-3 py-1.5 text-xs border border-(--border) text-(--text-dim) hover:text-(--text)"
          >
            {t('home.backendGate.restart')}
          </button>
        </div>
        <button onClick={() => setWorkspace('home')} className="mt-3 text-[11px] text-(--text-dim) hover:text-(--accent)">
          ← {t('home.backendGate.home')}
        </button>
      </div>
    </div>
  );
}
