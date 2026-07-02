import type { LLMProvider } from '../llm/types.js';
import type { ApiClient } from '../api-client.js';
import type { Entity } from '../ecs/types.js';
import type { TuningService } from '../tuning/tuning-service.js';
import { AgentRuntime } from '../llm/agent-runtime.js';
import { createReadToolExecutor } from '../llm/tools.js';
import type { LLMScheduler } from '../llm/scheduler.js';
import { renderLifeLines, renderRecentEvents, renderSelfTimeline, type PromptLiveContext } from '../prompt/live-context.js';
import { req } from '../systems/sm/util.js';
import { logger } from '../logger.js';

/**
 * CA 备料 agent（设计 m5-llm-statemachine-bridge §2.1；上下文按 docs/llm-layer/m5-context-assembly.md §3.2）：
 * 长尾检索员——跳出写手的第一人称任务视角，检索**近期窗口之外**的深历史与世界资料，整理成增量材料交给写手。
 *
 * 必给全量（CA 了解得越全，检索方向越准）：角色人设全文 + 与写手相同的近期窗口内容（自我时间线/近身事件）
 * + 本次任务全貌（回复时含对方与原帖）+ 窗口边界的明示（"写手已知最近 X 小时内的事，你去翻更早更远的"）。
 * 用只读工具（浏览时间线 / 读设定 / 搜帖 / 看人）取材；定向检索工具（按人+时间搜旧帖、索引卡）属 L3。
 */

const CA_SYSTEM = `你是内容生产前的"档案员"。写手马上要以某个角色的身份发内容，ta 的人设、近况、本次任务都会给你。
写手已经知道近期窗口内的一切——你的职责是翻**窗口之外**的东西：更早的旧帖、跟相关人的旧往来、世界设定里与本次相关的背景。
用工具按需查：browse_timeline 看大家最近在聊什么、search_posts 按关键词搜旧帖、get_user_posts 看某人的帖、
read_lore/list_lore 查世界设定、read_npc_profile 看某人是谁。
不要自己写帖子、不要做任何发帖/点赞动作。最后把找到的**增量信息**整理成一份材料交给写手；
写手已有的信息不要复述；确实没有值得补的就明说"没有需要补充的"。
ta 标注"未公开"的私事只供你判断检索方向，**不得**写进给写手的材料。`;

export interface CaResult {
  material: string;
  toolCalls: number;
  tokens: { input: number; output: number };
}

/** CA 的必给简报（写手已知的全量信息 + 本次任务全貌）。 */
export interface CaBriefing {
  entity: Entity;
  /** 角色人设全文（character.yaml 宏展开；无文件为 null）。 */
  personaText: string | null;
  /** 近期窗口（自我时间线等，与写手同一份）。 */
  live: PromptLiveContext;
  /** 本次任务全貌（回复时含对方与原帖全文）。 */
  taskDetail: string;
}

/** 组装 CA 的用户消息（导出供冒烟断言）。超出 context.ca.contextCharCap 截尾并告警。 */
export function buildCaUserMessage(tuning: TuningService, briefing: CaBriefing): string {
  const { entity, personaText, live, taskDetail } = briefing;
  const windowHours = req<number>(tuning, 'context.recentWindow.simHours');
  const windowMs = windowHours * 3_600_000;
  const parts: string[] = [];
  parts.push(`【你在为谁备料】@${entity.profile.handle}(${entity.profile.displayName})`);
  parts.push(`【ta 是谁】\n${personaText ?? '（无人设文件）'}`);
  const activeLines = (live.lifeLines ?? []).filter((l) => !l.archived);
  if (activeLines.length) {
    const rendered = activeLines
      .map((l) => `${l.visibility === 'private' ? '（未公开）' : ''}${renderLifeLines([l])}`)
      .join('\n');
    parts.push(`【ta 最近的日子（进行中）】\n${rendered}`);
  }
  const selfText = renderSelfTimeline(live.selfPosts);
  if (selfText) parts.push(`【ta 最近发过的】\n${selfText}`);
  const eventsText = renderRecentEvents(entity.recentEvents, live.nowSim, windowMs);
  if (eventsText) parts.push(`【最近发生在 ta 身上的】\n${eventsText}`);
  parts.push(`【本次任务】${taskDetail}`);
  parts.push(
    `【分工】以上就是写手已经知道的全部（近期窗口=最近 ${windowHours} 模拟小时）。` +
      `你去翻窗口之外的：更早的旧帖、旧往来、世界设定里与本次相关的背景。整理成增量材料，已在上面的不要重复。`,
  );
  let msg = parts.join('\n\n');
  const cap = req<number>(tuning, 'context.ca.contextCharCap');
  if (msg.length > cap) {
    logger.warn(`CA 简报超上下文总闸（${msg.length} > ${cap} 字符），已截尾 @${entity.profile.handle}`);
    msg = msg.slice(0, cap);
  }
  return msg;
}

/** 为一次发帖/回复备料：全量简报 + 只读工具 agentic 循环。上限（步数/产出）取自 tuning context.ca。 */
export async function runContextAssembly(
  provider: LLMProvider,
  model: string,
  scheduler: LLMScheduler,
  api: ApiClient,
  adminToken: string,
  tuning: TuningService,
  briefing: CaBriefing,
): Promise<CaResult> {
  const entity = briefing.entity;
  const token = entity.auth?.token ?? '';
  const timelineLimit = req<number>(tuning, 'context.ca.timelineLimit');
  const runtime = new AgentRuntime(provider, createReadToolExecutor(api, { timelineLimit }));
  const res = await scheduler.enqueue('normal', `CA:${entity.profile.handle}`, () =>
    runtime.run({
      systemPrompt: CA_SYSTEM,
      userMessage: buildCaUserMessage(tuning, briefing),
      toolContext: { token, adminToken, userId: entity.profile.userId, handle: entity.profile.handle },
      model,
      maxSteps: req<number>(tuning, 'context.ca.maxSteps'),
      maxTokens: req<number>(tuning, 'context.ca.maxOutputTokens'),
    }),
  );
  const toolCalls = res.log.filter((e) => e.role === 'tool').length;
  return { material: res.finalText, toolCalls, tokens: res.totalTokens };
}
