import type { AgentPromptOverride, InventoryPackageNode, InventoryStance } from '@socialsim/shared';
import { INVENTORY_STANCES } from '@socialsim/shared';
import type { ContentBlock, LLMProvider, ToolDefinition } from '../llm/types.js';
import type { LLMScheduler } from '../llm/scheduler.js';
import type { TuningService } from '../tuning/tuning-service.js';
import { blk, renderXml, applyPromptOverrides, applyToolOverrides, type PromptBlock } from '../prompt/blocks.js';
import { resolveAgentOverride } from '../prompt/agent-prompt-config.js';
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

/** batch 系统提示词块（设计 §2；功能 agent：身份+目标 / 规则；XML 分区；导出供覆盖面板列默认块）。 */
export function batchSystemBlocks(): PromptBlock[] {
  return [
    blk('role', '角色', 'static',
      `你是一个批量内容预写 agent。你为一个模拟社交平台批量预写"路人内容"，之后会由各种普通账号在合适的时机发出。
你的目标：围绕给定话题，写一批彼此明显不同、像真人随手发的帖子和回复。`, 'role'),
    blk('rules', '规则', 'static',
      `- 彼此之间明显不同：立场、语气、长度、切入点都要岔开。
- 像真人随手发，不是文案；不要编号、不要解释。
- 不要提具体人名或只有某个人才知道的事（发它的人是谁还没定）。
- 回复类写成能挂在多数同话题帖子下都成立的样子。
- 按给定的立场配比大致分布（不必精确），每条用工具提交时带上它的立场标记。`, 'rules'),
  ];
}

/** 拼 batch 系统提示词（XML 分区）。 */
export function buildBatchSystem(ov?: AgentPromptOverride): string {
  return renderXml(applyPromptOverrides('system', batchSystemBlocks(), ov));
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

/** 语言码 → 书写指令用的显示名（缺省回落语言码本身）。 */
const LANGUAGE_NAMES: Record<string, string> = { zh: '中文', en: 'English', ja: '日本語', ko: '한국어' };
function languageName(code: string): string {
  return LANGUAGE_NAMES[code] ?? code;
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
  description: '提交整批松散内容。每条自带形态与立场标记。',
  input_schema: {
    type: 'object',
    properties: {
      items: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            text: { type: 'string', description: '正文（像真人随手发的）' },
            shape: { type: 'string', enum: ['standalone', 'reply'], description: 'standalone=顶层帖 / reply=该话题下的路人回复' },
            stance: { type: 'string', enum: STANCE_ENUM, description: '立场标记' },
            genre: { type: 'string', description: '体裁短词（可选，如 吐槽/安利/提问）' },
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
  description: '提交一个热帖及其配套回复树（整体按楼层关系发布，不拆散）。',
  input_schema: {
    type: 'object',
    properties: {
      post: { type: 'string', description: '热帖正文' },
      postStance: { type: 'string', enum: STANCE_ENUM, description: '热帖立场' },
      replies: {
        type: 'array',
        description: '配套回复。parent 缺省=回热帖本体；给数字 n=楼中楼、回第 n 条回复（0 起）',
        items: {
          type: 'object',
          properties: {
            text: { type: 'string' },
            stance: { type: 'string', enum: STANCE_ENUM },
            parent: { type: 'number', description: '楼中楼：回第几条回复（0 起）；缺省回热帖' },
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

/** 组装批量任务的用户消息（导出供冒烟断言）。 */
export function buildBatchUserMessage(request: BatchRequest, tuning: TuningService, ov?: AgentPromptOverride): string {
  const mix = req<Record<string, number>>(tuning, 'inventory.stanceMix');
  const mixDesc = Object.entries(mix)
    .map(([s, w]) => `${s} 约 ${(w * 100).toFixed(0)}%`)
    .join('、');
  const blocks: PromptBlock[] = [];
  blocks.push(blk('topic', '话题', 'dynamic', `${request.topic}\n${request.desc}`, 'topic'));
  if (request.keywords?.length) blocks.push(blk('keywords', '常见说法/关键词', 'dynamic', request.keywords.join('、'), 'keywords'));
  blocks.push(blk('language', '语言', 'dynamic', `全部用${languageName(request.language)}书写。`, 'language'));
  blocks.push(blk('stance_mix', '立场配比', 'dynamic', mixDesc, 'stance_mix'));
  const taskText =
    request.mode === 'loose'
      ? `围绕这个话题写 ${request.posts} 条顶层帖（shape=standalone）和 ${request.replies} 条路人回复（shape=reply），` +
        '长短混着来（多数短、少数长），用 submit_inventory 一次提交。'
      : `围绕这个话题写一条会引起讨论的热帖，和它下面的 ${request.replies[0]}–${request.replies[1]} 条回复（可含少量楼中楼，用 parent 指回第几条回复），` +
        '回复的立场按配比岔开，用 submit_package 提交。';
  blocks.push(blk('task', '任务', 'static', taskText, 'task'));
  return renderXml(applyPromptOverrides('user', blocks, ov));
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
      system: buildBatchSystem(eff),
      messages: [{ role: 'user', content: userMessage }],
      tools,
      model,
      maxTokens,
    }),
  );
  return { loose: parseLooseItems(res.content), pkg: parsePackage(res.content) };
}
