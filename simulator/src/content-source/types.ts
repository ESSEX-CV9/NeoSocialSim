import type { PoolShape } from '@socialsim/shared';
import type { Entity } from '../ecs/types.js';
import type { PostTopic, ReplyIntent } from '../state/inner-state.js';
import type { WorldPost } from '../systems/sm/world-view.js';
import type { EngineCtx } from '../systems/sm/engine-ctx.js';

/**
 * 内容来源接口（设计 docs/llm-layer/m5-llm-statemachine-bridge.md §6.4）：把「措辞」从确定性逻辑抽出来。
 *
 * 状态机在「该发了」时由调度 + 立场两层算出一张**结构化动作请求**（谁、什么形态、什么立场/话题），
 * 交给内容来源「产文字」。状态机的调度与发帖逻辑只依赖本接口，不关心文字到底来自模板、库存还是大模型。
 *
 * 三个实现（设计 §5.1 / §6.4）：模板拼词兜底（pool）、大模型实时生成（llm，跑 CA→RP）、抽 LLM 预生成库存
 * （inventory，留后）。选哪个由 router 按账号 drivingMode + 现货决定。
 */
export interface ContentSource {
  render(req: ContentRequest, ctx: EngineCtx, rng: () => number): Promise<RenderedContent | null>;
}

/** 结构化动作请求：调度层产出，描述「要发什么」而非文字本身。 */
export interface ContentRequest {
  entity: Entity;
  /** 形态：顶层帖 / 回复 / 引用。 */
  shape: PoolShape;
  /** 立场（回复意图）。由确定性立场层算出后传入；顶层帖无 intent（自我表达，不针对谁）。 */
  intent?: ReplyIntent;
  /** 话题。回复：立场层解析好的话题（继承父帖 / 对家角度）；顶层帖：null，由来源自选。 */
  topic?: PostTopic | null;
  /** 被回复 / 被引用帖（回复 / 引用形态）。大模型实现要读父帖；模板实现一般用 topic。 */
  parentPost?: WorldPost;
  /**
   * 半 LLM 形态指令（context-assembly §5.3）：引擎按形态类别注册表种子化抽样产出，类别/篇幅进任务块，
   * RP 被告知形态、只把它演丰满。纯 LLM 无此字段（形态由语境塑形、她自决）。
   */
  form?: { category: string; desc: string; lengthTier: string };
  /**
   * 半 LLM 配图注入闸（设计 §6.2）：引擎定"本帖配图、找几张"，有此字段才给措辞方注入媒体工具；
   * 无此字段不注入，措辞方无从配图（能力边界=工具边界，不靠"不要配图"式叮嘱）。
   * 纯 LLM 不看此字段（媒体工具恒注入，配不配归她）。取值由形态抽样产出（sm/forms.ts），也可经剧本/控制口指定。
   */
  media?: { count: number; kind?: 'video' };
  /**
   * 强制只用模板池（级联的低档帖 / 深层楼中楼填充位，设计 §5.1）：跳过 LLM/库存直接组装。
   * 由级联调度器按档位/深度置位；常规发帖路径不置（走 drivingMode 正常路由）。
   */
  poolOnly?: boolean;
}

/** 产出的内容 + 追溯信息（poolId/grammar 仅模板来源有，供轨迹与 sim_post_meta）。 */
export interface RenderedContent {
  text: string;
  source: 'pool' | 'llm' | 'inventory';
  scene?: string;
  mode?: string;
  /** 实际使用的话题（顶层帖由来源选定，回传供 commit / 注解）。 */
  topic?: PostTopic;
  poolId?: string;
  grammar?: string;
  /** 已入库的附件媒体 id（大模型来源经媒体工具选定；发布端带 mediaIds 发帖，失败降级纯文本）。 */
  mediaIds?: string[];
}
