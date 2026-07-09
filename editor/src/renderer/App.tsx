import { useEffect } from 'react';
import { Rail } from './shell/Rail.js';
import { WorkspaceView } from './shell/WorkspaceView.js';
import { InfoBar } from './shell/InfoBar.js';
import { useActiveWorld } from './hooks/useActiveWorld.js';
import { loadShellLayout, useShellState } from './state/layout-store.js';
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
  const { workspace } = useShellState();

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
        {world.connected && (
          <div className="flex items-center gap-2 bg-(--chip) border border-(--border) rounded-lg px-2.5 py-1">
            <span className="w-1.5 h-1.5 rounded-full" style={{ background: world.paused ? 'var(--amber)' : 'var(--green)' }} />
            <b className="text-xs">{world.id}</b>
            <span className="text-(--dim) text-xs">{world.name}</span>
          </div>
        )}
        {world.connected && (
          <div className="text-(--dim) text-xs tabular-nums">
            <i className="ri-time-line" /> <b className="text-(--text)">{formatTime(world.currentSimMs)}</b> ×{world.scale}
          </div>
        )}
        <div className="flex-1" />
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
