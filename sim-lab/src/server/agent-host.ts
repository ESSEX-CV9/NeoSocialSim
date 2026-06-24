/**
 * 【node-only】一次 agent 运行的入口：拿浏览器发来的世界快照 → 组系统提示词（按行动者人设填充）→
 * 跑 agentic 循环（LLM 在 node）→ 返回步骤日志 + 写动作。无可用 LLM 时返回带 error 的结果（优雅失败）。
 */
import { getLlm } from '../engine/llm';
import { createLabToolExecutor } from './agent-tools';
import { runLoop } from './agent-loop';
import { loadAgentConfig } from './agent-config';
import { describeMood, describePersona } from './persona-prompt';
import type { AgentSnapshot, AgentRunResult } from '../agent-protocol';

function fillTemplate(tpl: string, vars: Record<string, string>): string {
  return Object.entries(vars).reduce((s, [k, v]) => s.split(`{${k}}`).join(v), tpl);
}

export async function runAgent(snap: AgentSnapshot): Promise<AgentRunResult> {
  const llm = await getLlm();
  if (!llm) {
    return { ok: false, finalText: '', steps: [], actions: [], error: '未配置可用的 LLM（检查 data/llm-config.json）' };
  }
  const cfg = loadAgentConfig();
  const tools = createLabToolExecutor(snap);
  const a = snap.acting;
  const system = fillTemplate(cfg.systemPrompt, {
    name: a.displayName,
    persona: describePersona(a.handle, a.alignment, a.traits) || '（普通路人）',
    mood: describeMood(a.handle, a.mood) || '（状态平平）',
    factions: a.factions.join('、') || '（无）',
  });
  const userMessage = '现在轮到你刷社交平台了。先用工具了解情况，再决定以你的身份发帖、回复或点赞。';
  try {
    const { finalText, steps, tokens } = await runLoop(
      llm.provider,
      cfg.model || llm.model,
      tools,
      system,
      userMessage,
      cfg.maxSteps,
    );
    return { ok: true, finalText, steps, actions: tools.actions, tokens };
  } catch (err) {
    return { ok: false, finalText: '', steps: [], actions: [], error: (err as Error).message };
  }
}
