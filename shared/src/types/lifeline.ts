/**
 * 生活线 / 发帖意向 / 旁白剧情类型（设计 docs/llm-layer/m5-context-assembly.md §4/§7/§8）。
 *
 * 生活线 = 角色自己视角的"我最近的日子"，由若干条"进行中的事"构成，生活线推演 agent 按模拟时间推进；
 * 发帖意向 = 她自己排的发帖计划（引擎只当闹钟）；旁白 = 世界级导演材料，只喂推演、不进 CA/RP/Status。
 * 运行态存模拟器独占的 npc-state.db；作者基线在 npcs/<handle>/lifeline.yaml 与世界 narrative.yaml（文件为准）。
 * 模拟器与编辑器后端（只读展示 + 控制口手改契约）共用这些类型，故放 shared。
 */

/** 生活线条目关联的素材引用（搜媒体候选 URL 或已入库 mediaId）。 */
export interface LifeMediaRef {
  url?: string;
  mediaId?: string;
  /** 这素材是什么（如「薙刀成品照」）。 */
  note?: string;
}

/** 一条"进行中的事"。status 必须是写满写具体的一段叙述，不得一句话概括。 */
export interface LifeLineEntry {
  /** 条目稳定 id（推演工具与手改按它指认；内部标识，不显示给作者/读者）。 */
  id: string;
  /** 短标题：这件事叫什么（角色语言的自然短语，如「薙刀委托」；界面显示用它、不用 id）。 */
  title: string;
  /** 当前状态叙述：进展到哪、她的感受、接下来预期（写满）。 */
  status: string;
  /** 开始 / 最近更新的模拟时间（ms）。带时间戳才能表达"这事持续多久了"。 */
  startedAt: number;
  updatedAt: number;
  /** 公开=进 RP 必给；私密=默认不进，仅相关性门控放行。 */
  visibility: 'public' | 'private';
  /** 推演标记：此私密条目当前正影响她的情绪表达（门控放行的第二条路）。 */
  affectsMood?: boolean;
  /** 关联素材（一致性锚：同一条线的帖复用同组素材）。 */
  media?: LifeMediaRef[];
  /** 完结归档：归档条目不进任何必给块，只留一行索引供 CA 检索。 */
  archived?: boolean;
  archivedAt?: number;
  /** 归档一行索引（如「6 月为漫展赶工薙刀，通宵三天完成，发图反响好」）。 */
  archiveSummary?: string;
}

/** 一条发帖意向（她自己的计划）。引擎到点唤起 RP 回合；意向只是意向，回合里她可临时改主意。 */
export interface LifeIntent {
  id: string;
  /** 大致想发的模拟时刻（ms）。 */
  dueAt: number;
  /** 想聊什么（如「晚上发九图交货帖」）。 */
  note: string;
  /** 绑哪条生活线（可空）。 */
  lineId?: string;
  /** 私聊意向：想私下找谁说（handle）。设了则到点开的是私聊回合而非发帖回合（m5-behavior-parity §4）。 */
  dmTo?: string;
  /** pending=待发；done=已发；skipped=她临时不发/过期放弃。 */
  status: 'pending' | 'done' | 'skipped';
  createdAt: number;
}

/** 一条旁白事件（世界级"正在发生什么"，作者手写或剧情 agent 产出）。只进生活线推演的上下文。 */
export interface NarrativeEvent {
  id: string;
  title: string;
  /** 写满的叙述（这件事是什么、进展如何、公众怎么议论）。 */
  text: string;
  /** 发生时段（模拟时间 ms）。startsAt 未到 = 预埋的将来，对一切 NPC 不可见。 */
  startsAt: number;
  endsAt?: number;
  /** 波及哪些角色（handle）。缺省 = 全员可闻的公共事件。 */
  involves?: string[];
  /** 来源：作者手写 / 剧情 agent 产出（缺省 author；时间轴按来源区分显示）。 */
  source?: 'author' | 'agent';
}

/**
 * 一条心事（npcs/<handle>/concerns.yaml）：角色对某个对象具体在惦记的事——比好感/熟悉度数值厚的叙事材料
 * （数值说"降温了"，心事说清"因为尾款那档子事"）。写者=剧情 agent 与作者；只进生活线推演的输入，
 * 由推演决定何时长进生活线（公开条目或影响情绪的私密条目），不直接进 RP / CA / Status。
 */
export interface ConcernEntry {
  id: string;
  /** 心事关于谁：自由文本人名（可以是平台外人物，如"妈妈"）。 */
  target: string;
  /** 关联的站内账号 handle（有则填）。 */
  targetHandle?: string;
  /** 一句话指认这桩心事。 */
  title: string;
  /** 写满写具体：因为什么起的、她现在怎么想、悬着的是什么。 */
  text: string;
  startedAt: number;
  updatedAt: number;
  /** open=还惦记着；closed=了结（归档保留，不再进推演）。 */
  status: 'open' | 'closed';
}

/** 生活线作者基线（npcs/<handle>/lifeline.yaml 解析后的形态）。 */
export interface LifelineBaseline {
  /** 剧情引导：作者给这个角色的走向约束（如「月底有 CP 展，这个月主线是备展」）。 */
  guidance?: string;
  /** 初始生活线条目（开世界灌库；无则由推演反推起始生活线）。 */
  lines: LifeLineEntry[];
}

// ─── 控制口契约（编辑器手改运行态 / 手动触发推演）───

/** 手改一条生活线运行态（upsert 语义；archived=true 即归档）。 */
export interface LifelineEditRequest {
  handle: string;
  entry: LifeLineEntry;
}

/** 手动触发一次生活线推演（验收/调试用）。 */
export interface LifelineRunRequest {
  handle: string;
}

export interface LifelineRunResponse {
  ok: boolean;
  /** 推演摘要（工具调用数与结果概述）。 */
  summary?: string;
  error?: string;
}

/** 手动触发一次剧情推演（编辑器「排一段剧情」按钮）。 */
export interface StoryRunRequest {
  /** 作者引导语（可空 = 自由推演"接下来几天世界上发生什么"）。 */
  guidance?: string;
}

export interface StoryRunResponse {
  ok: boolean;
  /** 已落库操作的逐条摘要（写事件/建话题/调话题）。 */
  applied?: string[];
  /** agent 的收尾总结。 */
  summary?: string;
  error?: string;
}

// ─── 自动导演（GM 导演层，docs/llm-layer/m5-gm-director.md）───

/**
 * 自动导演的世界级配置（data/worlds/<id>/gm.json）。文件即数据：编辑器直接读写，
 * 模拟器每次唤醒检查时现读（改配置即生效）；缺文件 = 关。
 */
export interface GmConfig {
  /** 开关：开了唤醒控制器才会自动跑剧情推演（手动按钮不受它影响）。 */
  enabled: boolean;
  /** 长期导演方针：作者的常备走向约束（如「日常向为主，大事一个月一件就够」），每次剧情推演（自动与手动）都注入。 */
  standingGuidance?: string;
}

/** 控制口 GET /gm/status 的响应（编辑器「自动导演」区状态行）。 */
export interface GmStatusResponse {
  /** gm.json 的开关现值。 */
  enabled: boolean;
  /** 今日（真实自然日）已自动运行次数与上限。 */
  todayRuns: number;
  dailyMaxRuns: number;
  /** 上次自动运行：模拟时刻 / 真实时刻 / 触发原因 / 一句话结果。null = 还没自动跑过。 */
  lastAutoRun: { atSim: number; atReal: number; trigger: string; summary: string } | null;
  /** 下次节律触发的预计模拟时刻（按当前节律推算；null = 还没有任何剧情运行、等首轮基线）。 */
  nextCadenceAtSim: number | null;
}

/** 光环档位（设计 design.md「拟真性防护·光环旋钮」）：控制世界对某真人玩家帖子的氛围互动力度。 */
export type AuraTier = 'realistic' | 'gentle' | 'protagonist';

/**
 * 真人玩家册（data/worlds/<id>/aura.json）：handle（不含 @）→ 光环档位。
 * 纯引擎读、**绝不进任何提示词**（盲评原则：LLM 不知道谁是真人、谁开了光环）。
 * 现实档 = 现实冷漠基线（0–2 个零星反应）；温和 / 主角逐级放大 NPC 反应条数与档位。
 * 不在册的账号引擎不理会（真人发帖等于扔进虚空——与现实一致）。
 */
export interface AuraConfig {
  entries: Record<string, AuraTier>;
}

/** 真人玩家档案条目的可知层级（设计 docs/m5-player-presence.md §2.1）。 */
export type PlayerFactVisibility = 'common' | 'insider' | 'private';

/**
 * 真人玩家档案（data/worlds/<id>/players/<handle>/profile.yaml）：玩家给自己写的元描述——
 * 他在这个世界里是谁。剧情 agent 全读（导演全知）；NPC 侧经 CA 按层级与关系筛后进简报
 * （common=世界常识 / insider=熟人才知道 / private=只引导检索、事实绝不写出）。
 * 纯资料源，绝不直接进任何写手提示词；渲染时不带"真人/玩家"字样（盲评）。
 */
export interface PlayerProfile {
  /** 世界里的称呼（缺省用账号昵称）。 */
  name?: string;
  /** 设定正文：自由文本（背景、圈内位置、性格面貌）。 */
  persona?: string;
  /** 分层事实条目。 */
  facts?: { text: string; visibility: PlayerFactVisibility }[];
}
