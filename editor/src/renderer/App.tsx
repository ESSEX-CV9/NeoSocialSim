import { useEffect } from 'react';
import { useTheme, useI18n, PaletteDropdown, GlassSlider } from '@socialsim/ui';
import { Rail } from './shell/Rail.js';
import { DockLayout } from './shell/DockLayout.js';
import { InfoBar } from './shell/InfoBar.js';
import { WindowControls } from './shell/WindowControls.js';
import { useActiveWorld } from './hooks/useActiveWorld.js';
import { loadShellLayout, resetWorkspaceLayout, hasWorkspaceOverride, useShellState } from './state/layout-store.js';
import { applyEditorBackground } from './state/editor-bg.js';
import { infoOn } from './state/info-store.js';
import { workspaceById } from './workspaces/workspaces.js';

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

  // 跟随活动世界加载外壳布局 + 应用该世界的编辑器背景图；world.id 变化时重载。
  useEffect(() => {
    void loadShellLayout();
    void applyEditorBackground(window.editor.backendUrl, world.id);
  }, [world.id]);

  const wsDef = workspaceById[workspace];
  const wsName = wsDef ? t(wsDef.name) : workspace;

  return (
    <div className="h-screen flex flex-col text-(--text)">
      {/* 顶栏 = 自绘标题栏（无边框窗口）：整条为拖动区，交互控件标 app-no-drag。玻璃质感透出画布。 */}
      <header className="app-drag flex items-center gap-3 pl-3 h-12 shrink-0 bg-(--glass-2) border-b border-(--border) glass-blur">
        <span className="flex items-center gap-2 font-semibold tracking-tight">
          <span
            className="w-[22px] h-[22px] rounded-[7px] grid place-items-center text-(--accent-ink)"
            style={{ background: 'var(--grad-accent)', boxShadow: '0 2px 8px color-mix(in oklab, var(--accent) 45%, transparent)' }}
          >
            <i className="ri-node-tree text-[13px]" />
          </span>
          {t('shell.brand')} <span className="text-(--text-dim) font-medium">{t('shell.brandSuffix')}</span>
        </span>
        {/* 左上角只读世界信息（切换/新建在总览的世界管理面板）。 */}
        <span className="flex items-center gap-2 bg-(--card) border border-(--border) rounded-lg px-2.5 py-1 text-xs">
          <span className="w-1.5 h-1.5 rounded-full" style={{ background: !world.connected ? 'var(--warn)' : world.paused ? 'var(--warn)' : 'var(--good)' }} />
          {world.id ? <><b>{world.id}</b><span className="text-(--text-dim)">{world.name}</span></> : <span className="text-(--text-dim)">{t('shell.backendDown')}</span>}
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
        </div>
        <WindowControls />
      </header>

      {/* 主区：rail + 面板区（dockview） */}
      <div className="flex-1 min-h-0 flex">
        <Rail />
        <div className="flex-1 min-w-0">
          <DockLayout colorScheme={theme.resolvedMode} />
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
            <span className="flex items-center gap-1.5">
              <span className="w-1.5 h-1.5 rounded-full" style={{ background: 'var(--warn)' }} />
              {t('shell.backendDown')}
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
