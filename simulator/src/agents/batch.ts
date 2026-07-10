import type { AgentPromptOverride, InventoryPackageNode, InventoryStance, TopicDossier, TopicFewshotRow } from '@socialsim/shared';
import { INVENTORY_STANCES } from '@socialsim/shared';
import type { ContentBlock, LLMProvider, ToolDefinition } from '../llm/types.js';
import type { LLMScheduler } from '../llm/scheduler.js';
import type { TuningService } from '../tuning/tuning-service.js';
import { blk, renderXml, applyPromptOverrides, applyToolOverrides, fillPlaceholders, type PromptBlock } from '../prompt/blocks.js';
import { resolveAgentOverride } from '../prompt/agent-prompt-config.js';
import { languageEnName } from '../prompt/content-language.js';
import type { CastMember } from '../systems/sm/cast.js';
import { req } from '../systems/sm/util.js';

/**
 * 批量生成 agent（v2 有主生成，设计 docs/llm-layer/m5-content-production.md §3：批次按话题组织、
 * 条目按说话人绑定）。一次调用按某话题替说话人名单（cast）各写各的：松散顶层帖（每条 speaker=名单成员），
 * 或一个结构化打包（热帖 + 配套回复树，各楼生成时排定角色；当事人可现造素描）。
 * 名单谁不合适就跳过、没人合适宁造新人（speaker="new"+一句话素描）——不硬塞旧嘴。
 * 产出经闭集工具提交——标记词汇与状态机动作请求同一套；立场越出该成员立场门的条目引擎侧丢弃。
 *
 * 走 'batch' 环节模型 + LLMScheduler low 档（批量任务耐延迟，软过期后作废不补发）。
 * 回复不预生成（点火现写，§5.4）——松散批只产顶层帖。
 */

/** batch 系统提示词块（设计 m5-agent-prompt-defaults §8 写作规范；{{contentLanguage}} 按话题回填；导出供覆盖面板）。 */
export function batchSystemBlocks(): PromptBlock[] {
  return [
    blk('role', '角色', 'static',
      `You are a bulk content-writing agent for a social-network simulation.
You ghost-write posts for a cast of ordinary accounts — each item in the
voice of one specific cast member. Your goal: given a topic and the cast
list, produce a batch that reads like those different real people posting
offhand.`, 'role'),
    blk('rules', '规则', 'static',
      `- Every item speaks as exactly one cast member: set speaker to their
  @handle. Who is talking shapes what gets said — a broke student
  complains about prices, a shop account announces arrivals.
- Stay inside each member's stance range (listed per member). If nobody
  on the list fits a stance you want to write, invent a new persona
  instead: speaker "new" plus a one-line newSketch — a mismatched mouth
  reads fake immediately.
- Not everyone must speak: skip members the topic wouldn't move, and
  submit fewer items rather than forcing filler.
- Make items genuinely different: tone, length, angle. If two items
  could plausibly be by the same person, rewrite one.
- Write like real people post, not like copy — fragments and strong
  opinions are fine; no numbering, no commentary around the text.
- Talk about the topic's subjects by their concrete names — the material
  names brands, products and people; blurring them into "那个厂" /
  "some brand" reads fake. Do not invent new insider facts the material
  does not give: many mouths inventing details contradict each other.
- A member listed without a sketch: invent a fitting one-line persona
  from their name, write them in that voice, and report it in sketches
  so it sticks for next time.
- Follow the given stance mix roughly and tag every item with its
  stance on submission.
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
  /** 写给写手的话题说明（有档案时 = 背景介绍全文；没有档案的话题只有这一段）。 */
  desc: string;
  keywords?: string[];
  /** 该话题库存的语言码（zh/en/ja/ko…）；写手按此语言书写，入库打此标记。 */
  language: string;
  /** 说话人名单（引擎硬约束已筛，见 systems/sm/cast.ts；被指定看法的成员带 viewpoint）。 */
  cast: CastMember[];
  /** 话题档案（docs/m5-topic-dossier.md；常聊角度/典型看法/说话习惯进资料块，看法占比取代全局态度比例）。 */
  dossier?: TopicDossier;
  /** 话题例帖库行（这个圈子聊这事的语言样板）。 */
  topicFewshot?: TopicFewshotRow[];
}

export interface BatchLooseRequest extends BatchTopicInput {
  mode: 'loose';
  /** 顶层帖条数（回复不预生成——点火现写）。 */
  posts: number;
}
export interface BatchPackageRequest extends BatchTopicInput {
  mode: 'package';
  /** 配套回复条数区间 [min, max]。 */
  replies: [number, number];
}
export type BatchRequest = BatchLooseRequest | BatchPackageRequest;

/** 松散产出条目（已过闭集与立场门校验；speaker 与 newSketch 二选一）。 */
export interface BatchLooseItem {
  text: string;
  stance: InventoryStance;
  genre?: string;
  /** 名单成员 handle（已归一化为名单原样写法）。 */
  speaker?: string;
  /** speaker="new" 时的现造素描。 */
  newSketch?: string;
}
export interface BatchResult {
  loose: BatchLooseItem[];
  pkg: InventoryPackageNode | null;
  /** 无素描成员的懒补素描（回灌人口册）。 */
  sketches: Array<{ speaker: string; sketch: string }>;
}

const STANCE_ENUM = [...INVENTORY_STANCES];

const SKETCHES_PROP = {
  sketches: {
    type: 'array',
    description: 'for cast members listed without a sketch: the one-line persona you wrote them with, so it sticks for next time',
    items: {
      type: 'object',
      properties: {
        speaker: { type: 'string', description: 'the @handle from the cast list' },
        sketch: { type: 'string', description: 'one-line persona' },
      },
      required: ['speaker', 'sketch'],
    },
  },
} as const;

const SUBMIT_LOOSE: ToolDefinition = {
  name: 'submit_inventory',
  description:
    'Submit the whole batch of top-level posts in one call. Each item is written as one cast member (speaker = their @handle) or as a newly invented persona (speaker = "new" + newSketch).',
  input_schema: {
    type: 'object',
    properties: {
      items: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            text: { type: 'string', description: 'the post text, as that person would type it' },
            stance: { type: 'string', enum: STANCE_ENUM, description: 'stance tag' },
            genre: { type: 'string', description: 'optional one-word genre (吐槽/安利/提问…)' },
            speaker: { type: 'string', description: 'the @handle of the cast member speaking, or "new" to invent a persona' },
            newSketch: { type: 'string', description: 'required when speaker="new": one-line persona of the invented speaker' },
          },
          required: ['text', 'stance', 'speaker'],
        },
      },
      ...SKETCHES_PROP,
    },
    required: ['items'],
  },
};

const SUBMIT_PACKAGE: ToolDefinition = {
  name: 'submit_package',
  description:
    'Submit one hot post with its attached reply tree — published later as a unit, floor by floor. Every floor names its speaker at submission; the same person may appear on several floors when the drama pulls them back.',
  input_schema: {
    type: 'object',
    properties: {
      post: { type: 'string', description: 'the hot post text' },
      postStance: { type: 'string', enum: STANCE_ENUM, description: 'stance of the hot post' },
      postSpeaker: { type: 'string', description: 'who posts it: a cast @handle, or "new" for the person at the center of the affair' },
      postNewSketch: { type: 'string', description: 'required when postSpeaker="new": one-line persona of the poster' },
      replies: {
        type: 'array',
        description: 'attached replies. Omit parent to reply to the post itself; give a number n to nest under the n-th reply (0-based)',
        items: {
          type: 'object',
          properties: {
            text: { type: 'string' },
            stance: { type: 'string', enum: STANCE_ENUM },
            parent: { type: 'number', description: 'nesting: 0-based index of the earlier reply this answers; omit to reply to the post' },
            speaker: { type: 'string', description: 'the @handle of the cast member speaking, "op" for the hot post author replying again (responding to doubts, adding evidence), or "new" to invent a persona' },
            newSketch: { type: 'string', description: 'required when speaker="new"' },
          },
          required: ['text', 'stance', 'speaker'],
        },
      },
      ...SKETCHES_PROP,
    },
    required: ['post', 'postStance', 'postSpeaker', 'replies'],
  },
};

function isStance(v: unknown): v is InventoryStance {
  return typeof v === 'string' && (INVENTORY_STANCES as readonly string[]).includes(v);
}

/** batch 工具集（导出供覆盖面板列默认说明）。 */
export function batchToolDefs(): ToolDefinition[] {
  return [SUBMIT_LOOSE, SUBMIT_PACKAGE];
}

/** 解析说话人字段：名单成员（归一化 handle + 立场门校验）或现造（"new"+素描）。不合法返回 null（该条丢弃）。 */
function resolveSpeaker(
  cast: CastMember[],
  speaker: unknown,
  newSketch: unknown,
  stance: InventoryStance,
): { speaker?: string; newSketch?: string } | null {
  if (typeof speaker !== 'string' || !speaker.trim()) return null;
  const raw = speaker.trim().replace(/^@/, '');
  if (raw.toLowerCase() === 'new') {
    if (typeof newSketch !== 'string' || !newSketch.trim()) return null; // 造新人必须带素描
    return { newSketch: newSketch.trim() };
  }
  const member = cast.find((m) => m.handle.toLowerCase() === raw.toLowerCase());
  if (!member) return null; // 名单外的嘴（没打对说话人等于没打）
  if (!member.stances.includes(stance)) return null; // 立场门：越界丢弃（fan 号不发对家踩帖）
  return { speaker: member.handle };
}

/** 从响应抽松散条目（容错：标记不合闭集/说话人不合法/立场越门的条目丢弃）。 */
export function parseLooseItems(content: ContentBlock[], cast: CastMember[]): BatchLooseItem[] {
  const out: BatchLooseItem[] = [];
  for (const b of content) {
    if (b.type !== 'tool_use' || b.name !== 'submit_inventory') continue;
    const raw = (b.input as { items?: unknown }).items;
    if (!Array.isArray(raw)) continue;
    for (const it of raw as Array<Record<string, unknown>>) {
      if (!it || typeof it.text !== 'string' || !it.text.trim()) continue;
      if (!isStance(it.stance)) continue;
      const who = resolveSpeaker(cast, it.speaker, it.newSketch, it.stance);
      if (!who) continue;
      out.push({
        text: it.text.trim(),
        stance: it.stance,
        ...(typeof it.genre === 'string' && it.genre.trim() ? { genre: it.genre.trim() } : {}),
        ...who,
      });
    }
  }
  return out;
}

/** 从响应抽打包树（parent 索引 → 楼层结构；非法引用回落到根帖；各楼绑说话人）。无合法产出返回 null。 */
export function parsePackage(content: ContentBlock[], cast: CastMember[]): InventoryPackageNode | null {
  for (const b of content) {
    if (b.type !== 'tool_use' || b.name !== 'submit_package') continue;
    const input = b.input as { post?: unknown; postStance?: unknown; postSpeaker?: unknown; postNewSketch?: unknown; replies?: unknown };
    if (typeof input.post !== 'string' || !input.post.trim() || !isStance(input.postStance)) continue;
    const rootWho = resolveSpeaker(cast, input.postSpeaker, input.postNewSketch, input.postStance);
    if (!rootWho) continue; // 根帖无合法说话人 = 整包无效（热帖必须有主）
    const root: InventoryPackageNode = {
      text: input.post.trim(),
      stance: input.postStance,
      ...(rootWho.speaker ? { speaker: rootWho.speaker } : {}),
      ...(rootWho.newSketch ? { newPersona: { sketch: rootWho.newSketch } } : {}),
      replies: [],
    };
    const flat: InventoryPackageNode[] = [];
    if (Array.isArray(input.replies)) {
      for (const r of input.replies as Array<Record<string, unknown>>) {
        if (!r || typeof r.text !== 'string' || !r.text.trim() || !isStance(r.stance)) continue;
        // "op" = 楼主再发言（戏把楼主拉回来是常态）；不过立场门（楼主立场随其人设走）。
        const isOp = typeof r.speaker === 'string' && r.speaker.trim().toLowerCase() === 'op';
        const who = isOp ? null : resolveSpeaker(cast, r.speaker, r.newSketch, r.stance);
        if (!isOp && !who) continue;
        const node: InventoryPackageNode = {
          text: r.text.trim(),
          stance: r.stance,
          ...(isOp ? { op: true } : {}),
          ...(who?.speaker ? { speaker: who.speaker } : {}),
          ...(who?.newSketch ? { newPersona: { sketch: who.newSketch } } : {}),
        };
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

/** 从响应抽懒补素描（sketches 字段，两工具通用；只认名单里确实没素描的成员）。 */
export function parseSketches(content: ContentBlock[], cast: CastMember[]): Array<{ speaker: string; sketch: string }> {
  const out: Array<{ speaker: string; sketch: string }> = [];
  for (const b of content) {
    if (b.type !== 'tool_use' || (b.name !== 'submit_inventory' && b.name !== 'submit_package')) continue;
    const raw = (b.input as { sketches?: unknown }).sketches;
    if (!Array.isArray(raw)) continue;
    for (const s of raw as Array<Record<string, unknown>>) {
      if (typeof s?.speaker !== 'string' || typeof s.sketch !== 'string' || !s.sketch.trim()) continue;
      const handle = s.speaker.trim().replace(/^@/, '');
      const member = cast.find((m) => m.handle.toLowerCase() === handle.toLowerCase());
      if (!member || !member.needsSketch) continue;
      out.push({ speaker: member.handle, sketch: s.sketch.trim() });
    }
  }
  return out;
}

/** 名单渲染成 cast 数据块：一行一人——昵称 (@handle) + 立场范围/指定看法（英文脚手架）+ 素描与近期发言（内容语言）。 */
function renderCastLines(cast: CastMember[]): string {
  return cast
    .map((m) => {
      const stanceLabel =
        m.stances.length >= INVENTORY_STANCES.length ? 'any stance' : `${m.stances.join('/')} only`;
      const vpPart = m.viewpoint ? `; viewpoint: ${m.viewpoint}` : '';
      const sketchPart = m.sketch ? ` — ${m.sketch}` : ' — (no sketch yet: invent one and report it in sketches)';
      const historyPart = m.history.length ? ` — recent: ${m.history.map((h) => `"${h}"`).join(' / ')}` : '';
      return `- ${m.displayName} (@${m.handle}) [${stanceLabel}${vpPart}]${sketchPart}${historyPart}`;
    })
    .join('\n');
}

/** 档案资料渲染（内容数据保持作者语言；比重换算成大致百分比）。 */
function pct(items: Array<{ weight?: number }>, i: number): number {
  const total = items.reduce((s, x) => s + (x.weight ?? 1), 0);
  return Math.round(((items[i]?.weight ?? 1) / (total || 1)) * 100);
}

/** 组装批量任务的用户消息（导出供冒烟断言与审计）。语言指令在系统 rules 的 {{contentLanguage}}。 */
export function buildBatchUserMessage(request: BatchRequest, tuning: TuningService, ov?: AgentPromptOverride): string {
  const dz = request.dossier;
  // 态度比例：有典型看法的话题按各看法占比出（写手从看法出发写、打该看法允许的态度）；没档案回落全局配比。
  const mixDesc = dz?.viewpoints?.length
    ? dz.viewpoints
        .map((v, i) => `${v.name} ≈ ${pct(dz.viewpoints!, i)}% (stances: ${v.stances.join('/')})`)
        .join(', ')
    : Object.entries(req<Record<string, number>>(tuning, 'inventory.stanceMix'))
        .map(([s, w]) => `${s} ≈ ${(w * 100).toFixed(0)}%`)
        .join(', ');
  const blocks: PromptBlock[] = [];
  blocks.push(blk('topic', '话题', 'dynamic', `${request.topic}\n${request.desc}`, 'topic'));
  if (request.keywords?.length) blocks.push(blk('keywords', '常见说法/关键词', 'dynamic', request.keywords.join('、'), 'keywords'));
  if (dz?.angles?.length) {
    blocks.push(blk('angles', '常聊的角度', 'dynamic',
      dz.angles.map((a, i) => `- ${a.name} (≈${pct(dz.angles!, i)}%): ${a.desc}`).join('\n'), 'angles'));
  }
  if (dz?.viewpoints?.length) {
    blocks.push(blk('viewpoints', '典型看法', 'dynamic',
      dz.viewpoints.map((v) => `- ${v.name} (stances: ${v.stances.join('/')}): ${v.desc}`).join('\n'), 'viewpoints'));
  }
  if (dz?.voice?.trim()) blocks.push(blk('voice', '圈子说话习惯', 'dynamic', dz.voice.trim(), 'voice'));
  if (request.topicFewshot?.length) {
    blocks.push(blk('topic_examples', '话题例帖', 'dynamic',
      request.topicFewshot.map((r) => `【${r.group}】\n${r.examples.map((e) => `- ${e}`).join('\n')}`).join('\n'), 'topic_examples'));
  }
  blocks.push(blk('cast', '说话人名单', 'dynamic', renderCastLines(request.cast), 'cast'));
  blocks.push(blk('stance_mix', '立场配比', 'dynamic', mixDesc, 'stance_mix'));
  const taskText =
    request.mode === 'loose'
      ? `Around this topic, write up to {{posts}} top-level posts, each as one cast member (speaker = their @handle). ` +
        'Mix lengths — mostly short, a few longer. Submit everything in one submit_inventory call.'
      : `Around this topic, write one post likely to draw discussion, plus {{repliesMin}}–{{repliesMax}} replies under it ` +
        '(a few may nest, using parent = the 0-based index of an earlier reply). The hot post is usually by the person at ' +
        'the center of the affair — invent them (postSpeaker "new" + postNewSketch) unless a cast member genuinely is that ' +
        'person. Each reply names its speaker; the hot post author coming back to respond is speaker "op", and the same ' +
        'cast member may reply again when the thread pulls them back in. Spread reply stances per the mix. Submit with submit_package.';
  blocks.push(blk('task', '任务', 'static', taskText, 'task'));
  const params =
    request.mode === 'loose'
      ? { posts: request.posts }
      : { repliesMin: request.replies[0], repliesMax: request.replies[1] };
  return renderXml(fillPlaceholders(applyPromptOverrides('user', blocks, ov), params));
}

/** 跑一次批量生成（low 档排队；产出已按闭集 + 说话人 + 立场门过滤）。 */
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
  return {
    loose: parseLooseItems(res.content, request.cast),
    pkg: parsePackage(res.content, request.cast),
    sketches: parseSketches(res.content, request.cast),
  };
}
