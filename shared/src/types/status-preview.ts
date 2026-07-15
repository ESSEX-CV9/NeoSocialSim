/**
 * Status 回写预览契约（编辑器后端 ↔ 模拟器本地控制接口，见 docs/llm-layer/m5-editor-design.md §5 反向视图）。
 *
 * 反向预览让作者检验「一件事对角色意味着什么」：输入一段"发生的事"，模拟器跑一次 Status agent，
 * 返回它发了哪些参数操作、各参数 before→after。这是预览面板的另一半——正向看提示词、反向看参数变化。
 *
 * ParamOp / AppliedOp / RejectedOp 同时供模拟器实时回写路径与编辑器预览面板使用，故放 shared。
 */

// ─── 上行桥操作类型（Status agent 产出 → 上行桥翻成数值）───

/**
 * Status agent 对参数发出的一条粗粒度操作。三种形态：增量（数值参数在当前值上加减）、
 * 状态（数值参数直接拽到极端档）、设值（枚举参数设为某候选文本值，docs/m5-enum-params.md）。
 */
export type ParamOp =
  | { param: string; kind: 'delta'; level: string; direction: 'up' | 'down' }
  | { param: string; kind: 'state'; anchor: string }
  | { param: string; kind: 'set'; value: string };

/** 一条操作被成功应用后的明细（枚举参数的 before/after 是文本值）。 */
export interface AppliedOp {
  param: string;
  before: number | string;
  after: number | string;
  note: string;
}

/** 一条操作被拒绝的明细（参数不存在、不可调、档位不在闭集内等）。 */
export interface RejectedOp {
  param: string;
  reason: string;
}

/** applyParamOps 的完整返回：逐条已应用 + 逐条被拒。 */
export interface UpBridgeResult {
  applied: AppliedOp[];
  rejected: RejectedOp[];
}

// ─── NPC 近身事件（发生在角色身上的事，带原文）───

/**
 * 一条发生在角色身上的事（自己做的事 + 收到的互动），带原文描述。
 * 两个消费方：① 每个角色的近期事件流水（喂 RP 的「近身事件」块，随内态持久化）；
 * ② pure_llm 账号的待回写列表（满足条件时统一打包给 Status agent 判断）。
 * fromUserId/fromHandle 记「这事是谁干的」——Status 判断时据此查与此人的好感现值。
 */
export interface StatusEvent {
  kind:
    | 'reply_received'
    | 'quote_received'
    | 'mention_received'
    | 'like_received'
    | 'repost_received'
    | 'follow_received'
    | 'own_post_published'
    | 'own_reply_sent'
    | 'dm_received'
    | 'own_dm_sent';
  simTime: number;
  /** 事件的文本描述（含实际内容，供拼提示词）。 */
  description: string;
  /** 对方（收到互动的事件才有；自己做的事没有）。 */
  fromUserId?: string;
  fromHandle?: string;
  /**
   * 事件关联的帖子 id（回复/引用/点赞的那条帖，或自己发出的帖）。
   * 进提示词渲染为「[post N]」——RP 回合的工具（submit_reply/submit_quote/like_post）凭它指认对象。
   */
  postId?: string;
}

// ─── 预览请求/响应 ───

/**
 * 反向预览请求（编辑器后端 → 模拟器本地控制接口）。
 * 作者输入一段"发生的事"，模拟器跑 Status agent 判断参数怎么动。
 */
export interface StatusPreviewRequest {
  /** 预览哪个角色。 */
  handle: string;
  /** 发生的事（自然语言描述，交给 Status agent 判断）。 */
  event: string;
  /** 可选：假想参数值覆盖（同正向预览的 overrides；枚举参数为文本值）。 */
  overrides?: Record<string, number | string>;
}

/** 反向预览响应：Status agent 产出的操作 + 应用结果。 */
export type StatusPreviewResponse =
  | { ops: ParamOp[]; applied: AppliedOp[]; rejected: RejectedOp[] }
  | { error: string };
