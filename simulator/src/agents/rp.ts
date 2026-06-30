import type { ContentBlock, LLMProvider } from '../llm/types.js';
import type { LLMScheduler } from '../llm/scheduler.js';

/**
 * RP 生成 agent（设计 m5-llm-statemachine-bridge §2.2）：拿下行桥拼好的角色提示词 + CA 备的料，生成内容。
 * 本轮只产纯文本（配图等带工具的 RP 属媒体阶段）；生成与发布解耦——RP 只产文字，发布由 commit 负责。
 */

function textOf(content: ContentBlock[]): string {
  return content.filter((b): b is ContentBlock & { type: 'text' } => b.type === 'text').map((b) => b.text).join('\n').trim();
}

/**
 * 生成一段内容。systemPrompt = 下行桥组装的完整角色提示词（基础人设 + 各参数命中档模块 + 例帖 + 任务）。
 * material = CA 备的料（可空）。返回清洗后的文本，失败/空返回 null。
 */
export async function runRpGeneration(
  provider: LLMProvider,
  model: string,
  scheduler: LLMScheduler,
  systemPrompt: string,
  material: string,
  maxTokens = 512,
): Promise<string | null> {
  const userMessage = material.trim()
    ? `【备料】\n${material.trim()}\n\n现在按你的人设与当前状态写出来。只输出内容本身，不要解释、不要引号、不要前后缀。`
    : `现在按你的人设与当前状态写出来。只输出内容本身，不要解释、不要引号、不要前后缀。`;
  const res = await scheduler.enqueue('normal', 'RP', () =>
    provider.chat({ system: systemPrompt, messages: [{ role: 'user', content: userMessage }], model, maxTokens }),
  );
  const text = textOf(res.content);
  return text || null;
}
