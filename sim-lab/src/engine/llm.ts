/**
 * 【node-only，勿被浏览器打包】沙盒 LLM 接入：
 *  - provider / baseUrl / model 走沙盒设置（agent-config.json，设置面板可改）；
 *  - **只从 data/llm-config.json 取 API key**（那个旧文件已废弃、目前只用来存 key）；
 *  - 桥接 simulator 的 Provider 实现真调用，provider 走动态 import（openai/anthropic SDK 不进浏览器包）。
 * 只在 headless（smoke）+ refill-system + agent 里用；UI 走缓冲池/沙盒端点，不引用本文件。
 */
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { get } from './tuning';
import { loadAgentConfig } from '../server/agent-config';
import type { LLMProvider } from '../../../simulator/src/llm/types';

// sim-lab/src/engine → 上三级 = 仓库根（与 assembler 桥接同一越界路径约定）。
const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const KEY_PATH = path.join(repoRoot, 'data', 'llm-config.json');

type ProviderKind = 'deepseek' | 'claude' | 'gemini';
interface ResolvedConfig {
  kind: ProviderKind;
  apiKey: string;
  baseUrl: string | undefined;
  model: string;
}

/** 仅从 data/llm-config.json 取 API key（旧文件目前只存 key）。顶层 apiKey 优先，回退 providers[].apiKey。 */
function readApiKey(): string | null {
  if (!existsSync(KEY_PATH)) return null;
  try {
    const raw = JSON.parse(readFileSync(KEY_PATH, 'utf-8').replace(/^﻿/, '')) as Record<string, unknown>;
    if (typeof raw.apiKey === 'string' && raw.apiKey) return raw.apiKey;
    const providers = raw.providers as Array<{ apiKey?: string }> | undefined;
    const hit = providers?.find((p) => p.apiKey);
    return hit?.apiKey ?? null;
  } catch {
    return null;
  }
}

/** provider/baseUrl/model 取自沙盒设置；key 取自 llm-config.json。缺 key 返回 null。 */
function resolveConfig(): ResolvedConfig | null {
  const apiKey = readApiKey();
  if (!apiKey) return null;
  const s = loadAgentConfig();
  const defaults: Record<ProviderKind, string> = {
    deepseek: 'deepseek-chat',
    claude: 'claude-haiku-4-5-20251001',
    gemini: 'gemini-1.5-flash',
  };
  const kind: ProviderKind = s.provider === 'claude' || s.provider === 'gemini' ? s.provider : 'deepseek';
  return { kind, apiKey, baseUrl: s.baseUrl || undefined, model: s.model || defaults[kind] };
}

let cached: Promise<{ provider: LLMProvider; model: string } | null> | null = null;

async function build(): Promise<{ provider: LLMProvider; model: string } | null> {
  const cfg = resolveConfig();
  if (!cfg) {
    console.warn('[sim-lab llm] 未找到可用的 LLM 配置（data/llm-config.json），LLM 成品帖将全部落确定性兜底');
    return null;
  }
  let provider: LLMProvider;
  if (cfg.kind === 'deepseek') {
    const { DeepSeekProvider } = await import('../../../simulator/src/llm/provider-deepseek');
    provider = cfg.baseUrl ? new DeepSeekProvider(cfg.apiKey, cfg.baseUrl) : new DeepSeekProvider(cfg.apiKey);
  } else if (cfg.kind === 'claude') {
    const { ClaudeProvider } = await import('../../../simulator/src/llm/provider-claude');
    provider = new ClaudeProvider(cfg.apiKey);
  } else {
    console.warn('[sim-lab llm] 暂未在沙盒接入 gemini，LLM 成品帖将落确定性兜底');
    return null;
  }
  return { provider, model: cfg.model };
}

/** 取（缓存的）provider；无配置返回 null。 */
export function getLlm(): Promise<{ provider: LLMProvider; model: string } | null> {
  if (!cached) cached = build();
  return cached;
}

/** 配置状态（不含 key），供设置面板显示是否就绪。 */
export function llmInfo(): { configured: boolean; provider?: string; model?: string } {
  const cfg = resolveConfig();
  if (!cfg) return { configured: false };
  return { configured: true, provider: cfg.kind, model: cfg.model };
}

export interface Recipe {
  scene: string;
  mode: string;
  count: number;
}

/** 把 LLM 输出按行拆成成品帖：去编号 / 项目符号 / 首尾引号，丢空行与开场白。 */
function parsePosts(text: string): string[] {
  return text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .map((l) => l.replace(/^[-*•]\s*/, '').replace(/^\d+\s*[.、)]\s*/, '').trim())
    .map((l) => l.replace(/^[「『“"']+/, '').replace(/[」』”"']+$/, '').trim())
    .filter((l) => l.length > 0 && !/^(好的|以下是|这是|输出|示例|当然)/.test(l));
}

/** 占位符替换（避免依赖 String.replaceAll 的 lib 目标）。 */
function fillTemplate(tpl: string, vars: Record<string, string>): string {
  return Object.entries(vars).reduce((s, [k, v]) => s.split(`{${k}}`).join(v), tpl);
}

/** 按配方批量生成成品顶层帖（A 路盲生成，不含具体 NPC 人设）。失败/无配置返回 []。 */
export async function generatePosts(recipe: Recipe): Promise<string[]> {
  const llm = await getLlm();
  if (!llm) return [];
  const prompt = get<{ system: string; userTemplate: string; stanceByMode: Record<string, string> }>('llm.prompt');
  const maxTokens = get<number>('llm.maxTokens');
  const stance = prompt.stanceByMode[recipe.mode] ?? prompt.stanceByMode['正常讨论'] ?? '真实用户的日常讨论';
  const user = fillTemplate(prompt.userTemplate, {
    scene: recipe.scene,
    count: String(recipe.count),
    stance,
  });
  try {
    const res = await llm.provider.chat({
      system: prompt.system,
      messages: [{ role: 'user', content: user }],
      maxTokens,
      model: llm.model,
    });
    const text = res.content
      .filter((b) => b.type === 'text')
      .map((b) => (b as { text: string }).text)
      .join('\n');
    return parsePosts(text);
  } catch (err) {
    console.warn(`[sim-lab llm] 生成失败（${recipe.scene}/${recipe.mode}）：${(err as Error).message}`);
    return [];
  }
}
