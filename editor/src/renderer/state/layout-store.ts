import { useSyncExternalStore } from 'react';

/**
 * 外壳布局态（自建外壳，取代 dockview 的 toJSON/fromJSON 与那套水合门闩）：
 * 当前工作区 + 每个工作区各栏的宽度与换格覆盖。跟随活动世界，落该世界
 * editor-layouts.json 的 last 字段（复用既有 /api/layouts 端点，无需改后端 schema）。
 * 模块级 pub/sub 单例，同 pools-bus / selection 范式。
 */

/** 单个工作区的用户覆盖：某栏被换成别的面板类型 / 某栏被拖过的宽度（px）。键=栏序号。 */
export interface WorkspaceLayout {
  panels: Record<number, string>;
  widths: Record<number, number>;
}
export interface ShellState {
  /** 当前工作区 id（对应 workspaces 定义）。 */
  workspace: string;
  /** 各工作区的覆盖（缺省即用工作区定义的默认）。 */
  layouts: Record<string, WorkspaceLayout>;
}

const DEFAULT_WORKSPACE = 'overview';
let state: ShellState = { workspace: DEFAULT_WORKSPACE, layouts: {} };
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
    void fetch(`${backend()}/api/layouts/last`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ last: state }),
    }).catch(() => {
      /* 落盘失败不影响当前会话 */
    });
  }, 500);
}

function isShellState(v: unknown): v is ShellState {
  return !!v && typeof v === 'object' && typeof (v as ShellState).workspace === 'string';
}

/** 加载当前世界的外壳布局（GET /api/layouts 的 last）。旧 dockview 布局不兼容——识别不出即用默认。 */
export async function loadShellLayout(): Promise<void> {
  hydrated = false;
  try {
    const res = await fetch(`${backend()}/api/layouts`);
    if (res.ok) {
      const doc = (await res.json()) as { last?: unknown };
      if (isShellState(doc.last)) {
        state = { workspace: doc.last.workspace, layouts: doc.last.layouts ?? {} };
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

function patchLayout(ws: string, patch: (l: WorkspaceLayout) => WorkspaceLayout): void {
  const cur = state.layouts[ws] ?? { panels: {}, widths: {} };
  state = { ...state, layouts: { ...state.layouts, [ws]: patch(cur) } };
  emit();
  scheduleSave();
}

/** 换格：把某工作区某栏换成别的面板类型。 */
export function setColumnPanel(ws: string, col: number, panel: string): void {
  patchLayout(ws, (l) => ({ ...l, panels: { ...l.panels, [col]: panel } }));
}

/** 拖分隔条：设某工作区某栏宽度（px）。 */
export function setColumnWidth(ws: string, col: number, width: number): void {
  patchLayout(ws, (l) => ({ ...l, widths: { ...l.widths, [col]: Math.round(width) } }));
}

/** 恢复某工作区的默认布局：清掉它的换格/宽度覆盖，退回 workspaces 定义的默认三栏。 */
export function resetWorkspaceLayout(ws: string): void {
  if (!state.layouts[ws]) return; // 本就是默认，无改动
  const next = { ...state.layouts };
  delete next[ws];
  state = { ...state, layouts: next };
  emit();
  scheduleSave();
}

/** 某工作区当前是否有布局覆盖（供 UI 决定「恢复默认」是否可点）。 */
export function hasWorkspaceOverride(ws: string): boolean {
  const l = state.layouts[ws];
  return !!l && (Object.keys(l.panels).length > 0 || Object.keys(l.widths).length > 0);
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
