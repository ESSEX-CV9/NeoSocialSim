/**
 * 沙盒 LLM 服务：把三条 LLM 路径统一接到 simulator 现成基础设施（loadLLMConfig + createProvider + LLMScheduler + AgentRuntime）。
 *  - generatePosts：A 路盲批量生成顶层帖（refill 补水用）。
 *  - generateContent：half_llm 现场单生成（状态机定动作、LLM 只写那条文本）。
 *  - runAgent：pure_llm agentic 循环（LLM 自主浏览+决定+生成）。
 * 全部经 LLMScheduler 限流；无可用配置或调用失败一律 degrade（返回 [] / null / ok:false），由调用方落确定性兜底。
 * 模型档：本波全用 lowModel（成本优先，见交接对齐 2026-06-26）。
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { AgentRuntime } from '../llm/agent-runtime.js';
import { LLMScheduler } from '../llm/scheduler.js';
import { loadLLMConfig } from '../llm/config.js';
import { createProvider } from '../llm/provider-factory.js';
import type { LLMConfig, LLMProvider } from '../llm/types.js';
import { logger } from '../logger.js';
import { get } from './tuning.js';
import type { PersonaPromptService } from './persona-prompt.js';
import { createSandboxAgentTools } from './agent-tools.js';
import type { AgentSnapshot, AgentRunResult, AgentStep, ContentRequest } from './agent-protocol.js';

/** 盲生成配方（按 场景|模式 批量产顶层帖）。 */
export interface Recipe {
  scene: string;
  mode: string;
  count: number;
}

interface ContentGenCfg {
  genreInstr: Record<string, string>;
  intentInstr: Record<string, string>;
  systemTemplate: string;
  maxTokens: number;
}
interface AgentCfg {
  systemPrompt: string;
  userMessage: string;
  maxSteps: number;
  maxTokens: number;
}
interface RefillPromptCfg {
  system: string;
  userTemplate: string;
  stanceByMode: Record<string, string>;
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

/** 取首个非空行，去首尾引号（单生成 / 单回复用）。 */
function cleanLine(text: string): string {
  const line = text.split(/\r?\n/).map((s) => s.trim()).find((s) => s.length > 0) ?? '';
  return line.replace(/^[「『“"']+/, '').replace(/[」』”"']+$/, '').trim();
}

function fillTemplate(tpl: string, vars: Record<string, string>): string {
  return Object.entries(vars).reduce((s, [k, v]) => s.split(`{${k}}`).join(v), tpl);
}

/** assistant/tool 日志条 → 对外 AgentStep（去 timestamp/tokens）。 */
function toStep(e: { step: number; role: 'assistant' | 'tool'; content: string; toolName?: string; toolInput?: Record<string, unknown> }): AgentStep {
  return {
    step: e.step,
    role: e.role,
    content: e.content,
    ...(e.toolName !== undefined ? { toolName: e.toolName } : {}),
    ...(e.toolInput !== undefined ? { toolInput: e.toolInput } : {}),
  };
}

export class SandboxLlm {
  private provider: LLMProvider | null = null;
  private model = '';
  private scheduler = new LLMScheduler(2);
  private persona: PersonaPromptService | null = null;

  constructor(dataDir: string) {
    const cfg = resolveLlmConfig(dataDir);
    if (cfg) {
      this.provider = createProvider(cfg);
      this.model = cfg.lowModel || cfg.highModel;
      logger.info(`[sandbox-llm] LLM 就绪：${cfg.provider} / ${this.model}`);
    } else {
      logger.info('[sandbox-llm] 未找到可用 LLM 配置（data/llm-config.json），LLM 路径将全部 degrade 到确定性兜底');
    }
  }

  /** 配置是否就绪（供 snapshot.llmConfigured / 面板显示）。 */
  get configured(): boolean {
    return this.provider !== null;
  }

  /** 绑定当前世界的人设话术服务（loadWorld 时调）。 */
  bindPersona(persona: PersonaPromptService): void {
    this.persona = persona;
  }

  /** A 路：按配方盲批量生成顶层帖。失败/无配置返回 []。 */
  async generatePosts(recipe: Recipe): Promise<string[]> {
    if (!this.provider) return [];
    const prompt = get<RefillPromptCfg>('llm.prompt');
    const maxTokens = get<number>('llm.maxTokens');
    const stance = prompt.stanceByMode[recipe.mode] ?? prompt.stanceByMode['正常讨论'] ?? '真实用户的日常讨论';
    const user = fillTemplate(prompt.userTemplate, { scene: recipe.scene, count: String(recipe.count), stance });
    return this.scheduler.enqueue('low', `补水 ${recipe.scene}/${recipe.mode}`, async () => {
      try {
        const res = await this.provider!.chat({
          system: prompt.system,
          messages: [{ role: 'user', content: user }],
          maxTokens,
          model: this.model,
        });
        return parsePosts(textOf(res.content));
      } catch (err) {
        logger.warn(`[sandbox-llm] 补水失败（${recipe.scene}/${recipe.mode}）：${(err as Error).message}`);
        return [];
      }
    });
  }

  /** half_llm：状态机已定动作，LLM 只把那条内容文本写出来。失败/无配置返回 null。 */
  async generateContent(req: ContentRequest): Promise<string | null> {
    if (!this.provider) return null;
    const cfg = get<ContentGenCfg>('llm.contentGen');
    const handle = req.actor.handle;
    const personaText = this.persona?.describePersona(handle, req.actor.alignment, req.actor.traits) ?? '';
    const moodText = this.persona?.describeMood(handle, req.actor.mood) ?? '';
    const system = fillTemplate(cfg.systemTemplate, {
      persona: personaText || '普通用户',
      mood: moodText || '状态平平',
    });

    let user: string;
    if (req.spec.kind === 'post') {
      const g = cfg.genreInstr[req.spec.genre] ?? '发条帖';
      const hint = req.spec.topicHints.length ? `可以围绕这些聊：${req.spec.topicHints.join('、')}。` : '';
      user = `请以你的身份发一条关于「${req.spec.scene ?? '日常'}」的顶层帖，${g}。${hint}一两句话，完整、是个能让人接话的话题。`;
    } else {
      const i = cfg.intentInstr[req.spec.intent] ?? '回复';
      user = `有人发了这条帖：「${req.parentText ?? ''}」。请以你的身份${i}地回复它，一两句话，贴着对方在说的内容、别跑题。`;
    }

    return this.scheduler.enqueue('normal', `生成内容 ${handle}`, async () => {
      try {
        const res = await this.provider!.chat({
          system,
          messages: [{ role: 'user', content: user }],
          maxTokens: cfg.maxTokens,
          model: this.model,
        });
        return cleanLine(textOf(res.content)) || null;
      } catch (err) {
        logger.warn(`[sandbox-llm] 内容生成失败（${handle}）：${(err as Error).message}`);
        return null;
      }
    });
  }

  /** pure_llm：跑一次 agentic 循环（复用真 AgentRuntime + 沙盒工具）。无配置/失败返回 ok:false。 */
  async runAgent(snap: AgentSnapshot): Promise<AgentRunResult> {
    if (!this.provider || !this.persona) {
      return { ok: false, finalText: '', steps: [], actions: [], error: '未配置可用的 LLM' };
    }
    const cfg = get<AgentCfg>('llm.agent');
    const a = snap.acting;
    const system = fillTemplate(cfg.systemPrompt, {
      name: a.displayName,
      persona: this.persona.describePersona(a.handle, a.alignment, a.traits) || '（普通路人）',
      mood: this.persona.describeMood(a.handle, a.mood) || '（状态平平）',
      factions: a.factions.join('、') || '（无）',
    });
    const tools = createSandboxAgentTools(snap, this.persona);
    const runtime = new AgentRuntime(this.provider, tools);

    return this.scheduler.enqueue('low', `agent ${a.handle}`, async () => {
      try {
        const result = await runtime.run({
          systemPrompt: system,
          userMessage: cfg.userMessage,
          toolContext: { token: '', adminToken: '', userId: String(a.userId), handle: a.handle },
          model: this.model,
          maxSteps: cfg.maxSteps,
          maxTokens: cfg.maxTokens,
        });
        return {
          ok: true,
          finalText: result.finalText,
          steps: result.log.map(toStep),
          actions: tools.actions,
          tokens: { input: result.totalTokens.input, output: result.totalTokens.output },
        };
      } catch (err) {
        return { ok: false, finalText: '', steps: [], actions: [], error: (err as Error).message };
      }
    });
  }

  /** 调度器状态（面板/调试用）。 */
  schedulerStatus(): { queued: number; running: number } {
    return { queued: this.scheduler.getQueueSize(), running: this.scheduler.getRunningCount() };
  }
}

function textOf(content: Array<{ type: string }>): string {
  return content
    .filter((b): b is { type: 'text'; text: string } => b.type === 'text')
    .map((b) => b.text)
    .join('\n');
}

const PROVIDER_DEFAULT_MODEL: Record<LLMConfig['provider'], string> = {
  deepseek: 'deepseek-chat',
  claude: 'claude-haiku-4-5-20251001',
  gemini: 'gemini-2.5-flash',
};

/**
 * 解析沙盒可用的 LLM 配置，**兼容两种 data/llm-config.json 形态**：
 *  - 编辑器新格式（providers[] + highModel="id|model"）→ 走 loadLLMConfig；
 *  - 旧/简单格式（顶层 provider + apiKey，无 model）→ 直读、补该 provider 的默认模型。
 * 都拿不到可用 key 返回 null（LLM 路径全 degrade）。
 */
function resolveLlmConfig(dataDir: string): LLMConfig | null {
  const path = join(dataDir, 'llm-config.json');
  const editorFmt = loadLLMConfig(path);
  if (editorFmt) return editorFmt;
  if (!existsSync(path)) return null;
  let raw: Record<string, unknown>;
  try {
    raw = JSON.parse(readFileSync(path, 'utf-8').replace(/^﻿/, '')) as Record<string, unknown>;
  } catch {
    return null;
  }
  const apiKey =
    (typeof raw.apiKey === 'string' && raw.apiKey) ||
    (raw.providers as Array<{ apiKey?: string }> | undefined)?.find((p) => p.apiKey)?.apiKey;
  if (!apiKey) return null;
  const sourceMap: Record<string, LLMConfig['provider']> = {
    deepseek: 'deepseek', openai: 'deepseek', anthropic: 'claude', claude: 'claude', google: 'gemini', gemini: 'gemini',
  };
  const provider = sourceMap[String(raw.provider ?? 'deepseek')] ?? 'deepseek';
  const model = (typeof raw.model === 'string' && raw.model) || PROVIDER_DEFAULT_MODEL[provider];
  return {
    provider,
    apiKey,
    highModel: model,
    lowModel: model,
    baseUrl: typeof raw.baseUrl === 'string' && raw.baseUrl ? raw.baseUrl : undefined,
    proxy: undefined,
  };
}
