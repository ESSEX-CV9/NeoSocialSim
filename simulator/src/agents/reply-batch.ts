import type { AgentPromptOverride, InventoryStance } from '@socialsim/shared';
import type { ContentBlock, LLMProvider, ToolDefinition } from '../llm/types.js';
import type { LLMScheduler } from '../llm/scheduler.js';
import type { TuningService } from '../tuning/tuning-service.js';
import { blk, renderXml, applyPromptOverrides, applyToolOverrides, type PromptBlock } from '../prompt/blocks.js';
import { resolveAgentOverride } from '../prompt/agent-prompt-config.js';
import { req } from '../systems/sm/util.js';

/**
 * 回复现写批 agent（v2 点火现写，设计 m5-content-production.md §5.4）：级联反应到点后不再领罐头，
 * 而是攒进当 tick 的现写批——一次便宜调用集体写出一组回复，每条的输入 = 说话人一句话素描 +
 * 父帖原文（及少量串上文）+ 立场 + 话题。写的时候看得到父帖，罐头式失配（撕逼帖下挂"肤色好通透"）
 * 从机制上消失。谁不好写就跳过谁（宁缺毋滥，跳过的反应作废）。
 *
 * 走 'batch' 环节模型 + LLMScheduler low 档；每 tick 至多一次调用（§4.1 调用纪律，由 runner 保证）。
 */

/** 一条现写任务（引擎已配好说话人与立场；speakerLine/parentText 是渲染好的内容行）。 */
export interface ReplyJob {
  /** 说话人行：昵称 (@handle) — 一句话素描 — 近期发言摘录。 */
  speakerLine: string;
  /** 父帖：作者昵称 + 原文。 */
  parentText: string;
  /** 串根原文（父帖非根时给，让写手知道这串在吵什么）。 */
  rootText?: string;
  stance: InventoryStance;
  topic: string;
  /** 输出语言（英文名，如 Chinese）。 */
  language: string;
}

/** reply_batch 系统提示词块（英文脚手架，规范 m5-agent-prompt-defaults；导出供覆盖面板）。 */
export function replyBatchSystemBlocks(): PromptBlock[] {
  return [
    blk('role', '角色', 'static',
      `You are a reply-writing agent for a social-network simulation. A batch
of reply jobs is due: each job is one person, the post they are replying
to, and their stance. Your goal: write each reply as that person would,
reacting to what the post actually says.`, 'role'),
    blk('rules', '规则', 'static',
      `- React to the post's actual content — pick up its words, its mood,
  its claims. A reply that could sit under any post is a failed reply.
- Stay in each speaker's voice and stance range. If a job's stance won't
  come out credible for that speaker under that post, skip the job
  rather than forcing it.
- Keep replies short and offhand — one or two casual lines, the way
  people type on their phones; no numbering, no commentary around the
  text.
- Use the concrete names the post and its topic material use — blurring
  them into "那个厂" / vague references reads fake.
- Write each reply in the language noted on its job.`, 'rules'),
  ];
}

/** 拼系统提示词（XML 分区 + 覆盖）。 */
export function buildReplyBatchSystem(ov?: AgentPromptOverride): string {
  return renderXml(applyPromptOverrides('system', replyBatchSystemBlocks(), ov));
}

const SUBMIT_REPLIES: ToolDefinition = {
  name: 'submit_replies',
  description:
    'Submit the written replies in one call. job = the [n] number of the job a reply answers; skip a job by omitting it.',
  input_schema: {
    type: 'object',
    properties: {
      replies: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            job: { type: 'number', description: 'the [n] number of the job this reply is for (1-based)' },
            text: { type: 'string', description: 'the reply text, as that person would type it' },
          },
          required: ['job', 'text'],
        },
      },
    },
    required: ['replies'],
  },
};

/** reply_batch 工具集（导出供覆盖面板列默认说明）。 */
export function replyBatchToolDefs(): ToolDefinition[] {
  return [SUBMIT_REPLIES];
}

/** 某话题的背景资料（有话题档案时给：回帖的人跟发帖的人是同一个圈子，写手也该知道这圈子的事）。 */
export interface ReplyTopicNote {
  topic: string;
  /** 背景介绍 + 圈子说话习惯（作者语言，渲染好的正文）。 */
  notes: string;
}

/** 组装用户消息（导出供冒烟断言与审计）。 */
export function buildReplyBatchUserMessage(jobs: ReplyJob[], topicNotes?: ReplyTopicNote[], ov?: AgentPromptOverride): string {
  const lines = jobs.map((j, i) => {
    const parts = [
      `[${i + 1}] speaker: ${j.speakerLine}`,
      `    stance: ${j.stance} | topic: ${j.topic} | language: ${j.language}`,
      `    post: ${j.parentText}`,
      ...(j.rootText ? [`    thread root: ${j.rootText}`] : []),
    ];
    return parts.join('\n');
  });
  const blocks: PromptBlock[] = [];
  if (topicNotes?.length) {
    blocks.push(blk('topics', '话题资料', 'dynamic',
      topicNotes.map((t) => `## ${t.topic}\n${t.notes}`).join('\n\n'), 'topics'));
  }
  blocks.push(blk('jobs', '任务清单', 'dynamic', lines.join('\n'), 'jobs'));
  blocks.push(blk('task', '任务', 'static', 'Write the replies now. Submit them in one submit_replies call; skip any job that does not work.', 'task'));
  return renderXml(applyPromptOverrides('user', blocks, ov));
}

/** 从响应抽产出（按任务序号对位；越界/空文丢弃；同号取首见）。返回与 jobs 等长的数组（null=跳过/未产出）。 */
export function parseReplyBatch(content: ContentBlock[], jobCount: number): (string | null)[] {
  const out: (string | null)[] = new Array(jobCount).fill(null);
  for (const b of content) {
    if (b.type !== 'tool_use' || b.name !== 'submit_replies') continue;
    const raw = (b.input as { replies?: unknown }).replies;
    if (!Array.isArray(raw)) continue;
    for (const r of raw as Array<Record<string, unknown>>) {
      if (typeof r?.job !== 'number' || !Number.isInteger(r.job)) continue;
      const idx = r.job - 1;
      if (idx < 0 || idx >= jobCount || out[idx] !== null) continue;
      if (typeof r.text !== 'string' || !r.text.trim()) continue;
      out[idx] = r.text.trim();
    }
  }
  return out;
}

/** 跑一批现写（low 档排队；一次调用集体产出）。 */
export async function runReplyBatch(
  provider: LLMProvider,
  model: string,
  scheduler: LLMScheduler,
  tuning: TuningService,
  jobs: ReplyJob[],
  topicNotes?: ReplyTopicNote[],
  ov?: AgentPromptOverride,
): Promise<(string | null)[]> {
  const eff = ov ?? (tuning.worldId ? resolveAgentOverride(tuning.root, tuning.worldId, 'reply_batch') : undefined);
  const maxTokens = req<number>(tuning, 'context.replyBatch.maxOutputTokens');
  const res = await scheduler.enqueue('low', `ReplyBatch:${jobs.length}`, () =>
    provider.chat({
      system: buildReplyBatchSystem(eff),
      messages: [{ role: 'user', content: buildReplyBatchUserMessage(jobs, topicNotes, eff) }],
      tools: applyToolOverrides([SUBMIT_REPLIES], eff),
      model,
      maxTokens,
    }),
  );
  return parseReplyBatch(res.content, jobs.length);
}
