import type { AgentPromptOverride, InventoryPackageNode, InventoryStance } from '@socialsim/shared';
import { INVENTORY_STANCES } from '@socialsim/shared';
import type { ContentBlock, LLMProvider, ToolDefinition } from '../llm/types.js';
import type { LLMScheduler } from '../llm/scheduler.js';
import type { TuningService } from '../tuning/tuning-service.js';
import { blk, renderXml, applyPromptOverrides, applyToolOverrides, fillPlaceholders, type PromptBlock } from '../prompt/blocks.js';
import { resolveAgentOverride } from '../prompt/agent-prompt-config.js';
import { languageEnName } from '../prompt/content-language.js';
import { req } from '../systems/sm/util.js';

/**
 * 批量生成 agent（设计 docs/llm-layer/m5-content-production.md §3：库存按话题组织、生成时打标）。
 * 一次调用按某话题产 N 条彼此不同的松散内容（帖 + 该话题下常见回复），或一个结构化打包
 * （热帖 + 配套回复树）。产出经闭集工具提交——标记词汇与状态机动作请求同一套，
 * 自由文本标记状态机读不懂（与上行桥"闭集工具"同一原则）。
 *
 * 走 'batch' 环节模型 + LLMScheduler low 档（批量任务耐延迟，软过期后作废不补发）。
 * 预写内容不知道未来的具体父帖，只按话题与立场写——服务路人回复，核心 NPC 恒实时生成。
 */

/** batch 系统提示词块（设计 m5-agent-prompt-defaults §8：英文脚手架；{{contentLanguage}} 按话题回填；导出供覆盖面板）。 */
export function batchSystemBlocks(): PromptBlock[] {
  return [
    blk('role', '角色', 'static',
      `You are a bulk content-writing agent for a social-network simulation.
You pre-write "crowd content" — posts and replies that ordinary accounts
will publish later at fitting moments. Your goal: given a topic, produce
a batch that reads like many different real people posting offhand.`, 'role'),
    blk('rules', '规则', 'static',
      `- Make items genuinely different: stance, tone, length, angle. If two
  items could plausibly be by the same person, rewrite one.
- Write like real people post, not like copy — fragments and strong
  opinions are fine; no numbering, no commentary around the text.
- Name no specific people and reference no insider events: who publishes
  each item is decided later.
- Write replies so they could sit under most posts on this topic, not
  under one imagined post.
- Follow the given stance mix roughly and tag every item with its stance
  on submission. If a stance won't come out credible, submit fewer items
  of it rather than forcing filler.
- Write every item in {{contentLanguage}}.`, 'rules'),
  ];
}

/** 拼 batch 系统提示词（XML 分区 + 占位符回填；contentLanguage 来自本次话题的语言码）。 */
export function buildBatchSystem(params: { contentLanguage: string }, ov?: AgentPromptOverride): string {
  return renderXml(fillPlaceholders(applyPromptOverrides('system', batchSystemBlocks(), ov), params));
}

export interface BatchTopicInput {
  /** 话题名（进标记）。 */
  topic: string;
  /** 写给写手的话题说明（大家一般聊什么、什么口吻）。 */
  desc: string;
  keywords?: string[];
  /** 该话题库存的语言码（zh/en/ja/ko…）；写手按此语言书写，入库打此标记。 */
  language: string;
}

export interface BatchLooseRequest extends BatchTopicInput {
  mode: 'loose';
  posts: number;
  replies: number;
}
export interface BatchPackageRequest extends BatchTopicInput {
  mode: 'package';
  /** 配套回复条数区间 [min, max]。 */
  replies: [number, number];
}
export type BatchRequest = BatchLooseRequest | BatchPackageRequest;

export interface BatchLooseItem {
  text: string;
  shape: 'standalone' | 'reply';
  stance: InventoryStance;
  genre?: string;
}
export interface BatchResult {
  loose: BatchLooseItem[];
  pkg: InventoryPackageNode | null;
}

const STANCE_ENUM = [...INVENTORY_STANCES];

const SUBMIT_LOOSE: ToolDefinition = {
  name: 'submit_inventory',
  description:
    'Submit the whole batch of loose items in one call. Each item carries its own shape and stance tag.',
  input_schema: {
    type: 'object',
    properties: {
      items: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            text: { type: 'string', description: 'the post text, as a real person would type it' },
            shape: { type: 'string', enum: ['standalone', 'reply'], description: 'standalone = top-level post / reply = a bystander reply for this topic' },
            stance: { type: 'string', enum: STANCE_ENUM, description: 'stance tag' },
            genre: { type: 'string', description: 'optional one-word genre (吐槽/安利/提问…)' },
          },
          required: ['text', 'shape', 'stance'],
        },
      },
    },
    required: ['items'],
  },
};

const SUBMIT_PACKAGE: ToolDefinition = {
  name: 'submit_package',
  description:
    'Submit one hot post with its attached reply tree — published later as a unit, floor by floor.',
  input_schema: {
    type: 'object',
    properties: {
      post: { type: 'string', description: 'the hot post text' },
      postStance: { type: 'string', enum: STANCE_ENUM, description: 'stance of the hot post' },
      replies: {
        type: 'array',
        description: 'attached replies. Omit parent to reply to the post itself; give a number n to nest under the n-th reply (0-based)',
        items: {
          type: 'object',
          properties: {
            text: { type: 'string' },
            stance: { type: 'string', enum: STANCE_ENUM },
            parent: { type: 'number', description: 'nesting: 0-based index of the earlier reply this answers; omit to reply to the post' },
          },
          required: ['text', 'stance'],
        },
      },
    },
    required: ['post', 'postStance', 'replies'],
  },
};

function isStance(v: unknown): v is InventoryStance {
  return typeof v === 'string' && (INVENTORY_STANCES as readonly string[]).includes(v);
}

/** batch 工具集（导出供覆盖面板列默认说明）。 */
export function batchToolDefs(): ToolDefinition[] {
  return [SUBMIT_LOOSE, SUBMIT_PACKAGE];
}

/** 从响应抽松散条目（容错：标记不合闭集/形态不合法的条目丢弃——没打对标记等于没打）。 */
export function parseLooseItems(content: ContentBlock[]): BatchLooseItem[] {
  const out: BatchLooseItem[] = [];
  for (const b of content) {
    if (b.type !== 'tool_use' || b.name !== 'submit_inventory') continue;
    const raw = (b.input as { items?: unknown }).items;
    if (!Array.isArray(raw)) continue;
    for (const it of raw as Array<Record<string, unknown>>) {
      if (!it || typeof it.text !== 'string' || !it.text.trim()) continue;
      if (it.shape !== 'standalone' && it.shape !== 'reply') continue;
      if (!isStance(it.stance)) continue;
      out.push({
        text: it.text.trim(),
        shape: it.shape,
        stance: it.stance,
        ...(typeof it.genre === 'string' && it.genre.trim() ? { genre: it.genre.trim() } : {}),
      });
    }
  }
  return out;
}

/** 从响应抽打包树（parent 索引 → 楼层结构；非法引用回落到根帖）。无合法产出返回 null。 */
export function parsePackage(content: ContentBlock[]): InventoryPackageNode | null {
  for (const b of content) {
    if (b.type !== 'tool_use' || b.name !== 'submit_package') continue;
    const input = b.input as { post?: unknown; postStance?: unknown; replies?: unknown };
    if (typeof input.post !== 'string' || !input.post.trim() || !isStance(input.postStance)) continue;
    const root: InventoryPackageNode = { text: input.post.trim(), stance: input.postStance, replies: [] };
    const flat: InventoryPackageNode[] = [];
    if (Array.isArray(input.replies)) {
      for (const r of input.replies as Array<Record<string, unknown>>) {
        if (!r || typeof r.text !== 'string' || !r.text.trim() || !isStance(r.stance)) continue;
        const node: InventoryPackageNode = { text: r.text.trim(), stance: r.stance };
        const parent =
          typeof r.parent === 'number' && Number.isInteger(r.parent) && r.parent >= 0 && r.parent < flat.length
            ? flat[r.parent]!
            : root;
        (parent.replies ??= []).push(node);
        flat.push(node);
      }
    }
    return root;
  }
  return null;
}

/** 组装批量任务的用户消息（导出供冒烟断言）。语言指令在系统 rules 的 {{contentLanguage}}，不再单立数据块。 */
export function buildBatchUserMessage(request: BatchRequest, tuning: TuningService, ov?: AgentPromptOverride): string {
  const mix = req<Record<string, number>>(tuning, 'inventory.stanceMix');
  const mixDesc = Object.entries(mix)
    .map(([s, w]) => `${s} ≈ ${(w * 100).toFixed(0)}%`)
    .join(', ');
  const blocks: PromptBlock[] = [];
  blocks.push(blk('topic', '话题', 'dynamic', `${request.topic}\n${request.desc}`, 'topic'));
  if (request.keywords?.length) blocks.push(blk('keywords', '常见说法/关键词', 'dynamic', request.keywords.join('、'), 'keywords'));
  blocks.push(blk('stance_mix', '立场配比', 'dynamic', mixDesc, 'stance_mix'));
  const taskText =
    request.mode === 'loose'
      ? `Around this topic, write {{posts}} top-level posts (shape=standalone) and {{replies}} bystander replies (shape=reply). ` +
        'Mix lengths — mostly short, a few longer. Submit everything in one submit_inventory call.'
      : `Around this topic, write one post likely to draw discussion, plus {{repliesMin}}–{{repliesMax}} replies under it ` +
        '(a few may nest, using parent = the 0-based index of an earlier reply). Spread reply stances per the mix. Submit with submit_package.';
  blocks.push(blk('task', '任务', 'static', taskText, 'task'));
  const params =
    request.mode === 'loose'
      ? { posts: request.posts, replies: request.replies }
      : { repliesMin: request.replies[0], repliesMax: request.replies[1] };
  return renderXml(fillPlaceholders(applyPromptOverrides('user', blocks, ov), params));
}

/** 跑一次批量生成（low 档排队；产出已按闭集过滤）。 */
export async function runBatchGeneration(
  provider: LLMProvider,
  model: string,
  scheduler: LLMScheduler,
  tuning: TuningService,
  request: BatchRequest,
  ov?: AgentPromptOverride,
): Promise<BatchResult> {
  const eff = ov ?? (tuning.worldId ? resolveAgentOverride(tuning.root, tuning.worldId, 'batch') : undefined);
  const userMessage = buildBatchUserMessage(request, tuning, eff);
  const tools = applyToolOverrides([request.mode === 'loose' ? SUBMIT_LOOSE : SUBMIT_PACKAGE], eff);
  const maxTokens = req<number>(tuning, 'context.batch.maxOutputTokens');
  const res = await scheduler.enqueue('low', `Batch:${request.topic}(${request.mode})`, () =>
    provider.chat({
      system: buildBatchSystem({ contentLanguage: languageEnName(request.language) }, eff),
      messages: [{ role: 'user', content: userMessage }],
      tools,
      model,
      maxTokens,
    }),
  );
  return { loose: parseLooseItems(res.content), pkg: parsePackage(res.content) };
}
