import path from 'node:path';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import type { AgentPromptsFile } from '@socialsim/shared';

/**
 * Agent 提示词覆盖配置文件（设计 docs/llm-layer/m5-agent-prompt-authoring.md §3）：
 * 全局层 data/global-config/agent-prompts.json + 世界层 data/worlds/<id>/agent-prompts.json。
 * 编辑器后端直读写（配置范式，社交站不经手）；模拟器每次组装重读同一文件即热生效。
 */

export type AgentPromptLayer = 'global' | 'world';

const EMPTY: AgentPromptsFile = { version: 1, agents: {} };

export function agentPromptsFile(dataDir: string, layer: AgentPromptLayer, worldId?: string): string {
  return layer === 'global'
    ? path.join(dataDir, 'global-config', 'agent-prompts.json')
    : path.join(dataDir, 'worlds', worldId ?? '', 'agent-prompts.json');
}

/** 读某层覆盖（容忍 BOM；无文件/解析失败/形态不符 = 空文件）。 */
export async function readAgentPrompts(dataDir: string, layer: AgentPromptLayer, worldId?: string): Promise<AgentPromptsFile> {
  try {
    const raw = (await readFile(agentPromptsFile(dataDir, layer, worldId), 'utf-8')).replace(/^﻿/, '');
    const parsed = JSON.parse(raw) as AgentPromptsFile;
    if (parsed && typeof parsed === 'object' && parsed.agents && typeof parsed.agents === 'object') {
      return { version: parsed.version ?? 1, agents: parsed.agents };
    }
    return { ...EMPTY };
  } catch {
    return { ...EMPTY };
  }
}

/** 写某层覆盖（整文件替换、临时文件+rename、无 BOM）。返回落盘形态。 */
export async function writeAgentPrompts(
  dataDir: string,
  layer: AgentPromptLayer,
  worldId: string | undefined,
  raw: unknown,
): Promise<AgentPromptsFile> {
  const input = (raw && typeof raw === 'object' ? raw : {}) as Partial<AgentPromptsFile>;
  const out: AgentPromptsFile = { version: input.version ?? 1, agents: input.agents ?? {} };
  const file = agentPromptsFile(dataDir, layer, worldId);
  await mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  await writeFile(tmp, JSON.stringify(out, null, 2), 'utf-8'); // 无 BOM
  await rename(tmp, file);
  return out;
}
