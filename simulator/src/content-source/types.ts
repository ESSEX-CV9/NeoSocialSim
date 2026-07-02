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
}
