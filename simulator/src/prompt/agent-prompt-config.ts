import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import type { AgentBlockOverride, AgentPromptOverride, AgentPromptsFile, AgentToolOverride } from '@socialsim/shared';
import { CORE_TOOLS } from '@socialsim/shared';
import { logger } from '../logger.js';

/**
 * Agent 提示词覆盖配置读取与合并（设计 docs/llm-layer/m5-agent-prompt-authoring.md §3）。
 * 三层就近覆盖：代码内置默认 < 全局 data/global-config/agent-prompts.json < 世界级
 * data/worlds/<id>/agent-prompts.json。合并粒度到每块每字段 / 每工具 / order 各流 / prefill。
 * 每次调用重读文件（编辑器存盘即热生效）；文件缺失/解析失败回落，不报错、不阻断发帖。
 */

/** 全局层文件路径。 */
export function globalAgentPromptsPath(dataDir: string): string {
  return path.join(dataDir, 'global-config', 'agent-prompts.json');
}

/** 世界层文件路径。 */
export function worldAgentPromptsPath(dataDir: string, worldId: string): string {
  return path.join(dataDir, 'worlds', worldId, 'agent-prompts.json');
}

function readFileSafe(fp: string): AgentPromptsFile | null {
  if (!existsSync(fp)) return null;
  try {
    const parsed = JSON.parse(readFileSync(fp, 'utf-8').replace(/^﻿/, '')) as AgentPromptsFile;
    return parsed && typeof parsed === 'object' && parsed.agents ? parsed : null;
  } catch (err) {
    logger.warn(`agent-prompts: 解析失败 ${fp}: ${String(err)}`);
    return null;
  }
}

/** 就近取值：世界层有值用世界层，否则全局层。 */
function pick<T>(w: T | undefined, g: T | undefined): T | undefined {
  return w !== undefined ? w : g;
}

/** 合并一个 agent 的两层覆盖（世界级盖全局，逐块逐字段 / 逐工具 / order 各流 / prefill）。 */
export function mergeAgentOverride(
  g?: AgentPromptOverride,
  w?: AgentPromptOverride,
): AgentPromptOverride | undefined {
  if (!g && !w) return undefined;
  const out: AgentPromptOverride = {};

  const blockKeys = new Set([...Object.keys(g?.blocks ?? {}), ...Object.keys(w?.blocks ?? {})]);
  if (blockKeys.size) {
    const blocks: Record<string, AgentBlockOverride> = {};
    for (const k of blockKeys) {
      const gb = g?.blocks?.[k];
      const wb = w?.blocks?.[k];
      const b: AgentBlockOverride = {};
      const override = pick(wb?.override, gb?.override);
      const before = pick(wb?.before, gb?.before);
      const after = pick(wb?.after, gb?.after);
      if (override !== undefined) b.override = override;
      if (before !== undefined) b.before = before;
      if (after !== undefined) b.after = after;
      if (Object.keys(b).length) blocks[k] = b;
    }
    if (Object.keys(blocks).length) out.blocks = blocks;
  }

  const toolNames = new Set([...Object.keys(g?.tools ?? {}), ...Object.keys(w?.tools ?? {})]);
  if (toolNames.size) {
    const tools: Record<string, AgentToolOverride> = {};
    for (const n of toolNames) {
      const desc = pick(w?.tools?.[n]?.description, g?.tools?.[n]?.description);
      const enabled = pick(w?.tools?.[n]?.enabled, g?.tools?.[n]?.enabled);
      const t: AgentToolOverride = {};
      if (desc !== undefined) t.description = desc;
      if (enabled !== undefined) t.enabled = enabled;
      if (Object.keys(t).length) tools[n] = t;
    }
    if (Object.keys(tools).length) out.tools = tools;
  }

  const orderSystem = pick(w?.order?.system, g?.order?.system);
  const orderUser = pick(w?.order?.user, g?.order?.user);
  if (orderSystem || orderUser) {
    out.order = { ...(orderSystem ? { system: orderSystem } : {}), ...(orderUser ? { user: orderUser } : {}) };
  }

  const prefill = pick(w?.prefill, g?.prefill);
  if (prefill !== undefined) out.prefill = prefill;

  return Object.keys(out).length ? out : undefined;
}

/** 解析某 agent 上下文的合并覆盖（重读两层文件；无则 undefined）。 */
export function resolveAgentOverride(
  dataDir: string,
  worldId: string,
  agentId: string,
): AgentPromptOverride | undefined {
  const g = readFileSafe(globalAgentPromptsPath(dataDir))?.agents?.[agentId];
  const w = readFileSafe(worldAgentPromptsPath(dataDir, worldId))?.agents?.[agentId];
  const merged = mergeAgentOverride(g, w);
  // 核心工具保护（清单 #17）：解析层剥掉对核心工具的禁用——手改 JSON 关了核心工具也炸不了 agent。
  if (merged?.tools) {
    for (const name of CORE_TOOLS[agentId] ?? []) {
      const t = merged.tools[name];
      if (t?.enabled === false) delete t.enabled;
      if (t && Object.keys(t).length === 0) delete merged.tools[name];
    }
  }
  return merged;
}
