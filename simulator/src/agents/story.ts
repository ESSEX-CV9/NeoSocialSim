import type { AgentPromptOverride, ConcernEntry, NarrativeEvent, PlayerProfile, TopicDossier, TopicViewpoint, TopicAngle, InventoryStance } from '@socialsim/shared';
import { INVENTORY_STANCES } from '@socialsim/shared';
import type { LLMProvider, ToolDefinition } from '../llm/types.js';
import type { ApiClient } from '../api-client.js';
import type { TuningService } from '../tuning/tuning-service.js';
import type { NpcStateStore } from '../state/npc-state-store.js';
import { blk, renderXml, applyPromptOverrides, applyToolOverrides, fillPlaceholders, type PromptBlock } from '../prompt/blocks.js';
import { AgentRuntime, type AgentLogEntry } from '../llm/agent-runtime.js';
import { createReadToolExecutor, fmtSimDateTime, parseSimDate, type ToolExecutor } from '../llm/tools.js';
import { browseTimeline, getTrendingTopics, readLore, listLore } from '../llm/tool-defs.js';
import { appendNarrativeEvents, readConcerns, writeConcerns } from '../state/lifeline-baseline.js';
import { writeTopicDossierFile } from '../systems/sm/topic-dossier-files.js';
import { req } from '../systems/sm/util.js';
import { logger } from '../logger.js';

/**
 * 剧情 agent（第六类，设计 docs/llm-layer/m5-story-agent.md）：导演的助理，负责"这个世界正在发生什么"——
 * 写旁白事件、建与调度一时话题。导演侧全知（输入含各角色生活线摘要与预埋节拍），产出只落导演侧材料
 * （narrative.yaml / topics 表 + 话题档案），不直接进 CA / RP / Status 的上下文（隔离与旁白一致）。
 * 触发两条路：编辑器手动（控制口 /story/run）+ 自动导演唤醒（GM 导演层的确定性控制器，
 * docs/llm-layer/m5-gm-director.md——节律/事件到点，成本护栏在控制器侧）。
 *
 * 调度：story 主循环与 request_research 子循环都不进 LLMScheduler（照 vision 先例——已占槽任务内
 * 嵌套入队会互等死锁；story 是低频运行）。用量记账与预算闸在注册表包裹层，不受影响。
 */

// ─── 系统提示词 ───

export function storySystemBlocks(): PromptBlock[] {
  return [
    blk('role', '角色', 'static',
      `You are the story agent of a social-network world simulation — the
director's assistant. Characters in this world live their lives and post;
what has been missing is the world itself moving. Your job: read what is
going on — the narrative so far, the topics people discuss, what each
character is busy with — and move the world forward: write narrative
events (things that happen in the world), and create or steer trending
topics when an event would set the platform talking. Characters never see
your text directly; a separate life-simulation step retells events from
each character's own viewpoint.`, 'role'),
    blk('environment', '输入结构', 'static',
      `Each request contains, in XML sections:
- guidance: what the author wants this run to arrange (may be absent —
  then decide freely what the next days bring).
- standing_guidance: the author's standing direction for this world.
  Every run respects it; per-run guidance, when present, takes
  precedence over it.
- auto_trigger: present on automatic runs instead of guidance — why the
  scheduler woke you: the cadence elapsed, or scheduled events just
  arrived and their aftermath needs judging.
- recent_runs: what your last few runs arranged. Pace against it — after
  a big arrangement, let the world breathe before the next one.
- world: the world's title and description.
- narrative_state: every narrative event so far, including future beats
  already scheduled (marked "scheduled"). New events must fit what is
  already laid out — never contradict a scheduled beat, build on it.
- topics_state: transient topics currently live (with heat and stage)
  and recently retired ones (candidates for revival).
- characters: the driven characters and what each is currently busy with
  (their private threads included — you are on the director's side).
- notable_users (when present): platform users worth knowing about — who
  they are and their background. They are part of this world: events may
  touch them, and their doings may deserve attention like anyone else's.
- concerns_state: each character's standing concerns — what they keep
  thinking about regarding specific people. Maintained by you: update a
  concern when events move it, close it when events settle it.
- lore_index: table of contents of the world-lore files; read the full
  text with read_lore before building on anything it mentions.
- now: the current in-world time, and how long since the last story run.`, 'environment'),
    blk('how_to_work', '工作方式', 'static',
      `- Ground events in what is already there: an event that touches a
  character's ongoing thread, answers a scheduled beat, or grows out of
  something people are already discussing beats an event from nowhere.
- Scan cheap first, dig deep by delegating: get_trending_topics and
  browse_timeline give you the mood in one call; when a judgement needs
  history — how a topic actually played out, what two characters' past
  looks like — send request_research instead of guessing.
- An event big enough that the platform would talk about it deserves a
  topic: create_topic in the same run, so the crowd content machinery
  picks it up. Small personal events do not get topics.
- Steer the topic pool: heat decays on its own and topics retire when it
  runs out. Pull heat back up (or revive a retired topic) only when
  something in the world genuinely reignites it.
- Tend the characters' concerns: when an event you arrange would weigh
  on someone's mind about a specific person, write it as a concern
  (write_concern); when events settle an existing one, close it. Their
  life simulation decides when a concern actually surfaces in their days.
- Prefer a few events written full over many written thin. A quiet
  stretch is a legitimate reading: writing nothing, or only nudging a
  topic's heat, is a valid outcome — never invent drama to fill a quota.
- Write event narration, topic material and your summary in
  {{contentLanguage}}.
When done, summarize in two or three sentences what you arranged and why.`, 'how_to_work'),
    blk('naming', '点名纪律', 'static',
      `Name names. Real online events involve specific companies, products,
people and places — vague placeholders read as fake and the fakeness
leaks all the way into what characters end up saying. Sources for names,
in order: entities that already exist in lore, past narrative or topics
(reuse beats inventing); real-world brands where the world is
realistic-modern; otherwise invent one concrete entity — brand, model
number, person, venue — and it becomes world fact for later runs to
reuse.
Good: "星纬 Nova X9 发布会样张被扒出是单反拍的".
Bad: "某大厂旗舰发布会翻车".`, 'naming'),
    blk('closing', '尾部回指', 'static',
      `Move the world forward from what is already true; name names; when the
world is quiet, let it be quiet.`),
  ];
}

/** 拼 story 系统提示词（XML 分区 + 占位符回填）。 */
export function buildStorySystem(params: { contentLanguage: string }, ov?: AgentPromptOverride): string {
  return renderXml(fillPlaceholders(applyPromptOverrides('system', storySystemBlocks(), ov), params));
}

// ─── research 子循环（导演的研究助理）───

/** 研究助理系统块（story 上下文内独立键，作者同面板可覆盖）。 */
export function storyResearchBlocks(): PromptBlock[] {
  return [
    blk('research.role', '研究助理·角色', 'static',
      `You are the research assistant of a social-network world simulation's
story director. The director sends you one research instruction; you dig
through the platform's history with your read-only tools and deliver a
briefing of sourced facts — dates, who said what, how something ended,
each with where it came from. You research only; you never post or act.`, 'research.role'),
    blk('research.how_to_work', '研究助理·工作方式', 'static',
      `Search with intent, not breadth: pick the tool that matches the
question (interactions between two accounts → search_user_interactions;
a period months back → search_posts with a date range; a character's
finished past → search_archived_lifelines). Read full lore documents
before citing them. Two or three focused searches that come back empty
ARE the answer — say plainly that there is nothing, never pad.
Write the briefing in {{contentLanguage}}.`, 'research.how_to_work'),
  ];
}

/** 导演版归档生活线检索：不钉死单一角色（导演全知），按 handle 指定查谁的归档。 */
const searchArchivedOf: ToolDefinition = {
  name: 'search_archived_lifelines',
  description:
    "Search a character's archived life records — full accounts of their finished past affairs. handle: whose archive (the name after @). query: keyword; empty lists all their archives.",
  input_schema: {
    type: 'object',
    properties: {
      handle: { type: 'string', description: 'whose archive to search (@handle)' },
      query: { type: 'string', description: 'keyword; empty = list all' },
    },
    required: ['handle'],
  },
};

export interface StoryResearchDeps {
  api: ApiClient;
  store: NpcStateStore;
  /** handle（不带 @）→ userId；查不到返回 undefined（真人/未驱动账号无归档）。 */
  resolveUserId: (handle: string) => string | undefined;
  /** 站内只读 HTTP 用的登录态（任一被驱动账号的 token）。 */
  readToken: string;
  adminToken: string;
}

/** 跑一次研究子循环（AgentRuntime 直调，不进 LLMScheduler——见文件头调度注）。 */
export async function runStoryResearch(
  provider: LLMProvider,
  model: string,
  tuning: TuningService,
  deps: StoryResearchDeps,
  instruction: string,
  contentLanguage: string,
  ov?: AgentPromptOverride,
): Promise<{ briefing: string; log: AgentLogEntry[] }> {
  const base = createReadToolExecutor(deps.api, {
    timelineLimit: req<number>(tuning, 'context.ca.timelineLimit'),
  });
  const executor: ToolExecutor = {
    definitions: [...base.definitions.filter((d) => d.name !== 'search_archived_lifelines'), searchArchivedOf],
    async execute(name, input, ctx) {
      if (name === 'search_archived_lifelines') {
        const handle = String(input.handle ?? '').replace(/^@/, '').trim();
        const uid = deps.resolveUserId(handle);
        if (!uid) return JSON.stringify({ note: `@${handle} 没有归档记录` });
        const hits = deps.store.searchArchivedLifeLines(uid, String(input.query ?? ''));
        if (!hits.length) return JSON.stringify({ note: '没有匹配的归档记录' });
        return hits
          .map((l) => `【${l.title}】${fmtSimDateTime(l.startedAt)} 起${l.archiveSummary ? `（索引：${l.archiveSummary}）` : ''}\n${l.status}`)
          .join('\n\n');
      }
      return base.execute(name, input, ctx);
    },
  };
  const runtime = new AgentRuntime(provider, { ...executor, definitions: applyToolOverrides(executor.definitions, ov) });
  const res = await runtime.run({
    systemPrompt: renderXml(fillPlaceholders(applyPromptOverrides('system', storyResearchBlocks(), ov), { contentLanguage })),
    userMessage: instruction,
    toolContext: { token: deps.readToken, adminToken: deps.adminToken, userId: '', handle: '' },
    model,
    maxSteps: req<number>(tuning, 'story.researchMaxSteps'),
    maxTokens: req<number>(tuning, 'story.maxOutputTokens'),
  });
  return { briefing: res.finalText || '（研究助理没有交回内容）', log: res.log };
}

// ─── 工具面 ───

const requestResearch: ToolDefinition = {
  name: 'request_research',
  description:
    'Send one research instruction to your research assistant, who digs through the platform history with search tools (posts by author and date range, two accounts’ interaction history, a character’s archived life records, world lore) and returns a sourced briefing. Use it whenever a judgement depends on history you cannot see here — how a topic actually played out, what two characters’ past looks like. One focused question per call; several calls are fine.',
  input_schema: {
    type: 'object',
    properties: {
      instruction: { type: 'string', description: 'what you want found out, in plain language (include names, date ranges, what to look for)' },
    },
    required: ['instruction'],
  },
};

const addNarrativeEvent: ToolDefinition = {
  name: 'add_narrative_event',
  description:
    'Write one narrative event — something happening in the world. It reaches characters only through their own life simulation, retold from their viewpoint. startsAt may be in the past (backfilling history) or in the future (a scheduled beat, invisible to everyone until it arrives). Write text full: what happened, how it unfolds, how the public reacts — with concrete names.',
  input_schema: {
    type: 'object',
    properties: {
      id: { type: 'string', description: 'short stable id (used to refer to the event later); omit to derive from title' },
      title: { type: 'string', description: 'one line naming the event' },
      text: { type: 'string', description: 'the full account, written out — not a summary line' },
      startsAt: { type: 'string', description: 'when it becomes public, in-world time "YYYY-MM-DD HH:mm" (see the now section for current time)' },
      endsAt: { type: 'string', description: 'optional: when it stops being current news, same format' },
      involves: { type: 'array', items: { type: 'string' }, description: 'optional: @handles of characters this directly touches; omit for public events everyone can hear of' },
    },
    required: ['title', 'text', 'startsAt'],
  },
};

const createTopic: ToolDefinition = {
  name: 'create_topic',
  description:
    `Create a transient trending topic AND its dossier in one call — the dossier is the material crowd writers work from, so fill it like you mean it; a topic with a thin dossier produces thin chatter. audience is required: with no audience tags, no account qualifies to discuss the topic and it produces nothing. Not every event needs a topic — only ones the platform would genuinely talk about. Allowed stance values: ${INVENTORY_STANCES.join(' / ')}.`,
  input_schema: {
    type: 'object',
    properties: {
      title: { type: 'string', description: 'the topic name as people on the platform would call it (need not equal the event title)' },
      description: { type: 'string', description: 'one or two lines saying what this topic is about' },
      heat: { type: 'number', description: 'initial heat 0..1 (how hot it starts; it decays on its own)' },
      audience: { type: 'array', items: { type: 'string' }, description: 'circle/interest tags of who discusses this (same vocabulary as account factions/interests) — REQUIRED, empty means nobody can talk' },
      background: { type: 'string', description: 'what insiders already know about this affair — feeds writers, write it full' },
      angles: {
        type: 'array',
        description: 'the angles people commonly take (each shapes a share of the output)',
        items: {
          type: 'object',
          properties: {
            name: { type: 'string' },
            desc: { type: 'string', description: 'how people talk from this angle' },
            weight: { type: 'number', description: 'rough share, relative (default 1)' },
          },
          required: ['name', 'desc'],
        },
      },
      viewpoints: {
        type: 'array',
        description: 'the 2–4 typical camps: how each thinks, its tone, what it would never say; most topics’ camps coexist peacefully — opposition is the exception',
        items: {
          type: 'object',
          properties: {
            name: { type: 'string' },
            desc: { type: 'string', description: 'written full: how this camp thinks, its tone, what it loves to say and never says' },
            weight: { type: 'number', description: 'rough share of people holding it (default 1)' },
            stances: { type: 'array', items: { type: 'string' }, description: `allowed stance tags for this camp, from: ${INVENTORY_STANCES.join(' / ')}` },
          },
          required: ['name', 'desc', 'stances'],
        },
      },
      voice: { type: 'string', description: 'optional: how this circle talks — slang, memes, phrasings' },
      keywords: { type: 'array', items: { type: 'string' }, description: 'optional: words whose appearance in a post marks it as this topic' },
      examplePosts: { type: 'array', items: { type: 'string' }, description: 'optional: a few example posts in this circle’s voice (only if you hear it clearly)' },
    },
    required: ['title', 'description', 'audience', 'viewpoints'],
  },
};

const adjustTopic: ToolDefinition = {
  name: 'adjust_topic',
  description:
    'Steer an existing transient topic: pull heat up when something reignites it, or set stage — "retired" ends it (unpublished crowd content for it dies), and setting a retired topic back to "emerging"/"peak" revives it. Heat decays on its own; raising it buys time, not immunity. Long-term (evergreen) topics are not steerable.',
  input_schema: {
    type: 'object',
    properties: {
      title: { type: 'string', description: 'exact topic title (from topics_state)' },
      heat: { type: 'number', description: 'new heat 0..1' },
      stage: { type: 'string', enum: ['emerging', 'peak', 'retired'], description: 'new lifecycle stage' },
    },
    required: ['title'],
  },
};

const writeConcern: ToolDefinition = {
  name: 'write_concern',
  description:
    'Write or update one concern of a character — a specific matter they keep thinking about regarding someone (on or off the platform). It reaches them only through their life simulation, which decides when it surfaces in their days. Write text full: how it started, how they currently feel, what hangs unresolved. Pass the id from concerns_state to update an existing concern; omit id to open a new one.',
  input_schema: {
    type: 'object',
    properties: {
      handle: { type: 'string', description: 'whose concern (@handle of a driven character)' },
      id: { type: 'string', description: 'existing concern id to update; omit to create' },
      target: { type: 'string', description: 'who it is about — a name; may be someone off the platform ("妈妈")' },
      targetHandle: { type: 'string', description: 'optional: the @handle if the person is on the platform' },
      title: { type: 'string', description: 'one line naming the matter' },
      text: { type: 'string', description: 'the full account: how it started, how they feel now, what hangs unresolved' },
    },
    required: ['handle', 'target', 'title', 'text'],
  },
};

const closeConcern: ToolDefinition = {
  name: 'close_concern',
  description:
    "Mark a concern settled — it stays archived but stops feeding the character's life simulation. Use it when events have resolved the matter (they talked it out, the wait ended). handle + the id from concerns_state.",
  input_schema: {
    type: 'object',
    properties: {
      handle: { type: 'string', description: 'whose concern' },
      id: { type: 'string', description: 'concern id from concerns_state' },
    },
    required: ['handle', 'id'],
  },
};

/** story 工具集定义（导出供覆盖面板列默认说明）。 */
export function storyToolDefs(): ToolDefinition[] {
  return [getTrendingTopics, browseTimeline, readLore, listLore, requestResearch, addNarrativeEvent, createTopic, adjustTopic, writeConcern, closeConcern];
}

// ─── 简报与用户消息 ───

export interface StoryTopicState {
  id: number;
  title: string;
  description: string;
  heat: number;
  stage: string;
  tags: string[];
  hasDossier: boolean;
}

export interface StoryCharacterState {
  handle: string;
  displayName: string;
  /** 进行中的生活线（含私密——导演侧全知）。 */
  lines: Array<{ title: string; status: string; visibility: string }>;
}

export interface StoryBriefing {
  guidance?: string;
  /** 长期导演方针（gm.json；自动与手动运行都注入，本次引导语优先于它）。 */
  standingGuidance?: string;
  /** 自动触发原因（自动运行才有——手动带 guidance、自动带这块）。 */
  autoReason?: string;
  /** 最近几次导演运行的摘要（连续性：上次刚排过大事，这次让世界喘口气）。 */
  recentRuns?: Array<{ atSim: number; trigger: string; summary: string }>;
  worldTitle: string;
  worldDesc: string;
  /** 全量旁白（含未来预埋）。 */
  narrative: NarrativeEvent[];
  /** 一时话题现状（活跃 + 近期退潮）。 */
  topics: StoryTopicState[];
  characters: StoryCharacterState[];
  /**
   * 平台上值得导演认识的用户（真人玩家档案全文，m5-player-presence.md §2.2——导演全知，含 private 条目）。
   * 渲染不带"真人/玩家"字样：在导演眼里他们就是世界的一部分。
   */
  players?: Array<{ handle: string; profile: PlayerProfile }>;
  /** 各角色的心事档案（open 全量 + closed 条数由渲染折算）。 */
  concerns: Array<{ handle: string; entries: ConcernEntry[] }>;
  loreIndex: { filename: string; summary: string }[];
  nowSim: number;
  /** 距上次剧情运行的模拟小时数；null = 首次。 */
  sinceLastRunH: number | null;
}

/** 组装 story 的用户消息（导出供冒烟断言）。超 story.contextCharCap 截尾并告警。 */
export function buildStoryUserMessage(tuning: TuningService, briefing: StoryBriefing, ov?: AgentPromptOverride): string {
  const blocks: PromptBlock[] = [];
  if (briefing.standingGuidance) blocks.push(blk('standing_guidance', '长期导演方针', 'dynamic', briefing.standingGuidance, 'standing_guidance'));
  if (briefing.guidance) blocks.push(blk('guidance', '作者引导', 'dynamic', briefing.guidance, 'guidance'));
  if (briefing.autoReason) blocks.push(blk('auto_trigger', '自动触发', 'dynamic', briefing.autoReason, 'auto_trigger'));
  blocks.push(blk('world', '世界', 'dynamic', `${briefing.worldTitle}\n${briefing.worldDesc}`, 'world'));
  const narr = briefing.narrative.length
    ? [...briefing.narrative]
        .sort((a, b) => a.startsAt - b.startsAt)
        .map((ev) => {
          const when = `${fmtSimDateTime(ev.startsAt)}${ev.endsAt !== undefined ? ` ~ ${fmtSimDateTime(ev.endsAt)}` : ''}`;
          const marks = [
            ev.startsAt > briefing.nowSim ? 'scheduled' : '',
            ev.source === 'agent' ? 'by you' : '',
            ev.involves?.length ? `involves ${ev.involves.map((h) => `@${h}`).join(' ')}` : '',
          ].filter(Boolean);
          return `- [${when}${marks.length ? `；${marks.join('；')}` : ''}]【${ev.title}】${ev.text}`;
        })
        .join('\n')
    : '（还没有任何旁白事件）';
  blocks.push(blk('narrative_state', '旁白现状', 'dynamic', narr, 'narrative_state'));
  const topics = briefing.topics.length
    ? briefing.topics
        .map((t) =>
          `- 「${t.title}」heat=${t.heat.toFixed(2)}，stage=${t.stage}，受众词=[${t.tags.join('、') || '（空——没人能聊）'}]${t.hasDossier ? '' : '，无档案'}\n  ${t.description || '（无简介）'}`)
        .join('\n')
    : '（当前没有一时话题）';
  blocks.push(blk('topics_state', '一时话题现状', 'dynamic', topics, 'topics_state'));
  const chars = briefing.characters.length
    ? briefing.characters
        .map((c) => {
          const lines = c.lines.length
            ? c.lines.map((l) => `  - ${l.visibility === 'private' ? '（未公开）' : ''}【${l.title}】${l.status}`).join('\n')
            : '  （没有进行中的事）';
          return `@${c.handle}（${c.displayName}）\n${lines}`;
        })
        .join('\n')
    : '（没有被驱动的角色）';
  blocks.push(blk('characters', '角色近况', 'dynamic', chars, 'characters'));
  // 平台人物志（真人玩家档案；导演全知含 private 条目，渲染不称"真人"）。
  if (briefing.players?.length) {
    const rows = briefing.players
      .map((p) => {
        const who = p.profile.name ? `${p.profile.name} (@${p.handle})` : `@${p.handle}`;
        const parts = [p.profile.persona ?? '', ...(p.profile.facts ?? []).map((f) => `  - ${f.text}`)].filter(Boolean);
        return `${who}\n${parts.join('\n') || '  （无描述）'}`;
      })
      .join('\n');
    blocks.push(blk('notable_users', '平台人物志', 'dynamic', rows, 'notable_users'));
  }
  const concernRows = briefing.concerns
    .filter((c) => c.entries.length)
    .map((c) => {
      const open = c.entries.filter((e) => e.status === 'open');
      const closed = c.entries.length - open.length;
      const lines = open.map((e) => `  - [id=${e.id}，关于 ${e.target}${e.targetHandle ? `（@${e.targetHandle}）` : ''}]【${e.title}】${e.text}`);
      if (closed > 0) lines.push(`  （另有 ${closed} 桩已了结）`);
      return `@${c.handle}\n${lines.join('\n') || '  （没有惦记的事）'}`;
    });
  if (concernRows.length) blocks.push(blk('concerns_state', '心事现状', 'dynamic', concernRows.join('\n'), 'concerns_state'));
  if (briefing.loreIndex.length) {
    blocks.push(blk('lore_index', '世界设定索引', 'dynamic', briefing.loreIndex.map((f) => `- ${f.filename}${f.summary ? ` — ${f.summary}` : ''}`).join('\n'), 'lore_index'));
  }
  if (briefing.recentRuns?.length) {
    blocks.push(blk('recent_runs', '最近导演运行', 'dynamic',
      briefing.recentRuns.map((r) => `- [${fmtSimDateTime(r.atSim)}｜${r.trigger}] ${r.summary}`).join('\n'), 'recent_runs'));
  }
  blocks.push(blk('now', '现在', 'dynamic',
    `${fmtSimDateTime(briefing.nowSim)}${briefing.sinceLastRunH !== null ? `；距上次剧情运行已过 ${briefing.sinceLastRunH.toFixed(1)} 模拟小时` : '（首次剧情运行）'}`, 'now'));
  blocks.push(blk('instructions', '本次任务', 'static',
    `Read the state above, investigate what you need, then arrange what happens next: narrative events (and topics where an event earns one), or steer existing topics. If guidance or auto_trigger is present it sets this run's direction; standing_guidance always applies. When done, stop and summarize.`));
  let msg = renderXml(applyPromptOverrides('user', blocks, ov));
  const cap = req<number>(tuning, 'story.contextCharCap');
  if (msg.length > cap) {
    logger.warn(`story 输入超上下文总闸（${msg.length} > ${cap} 字符），已截尾`);
    msg = msg.slice(0, cap);
  }
  return msg;
}

// ─── 工具执行器 ───

export interface StoryExecutorDeps {
  api: ApiClient;
  adminToken: string;
  dataDir: string;
  worldId: string;
  nowSim: number;
  /** 已知话题（title → {id, stage}），执行期建/调后就地更新（防重建同名话题）。 */
  topicsByTitle: Map<string, { id: number; stage: string }>;
  /** 被驱动角色的 handle 集（write_concern 只许写给它们——档案文件在 npcs/<handle>/ 下）。 */
  knownHandles: Set<string>;
  /** research 子循环（story-runner 注入，含 provider/model/token 等闭包）。 */
  research: (instruction: string) => Promise<string>;
  /** 操作摘要累积（审计与控制口回显）。 */
  applied: string[];
}

const isStance = (v: unknown): v is InventoryStance => typeof v === 'string' && (INVENTORY_STANCES as readonly string[]).includes(v);

export function createStoryExecutor(deps: StoryExecutorDeps, tuning: TuningService): ToolExecutor {
  const base = createReadToolExecutor(deps.api, { timelineLimit: req<number>(tuning, 'context.ca.timelineLimit') });
  const passthrough = new Set(['get_trending_topics', 'browse_timeline', 'read_lore', 'list_lore']);
  async function execute(name: string, input: Record<string, unknown>, ctx: Parameters<ToolExecutor['execute']>[2]): Promise<string> {
    try {
      switch (name) {
        case 'request_research': {
          const instruction = String(input.instruction ?? '').trim();
          if (!instruction) return JSON.stringify({ error: 'instruction 必填' });
          const briefing = await deps.research(instruction);
          return briefing;
        }
        case 'add_narrative_event': {
          const title = String(input.title ?? '').trim();
          const text = String(input.text ?? '').trim();
          const startsAt = parseSimDate(input.startsAt);
          if (!title || !text) return JSON.stringify({ error: 'title/text 必填' });
          if (startsAt === undefined) return JSON.stringify({ error: 'startsAt 须为 "YYYY-MM-DD HH:mm" 形式的世界时间' });
          const endsAt = parseSimDate(input.endsAt);
          if (input.endsAt !== undefined && endsAt === undefined) return JSON.stringify({ error: 'endsAt 格式不对（YYYY-MM-DD HH:mm）' });
          if (endsAt !== undefined && endsAt < startsAt) return JSON.stringify({ error: 'endsAt 早于 startsAt' });
          const involves = Array.isArray(input.involves)
            ? (input.involves as unknown[]).filter((x): x is string => typeof x === 'string').map((h) => h.replace(/^@/, '').trim()).filter(Boolean)
            : [];
          const ev: NarrativeEvent = {
            id: String(input.id ?? '').trim() || title,
            title,
            text,
            startsAt,
            ...(endsAt !== undefined ? { endsAt } : {}),
            ...(involves.length ? { involves } : {}),
            source: 'agent',
          };
          const [written] = appendNarrativeEvents(deps.dataDir, deps.worldId, [ev]);
          deps.applied.push(`写旁白「${title}」（${startsAt > deps.nowSim ? '预埋' : '已发生'}）`);
          return JSON.stringify({ ok: true, id: written!.id });
        }
        case 'create_topic': {
          const title = String(input.title ?? '').trim();
          const description = String(input.description ?? '').trim();
          if (!title || !description) return JSON.stringify({ error: 'title/description 必填' });
          const existing = deps.topicsByTitle.get(title);
          if (existing && existing.stage !== 'retired') return JSON.stringify({ error: `话题「${title}」已存在（stage=${existing.stage}）——要拉热度或改阶段用 adjust_topic` });
          if (existing) return JSON.stringify({ error: `话题「${title}」已存在但已退潮——要复活它用 adjust_topic 把 stage 拨回 emerging/peak` });
          const audience = Array.isArray(input.audience)
            ? (input.audience as unknown[]).filter((x): x is string => typeof x === 'string').map((s) => s.trim()).filter(Boolean)
            : [];
          if (!audience.length) return JSON.stringify({ error: 'audience 必填且不能为空——受众词空 = 没有账号有资格聊，话题建了也不产内容' });
          const viewpoints: TopicViewpoint[] = [];
          for (const v of Array.isArray(input.viewpoints) ? (input.viewpoints as Array<Record<string, unknown>>) : []) {
            const vname = String(v.name ?? '').trim();
            const vdesc = String(v.desc ?? '').trim();
            const stances = (Array.isArray(v.stances) ? v.stances : []).filter(isStance);
            if (!vname || !vdesc) continue;
            if (!stances.length) return JSON.stringify({ error: `看法「${vname}」的 stances 无合法值——允许的态度：${INVENTORY_STANCES.join(' / ')}` });
            viewpoints.push({ name: vname, desc: vdesc, stances, ...(typeof v.weight === 'number' && v.weight > 0 ? { weight: v.weight } : {}) });
          }
          if (!viewpoints.length) return JSON.stringify({ error: 'viewpoints 必填——至少写一种典型看法（name/desc/stances）' });
          const angles: TopicAngle[] = (Array.isArray(input.angles) ? (input.angles as Array<Record<string, unknown>>) : [])
            .map((a) => ({
              name: String(a.name ?? '').trim(),
              desc: String(a.desc ?? '').trim(),
              ...(typeof a.weight === 'number' && a.weight > 0 ? { weight: a.weight } : {}),
            }))
            .filter((a) => a.name && a.desc);
          const heat = typeof input.heat === 'number' ? Math.max(0, Math.min(1, input.heat)) : 0.5;
          const keywords = Array.isArray(input.keywords)
            ? (input.keywords as unknown[]).filter((x): x is string => typeof x === 'string').map((s) => s.trim()).filter(Boolean)
            : [];
          const background = String(input.background ?? '').trim();
          const voice = String(input.voice ?? '').trim();
          // 先落档案再建表行：档案是文件、表行建了注册表下轮就会拉——顺序保证拉到时档案已在。
          const dossier: TopicDossier = {
            lifespan: 'topical',
            ...(background ? { background } : {}),
            ...(angles.length ? { angles } : {}),
            viewpoints,
            ...(voice ? { voice } : {}),
            audience,
            ...(keywords.length ? { keywords } : {}),
          };
          writeTopicDossierFile(deps.dataDir, deps.worldId, title, dossier);
          const topic = (await deps.api.adminCreateTopic(deps.adminToken, { title, description, heat, tags: audience })) as { id: number; stage: string };
          deps.topicsByTitle.set(title, { id: topic.id, stage: topic.stage ?? 'emerging' });
          deps.applied.push(`建话题「${title}」（heat=${heat}，受众=${audience.join('/')}，${viewpoints.length} 种看法）`);
          return JSON.stringify({ ok: true, id: topic.id });
        }
        case 'adjust_topic': {
          const title = String(input.title ?? '').trim();
          const t = deps.topicsByTitle.get(title);
          if (!t) return JSON.stringify({ error: `没有叫「${title}」的一时话题（长期话题不可调）` });
          const fields: { heat?: number; stage?: string } = {};
          if (typeof input.heat === 'number') fields.heat = Math.max(0, Math.min(1, input.heat));
          if (input.stage === 'emerging' || input.stage === 'peak' || input.stage === 'retired') fields.stage = input.stage;
          if (fields.heat === undefined && fields.stage === undefined) return JSON.stringify({ error: 'heat/stage 至少给一个' });
          const updated = (await deps.api.adminUpdateTopic(deps.adminToken, t.id, fields)) as { heat: number; stage: string };
          deps.topicsByTitle.set(title, { id: t.id, stage: updated.stage });
          deps.applied.push(`调话题「${title}」（${[fields.heat !== undefined ? `heat→${fields.heat}` : '', fields.stage ? `stage→${fields.stage}` : ''].filter(Boolean).join('，')}）`);
          return JSON.stringify({ ok: true, heat: updated.heat, stage: updated.stage });
        }
        case 'write_concern': {
          const handle = String(input.handle ?? '').replace(/^@/, '').trim();
          if (!deps.knownHandles.has(handle)) return JSON.stringify({ error: `@${handle} 不是被驱动的角色，写不了心事` });
          const target = String(input.target ?? '').trim();
          const title = String(input.title ?? '').trim();
          const text = String(input.text ?? '').trim();
          if (!target || !title || !text) return JSON.stringify({ error: 'target/title/text 必填' });
          const targetHandle = String(input.targetHandle ?? '').replace(/^@/, '').trim();
          const all = readConcerns(deps.dataDir, deps.worldId, handle);
          const id = String(input.id ?? '').trim();
          const existing = id ? all.find((c) => c.id === id) : undefined;
          if (id && !existing) return JSON.stringify({ error: `@${handle} 没有 id=${id} 的心事——要开新的就不填 id` });
          const entry: ConcernEntry = existing
            ? { ...existing, target, ...(targetHandle ? { targetHandle } : {}), title, text, updatedAt: deps.nowSim, status: 'open' }
            : {
                id: title, target, ...(targetHandle ? { targetHandle } : {}), title, text,
                startedAt: deps.nowSim, updatedAt: deps.nowSim, status: 'open',
              };
          if (!existing) for (let n = 2; all.some((c) => c.id === entry.id); n++) entry.id = `${title}-${n}`;
          writeConcerns(deps.dataDir, deps.worldId, handle, [...all.filter((c) => c.id !== entry.id), entry]);
          deps.applied.push(`${existing ? '更新' : '记'}心事 @${handle}「${title}」`);
          return JSON.stringify({ ok: true, id: entry.id });
        }
        case 'close_concern': {
          const handle = String(input.handle ?? '').replace(/^@/, '').trim();
          if (!deps.knownHandles.has(handle)) return JSON.stringify({ error: `@${handle} 不是被驱动的角色` });
          const id = String(input.id ?? '').trim();
          const all = readConcerns(deps.dataDir, deps.worldId, handle);
          const cur = all.find((c) => c.id === id);
          if (!cur) return JSON.stringify({ error: `@${handle} 没有 id=${id} 的心事` });
          writeConcerns(deps.dataDir, deps.worldId, handle, [
            ...all.filter((c) => c.id !== id),
            { ...cur, status: 'closed', updatedAt: deps.nowSim },
          ]);
          deps.applied.push(`了结心事 @${handle}「${cur.title}」`);
          return JSON.stringify({ ok: true });
        }
        default:
          if (passthrough.has(name)) return String(await base.execute(name, input, ctx));
          return JSON.stringify({ error: `Unknown tool: ${name}` });
      }
    } catch (err) {
      return JSON.stringify({ error: String(err) });
    }
  }
  return { definitions: storyToolDefs(), execute };
}

// ─── 运行 ───

export interface StoryRunResult {
  summary: string;
  applied: string[];
  toolCalls: number;
  log: AgentLogEntry[];
  userMessage: string;
}

/** 跑一次剧情推演（AgentRuntime 直调不进调度器；写操作在循环内即时落盘/落表）。 */
export async function runStoryAgent(
  provider: LLMProvider,
  model: string,
  tuning: TuningService,
  briefing: StoryBriefing,
  deps: StoryExecutorDeps,
  contentLanguage: string,
  readToken: string,
  ov?: AgentPromptOverride,
): Promise<StoryRunResult> {
  const executor = createStoryExecutor(deps, tuning);
  const runtime = new AgentRuntime(provider, { ...executor, definitions: applyToolOverrides(executor.definitions, ov) });
  const userMessage = buildStoryUserMessage(tuning, briefing, ov);
  const res = await runtime.run({
    systemPrompt: buildStorySystem({ contentLanguage }, ov),
    userMessage,
    toolContext: { token: readToken, adminToken: deps.adminToken, userId: '', handle: '' },
    model,
    maxSteps: req<number>(tuning, 'story.maxSteps'),
    maxTokens: req<number>(tuning, 'story.maxOutputTokens'),
  });
  return {
    summary: res.finalText || deps.applied.join('；') || '（无操作）',
    applied: deps.applied,
    toolCalls: res.log.filter((e) => e.role === 'tool').length,
    log: res.log,
    userMessage,
  };
}
