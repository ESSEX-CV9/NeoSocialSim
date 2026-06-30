import type { LLMProvider } from '../llm/types.js';
import type { ApiClient } from '../api-client.js';
import type { Entity } from '../ecs/types.js';
import { AgentRuntime } from '../llm/agent-runtime.js';
import { createReadToolExecutor } from '../llm/tools.js';
import type { LLMScheduler } from '../llm/scheduler.js';

/**
 * CA 备料 agent（设计 m5-llm-statemachine-bridge §2.1）：为一次内容生产找齐上下文。
 * 用只读工具（浏览时间线 / 读设定 / 看人是谁）按需取材，整理成一份材料交给 RP，把「找资料」从「演角色」分出。
 * 跑 agentic 循环（边想边调工具）；产出是整理好的材料文本。
 */

const CA_SYSTEM = `你是内容生产前的"备料员"。任务：为指定账号即将发的内容找齐、整理上下文，供后续生成用。
用工具按需了解：browse_timeline 看最近大家在聊什么、read_lore/list_lore 查世界设定、read_npc_profile 看某人是谁。
不要自己写帖子、不要做任何发帖/点赞动作。最后用几句话总结"现在的环境与可用素材"（话题、氛围、相关背景），交给写手。`;

export interface CaResult {
  material: string;
  toolCalls: number;
  tokens: { input: number; output: number };
}

/** 为 entity 的一次发帖/回复备料。actionHint 描述这次要产出什么（顶层帖/回复某帖）。 */
export async function runContextAssembly(
  provider: LLMProvider,
  model: string,
  scheduler: LLMScheduler,
  api: ApiClient,
  adminToken: string,
  entity: Entity,
  actionHint: string,
  maxSteps = 6,
): Promise<CaResult> {
  const token = entity.auth?.token ?? '';
  const runtime = new AgentRuntime(provider, createReadToolExecutor(api));
  const res = await scheduler.enqueue('normal', `CA:${entity.profile.handle}`, () =>
    runtime.run({
      systemPrompt: CA_SYSTEM,
      userMessage: `账号 @${entity.profile.handle}（${entity.profile.displayName}）准备：${actionHint}。先用工具了解情况，再把可用素材与当下氛围整理给写手。`,
      toolContext: { token, adminToken, userId: entity.profile.userId, handle: entity.profile.handle },
      model,
      maxSteps,
    }),
  );
  const toolCalls = res.log.filter((e) => e.role === 'tool').length;
  return { material: res.finalText, toolCalls, tokens: res.totalTokens };
}
