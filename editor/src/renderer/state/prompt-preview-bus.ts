import { useSyncExternalStore } from 'react';
import type { PromptPreviewRequest, PromptPreviewResponse, PromptRunResponse } from '@socialsim/shared';

/**
 * 提示词预览总线（模块级 pub/sub 单例，同 preview-bus / npc-bus 范式）：把"拼提示词"与"真跑一次"的
 * 取数从面板渲染里分出，结果发布给订阅者。预览经编辑器后端代理到模拟器下行桥真引擎（须模拟器在跑）。
 */

export interface PromptRunState {
  text: string | null;
  msg: string | null;
  loading: boolean;
}

export interface PromptPreviewState {
  /** 拼好的提示词 + 逐块明细 + 可拨维度。 */
  resp: PromptPreviewResponse | null;
  /** 预览出错/模拟器未运行的提示。 */
  msg: string | null;
  loading: boolean;
  /** 「真跑一次」的结果。 */
  run: PromptRunState;
}

let state: PromptPreviewState = { resp: null, msg: null, loading: false, run: { text: null, msg: null, loading: false } };
const listeners = new Set<() => void>();

function set(patch: Partial<PromptPreviewState>): void {
  state = { ...state, ...patch };
  for (const l of listeners) l();
}

function backend(): string {
  return window.editor.backendUrl;
}

/** 拼提示词预览：经后端代理模拟器下行桥真引擎，结果发布到总线。 */
export async function runPromptPreview(req: PromptPreviewRequest): Promise<void> {
  set({ loading: true, msg: null });
  try {
    const res = await fetch(`${backend()}/api/prompt-preview`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(req),
    });
    if (res.status === 503) { set({ resp: null, msg: '模拟器未运行，启动后可预览。', loading: false }); return; }
    const data = (await res.json()) as PromptPreviewResponse | { error: string };
    if ('error' in data) { set({ resp: null, msg: data.error, loading: false }); return; }
    set({ resp: data, msg: null, loading: false });
  } catch (e) {
    set({ resp: null, msg: String(e), loading: false });
  }
}

/** 真跑一次：就当前提示词让 RP 生成一条内容，结果发布到总线的 run 段。 */
export async function runPromptForReal(req: PromptPreviewRequest): Promise<void> {
  set({ run: { text: null, msg: null, loading: true } });
  try {
    const res = await fetch(`${backend()}/api/prompt-preview/run`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(req),
    });
    if (res.status === 503) { set({ run: { text: null, msg: '模拟器未运行，启动后可真跑。', loading: false } }); return; }
    const data = (await res.json()) as PromptRunResponse;
    set({ run: { text: data.text, msg: data.text ? null : (data.message ?? '未产出内容'), loading: false } });
  } catch (e) {
    set({ run: { text: null, msg: String(e), loading: false } });
  }
}

export function usePromptPreview(): PromptPreviewState {
  return useSyncExternalStore(
    (l) => { listeners.add(l); return () => { listeners.delete(l); }; },
    () => state,
  );
}
