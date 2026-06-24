/**
 * 浏览器 UI ↔ node 侧 agent 的通信协议（纯类型，两端共用；浏览器只做 type-only 引用，不打包 node 代码）。
 *
 * 流程：浏览器把世界快照 + 选中 NPC 发到 node 的 /lab-api/agent/run；node 跑 agentic 循环（LLM 在 node），
 * 读工具读这份快照、写工具累积成 actions；返回步骤日志 + actions；浏览器把 actions 应用回自己的 World。
 */

/** 快照里的一个 NPC 视图（够工具读人设、判立场即可，不传运行时 Map/Set）。 */
export interface AgentSnapshotNpc {
  userId: number;
  handle: string;
  displayName: string;
  alignment: { lawfulness: number; morality: number };
  factions: string[];
  interests: string[];
  archetype: string;
  traits: { combativeness: number; slangDensity: number; egoSize: number };
}

/** 快照里的一条帖（供 browse_timeline / get_thread 读）。 */
export interface AgentSnapshotPost {
  id: string;
  authorId: number;
  authorName: string;
  text: string;
  scene?: string;
  mode?: string;
  rootId: string;
  replyToId?: string;
  likeCount: number;
  replyCount: number;
}

/** 一次 agent 运行的世界快照（行动者 + 全员视图 + 最近帖，最新在前）。 */
export interface AgentSnapshot {
  acting: AgentSnapshotNpc & {
    mood: { energy: number; valence: number; volatility: number; boredom: number; confidence: number };
    recentOwnPosts: string[];
  };
  npcs: AgentSnapshotNpc[];
  posts: AgentSnapshotPost[];
}

/** agent 决定的写动作（浏览器据此改自己的 World）。 */
export type AgentAction =
  | { type: 'post'; text: string; scene?: string }
  | { type: 'reply'; toPostId: string; text: string }
  | { type: 'like'; postId: string };

/** agent 循环的一步（assistant 文本 / 一次工具调用），供 UI 的 Cursor 式步骤查看器展示。 */
export interface AgentStep {
  step: number;
  role: 'assistant' | 'tool';
  content: string;
  toolName?: string;
  toolInput?: Record<string, unknown>;
}

/** 一次 agent 运行的结果。 */
export interface AgentRunResult {
  ok: boolean;
  finalText: string;
  steps: AgentStep[];
  actions: AgentAction[];
  tokens?: { input: number; output: number };
  error?: string;
}

/** 沙盒 LLM + agent 设置（存 node 侧 sim-lab/agent-config.json，设置面板可改）。
 *  注意：API key 不在这里——key 仍从 data/llm-config.json 取（那个旧文件目前只用来存 key）。 */
export interface AgentConfig {
  /** provider：deepseek / claude / gemini，留空按 deepseek。决定用哪家 SDK（要与 key 对应）。 */
  provider: string;
  /** 自定义 Base URL（选填，如自建 deepseek 兼容端点）。 */
  baseUrl: string;
  /** 模型 id；留空则按 provider 默认。 */
  model: string;
  /** agentic 循环系统提示词，含占位符 {name} / {persona} / {factions}，运行时按行动者填充。 */
  systemPrompt: string;
  /** agentic 循环最大步数。 */
  maxSteps: number;
}

/** LLM 配置状态（不含 key，供面板显示是否就绪）。 */
export interface LlmStatus {
  configured: boolean;
  provider?: string;
  model?: string;
}

/** 人设话术分档：数值命中此档（min≤值≤max，缺省边界不限）则贡献 text。 */
export interface PersonaBand {
  min?: number;
  max?: number;
  text: string;
}

/**
 * 人设话术配置（作者资产，存 sim-lab/persona-prompt.json，面板可改可扩）：
 * 把 NPC 的数值翻成"怎么演"的自然语言。引擎只按数值命中档，说出来的每句话都是作者写的。
 * 各组按维度名 → 分档表；extra 是作者自由发挥、每次都附到人设后面的额外说明。
 */
export interface PersonaPromptConfig {
  alignment: Record<string, PersonaBand[]>;
  traits: Record<string, PersonaBand[]>;
  mood: Record<string, PersonaBand[]>;
  extra: string;
}

/**
 * 单个 NPC 的人设话术覆盖（稀疏、逐字段）：只记被自定义的字段，没记的运行时回落到全局默认。
 * 改一两个维度 = 局部微调；把所有维度都填上 = 整个重写——同一个机制，没有模式之分。
 * 维度（如 traits.combativeness）出现在这里即"自定义该维"；extra 不为 undefined 即"自定义 extra"。
 */
export interface PersonaOverride {
  alignment?: Record<string, PersonaBand[]>;
  traits?: Record<string, PersonaBand[]>;
  mood?: Record<string, PersonaBand[]>;
  extra?: string;
}

/** 全部 NPC 的覆盖映射，按 handle 索引（沙盒存 persona-overrides.json；装回 simulator 落各 NPC 文件夹）。 */
export type PersonaOverrides = Record<string, PersonaOverride>;

/**
 * 半 LLM 内容生成的「动作规格」：状态机已决定要做什么（发什么形态的帖 / 回哪条 / 什么 intent），
 * LLM 只按这个规格把内容文本写出来。引擎决定行为、LLM 只填内容。
 */
export type ContentSpec =
  | { kind: 'post'; scene?: string; genre: string; topicHints: string[] }
  | { kind: 'reply'; intent: string; targetPostId: string; scene?: string };

/** 内容生成时该 NPC 的身份/状态（数值；node 端转成话术，裸数字不进提示词正文）。 */
export interface ContentActor {
  handle: string;
  alignment: { lawfulness: number; morality: number };
  traits: { combativeness: number; slangDensity: number; egoSize: number };
  mood: { energy: number; valence: number; volatility: number; boredom: number; confidence: number };
}

/** 一次内容生成请求（浏览器→node）。 */
export interface ContentRequest {
  actor: ContentActor;
  spec: ContentSpec;
  /** 回复时被回帖的正文（供 LLM 贴着回）。 */
  parentText?: string;
}

export interface ContentResult {
  ok: boolean;
  text?: string;
  error?: string;
}
