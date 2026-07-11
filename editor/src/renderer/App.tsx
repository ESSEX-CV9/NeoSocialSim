import { useEffect } from 'react';
import { Rail } from './shell/Rail.js';
import { WorkspaceView } from './shell/WorkspaceView.js';
import { InfoBar } from './shell/InfoBar.js';
import { WorldMenu } from './shell/WorldMenu.js';
import { useActiveWorld } from './hooks/useActiveWorld.js';
import { loadShellLayout, resetWorkspaceLayout, useShellState } from './state/layout-store.js';
import { infoOn } from './state/info-store.js';
import { workspaceById } from './workspaces/workspaces.js';

/**
 * 编辑器外壳（自建，取代 dockview）：顶栏 + 左竖 rail 工作区导航 + 工作区容器（排好的可拖三栏）+ 底部状态条含 Info 栏。
 * 设计见 docs/editor-redesign.md。布局跟随活动世界（layout-store 落该世界 editor-layouts.json 的 last）。
 */
function formatTime(ms: number): string {
  const d = new Date(ms);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

export function App() {
  const world = useActiveWorld();
  const { workspace, layouts } = useShellState();
  const ov = layouts[workspace];
  const hasOverride = !!ov && (Object.keys(ov.panels).length > 0 || Object.keys(ov.widths).length > 0);

  // 跟随活动世界加载外壳布局；world.id 变化时重载。
  useEffect(() => {
    void loadShellLayout();
  }, [world.id]);

  const wsName = workspaceById[workspace]?.name ?? workspace;

  return (
    <div className="h-screen flex flex-col bg-(--bg) text-(--text)">
      {/* 顶栏 */}
      <header className="flex items-center gap-3 px-3 h-12 shrink-0 bg-(--panel) border-b border-(--border)">
        <span className="font-bold">
          NewSocialSim <span className="text-(--blue)">Studio</span>
        </span>
        <WorldMenu activeId={world.id} activeName={world.name} paused={world.paused} />
        {world.connected && (
          <div className="text-(--dim) text-xs tabular-nums">
            <i className="ri-time-line" /> <b className="text-(--text)">{formatTime(world.currentSimMs)}</b> ×{world.scale}
          </div>
        )}
        <div className="flex-1" />
        <button
          onClick={() => resetWorkspaceLayout(workspace)}
          disabled={!hasOverride}
          {...infoOn('把当前工作区的分栏与栏宽退回默认布局（不影响其它工作区）。')}
          className={`flex items-center gap-1 px-2 h-7 rounded border text-xs ${
            hasOverride
              ? 'border-(--border) text-(--dim) hover:text-(--text) hover:border-(--blue) cursor-pointer'
              : 'border-(--border) text-(--dim) opacity-40 cursor-default'
          }`}
        >
          <i className="ri-layout-grid-line" /> 恢复默认布局
        </button>
      </header>

      {/* 主区：rail + 工作区容器 */}
      <div className="flex-1 min-h-0 flex">
        <Rail />
        <div className="flex-1 min-w-0">
          <WorkspaceView />
        </div>
      </div>

      {/* 底部状态条：左 Info 栏 · 右 运行态 + 当前工作区 */}
      <footer className="flex items-center gap-4 px-3 h-6 shrink-0 bg-(--panel) border-t border-(--border) text-[11px]">
        <InfoBar />
        <span className="ml-auto flex items-center gap-3 text-(--dim)">
          {world.connected ? (
            <>
              <span className="flex items-center gap-1.5">
                <span className="w-1.5 h-1.5 rounded-full" style={{ background: world.paused ? 'var(--amber)' : 'var(--green)' }} />
                {world.paused ? '已暂停' : '运行中'}
              </span>
              <span>
                世界 {world.id} · ×{world.scale}
              </span>
            </>
          ) : (
            <span className="flex items-center gap-1.5">
              <span className="w-1.5 h-1.5 rounded-full" style={{ background: 'var(--amber)' }} />
              编辑器后端未连接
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
