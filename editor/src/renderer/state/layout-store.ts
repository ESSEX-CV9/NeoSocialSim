import { useSyncExternalStore } from 'react';
import type { SerializedDockview } from 'dockview-react';

/**
 * 外壳布局态：当前工作区 + 每个工作区各自的 dockview 序列化布局（用户拖拽/分割/浮动后的排布）。
 * 跟随活动世界，落该世界 editor-layouts.json 的 last 字段（复用既有 /api/layouts 端点）。
 * 模块级 pub/sub 单例，同 pools-bus / selection 范式。
 *
 * 与旧「自建栏」版的区别：不再存 panels/widths，改存整份 dockview 布局（toJSON 产物）。
 * 缺省（某工作区无存档）即由 DockLayout 按 workspaces 定义现搭默认布局。
 */

export interface ShellState {
  /** 当前工作区 id（对应 workspaces 定义）。 */
  workspace: string;
  /** 各工作区的 dockview 布局存档（缺省=用默认布局）。 */
  dock: Record<string, SerializedDockview>;
  /** 「恢复默认」计数：自增以令 DockLayout 重搭默认布局（key 变化触发重载）。 */
  resetNonce: number;
}

const DEFAULT_WORKSPACE = 'overview';
let state: ShellState = { workspace: DEFAULT_WORKSPACE, dock: {}, resetNonce: 0 };
let hydrated = false; // 加载完成前不写盘，免开机默认盖掉真实存档
const listeners = new Set<() => void>();

function emit(): void {
  for (const l of listeners) l();
}

function backend(): string {
  return window.editor.backendUrl;
}

let saveTimer: ReturnType<typeof setTimeout> | null = null;
function scheduleSave(): void {
  if (!hydrated) return;
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    // resetNonce 只是运行时信号，不入盘
    const persisted = { workspace: state.workspace, dock: state.dock };
    void fetch(`${backend()}/api/layouts/last`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ last: persisted }),
    }).catch(() => {
      /* 落盘失败不影响当前会话 */
    });
  }, 500);
}

function isShellState(v: unknown): v is { workspace: string; dock?: Record<string, SerializedDockview> } {
  return !!v && typeof v === 'object' && typeof (v as { workspace?: unknown }).workspace === 'string';
}

/** 加载当前世界的外壳布局（GET /api/layouts 的 last）。识别不出（旧格式）即用默认。 */
export async function loadShellLayout(): Promise<void> {
  hydrated = false;
  try {
    const res = await fetch(`${backend()}/api/layouts`);
    if (res.ok) {
      const doc = (await res.json()) as { last?: unknown };
      if (isShellState(doc.last)) {
        state = { workspace: doc.last.workspace, dock: doc.last.dock ?? {}, resetNonce: state.resetNonce + 1 };
        emit();
      }
    }
  } catch {
    /* 后端暂不可达：用默认，本次不写盘 */
  }
  hydrated = true;
}

export function setWorkspace(id: string): void {
  if (state.workspace === id) return;
  state = { ...state, workspace: id };
  emit();
  scheduleSave();
}

/** DockLayout 在用户改动布局后回存该工作区的 dockview 序列化布局。 */
export function saveDockLayout(ws: string, layout: SerializedDockview): void {
  const firstOverride = !(ws in state.dock); // 只在首次产生覆盖时 emit，免拖拽期间刷屏重渲染
  state = { ...state, dock: { ...state.dock, [ws]: layout } };
  if (firstOverride) emit(); // 令「恢复默认」按钮从禁用→可点
  scheduleSave();
}

/** 取某工作区的布局存档（DockLayout 切换/挂载时读；无存档=用默认）。 */
export function getDockLayout(ws: string): SerializedDockview | undefined {
  return state.dock[ws];
}

/** 恢复某工作区的默认布局：清掉存档并自增 resetNonce 令 DockLayout 重搭默认。 */
export function resetWorkspaceLayout(ws: string): void {
  const next = { ...state.dock };
  delete next[ws];
  state = { ...state, dock: next, resetNonce: state.resetNonce + 1 };
  emit();
  scheduleSave();
}

/** 某工作区当前是否有布局存档（供 UI 决定「恢复默认」是否可点）。 */
export function hasWorkspaceOverride(ws: string): boolean {
  return !!state.dock[ws];
}

/** 当前 dockview api 句柄（DockLayout 挂载时注册）：供「存为自定义布局」抓取当前排布 toJSON。 */
let dockApi: { toJSON(): SerializedDockview } | null = null;
export function registerDockApi(api: { toJSON(): SerializedDockview } | null): void {
  dockApi = api;
}
/** 抓当前 dock 的序列化排布（存自定义布局用）；没有活动 dock 返回 null。 */
export function captureCurrentDock(): SerializedDockview | null {
  return dockApi ? dockApi.toJSON() : null;
}

export function useShellState(): ShellState {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => {
        listeners.delete(l);
      };
    },
    () => state,
  );
}
