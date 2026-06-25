/**
 * 沙盒 agent 协议（纯类型）。状态机/引擎与 LLM 内容生成、agentic 循环之间的契约。
 *
 * half_llm：状态机决定动作（ContentSpec），LLM 只把内容文本写出来（ContentRequest→文本）。
 * pure_llm：LLM 自主决定 + 生成（AgentSnapshot→AgentAction[]）。
 * 移植自 sim-lab/src/agent-protocol.ts（沙盒在 simulator 进程内跑，无浏览器/node 跨进程，但协议形态保留）。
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

/** agent 决定的写动作（引擎据此改 World）。 */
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

/** 人设话术分档：数值命中此档（min≤值≤max，缺省边界不限）则贡献 text。 */
export interface PersonaBand {
  min?: number;
  max?: number;
  text: string;
}

/**
 * 人设话术配置（作者资产）：把 NPC 的数值翻成"怎么演"的自然语言。
 * 引擎只按数值命中档，说出来的每句话都是作者写的。各组按维度名 → 分档表；extra 是每次都附的额外说明。
 */
export interface PersonaPromptConfig {
  alignment: Record<string, PersonaBand[]>;
  traits: Record<string, PersonaBand[]>;
  mood: Record<string, PersonaBand[]>;
  extra: string;
}

/** 单个 NPC 的人设话术覆盖（稀疏、逐字段）：只记被自定义的字段，其余回落全局默认。 */
export interface PersonaOverride {
  alignment?: Record<string, PersonaBand[]>;
  traits?: Record<string, PersonaBand[]>;
  mood?: Record<string, PersonaBand[]>;
  extra?: string;
}

/** 全部 NPC 的覆盖映射，按 handle 索引。 */
export type PersonaOverrides = Record<string, PersonaOverride>;

/**
 * 半 LLM 内容生成的「动作规格」：状态机已决定要做什么（发什么形态的帖 / 回哪条 / 什么 intent），
 * LLM 只按这个规格把内容文本写出来。引擎决定行为、LLM 只填内容。
 */
export type ContentSpec =
  | { kind: 'post'; scene?: string; genre: string; topicHints: string[] }
  | { kind: 'reply'; intent: string; targetPostId: string; scene?: string };

/** 内容生成时该 NPC 的身份/状态（数值；转成话术，裸数字不进提示词正文）。 */
export interface ContentActor {
  handle: string;
  alignment: { lawfulness: number; morality: number };
  traits: { combativeness: number; slangDensity: number; egoSize: number };
  mood: { energy: number; valence: number; volatility: number; boredom: number; confidence: number };
}

/** 一次内容生成请求。 */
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
