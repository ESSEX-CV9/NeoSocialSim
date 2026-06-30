import type { EngineCtx } from '../systems/sm/engine-ctx.js';
import type { ContentRequest, ContentSource, RenderedContent } from './types.js';

/**
 * 内容来源路由：按账号 drivingMode 选措辞实现（设计 §6.2 的「按驱动模式切档」）。
 *
 * 路由由账号的 drivingMode 直接决定（账号类型即「用不用大模型」，设计文档如此，不另设开关）：
 * - 纯大模型（pure_llm）且系统接了大模型（llm 实现存在）→ 交给 llm（CA→RP 实时生成）。
 * - 其余一律走模板池 pool。
 *
 * 没配大模型 key 时 llm 实现为空，纯大模型账号自然回落 pool；而顶层模板池不放行纯大模型账号，
 * 于是它取不到内容、跳过本次发帖（与其 degrade='silent' 一致：宁可不出现也不出戏），不花 token。
 */
export interface ContentImpls {
  pool: ContentSource;
  llm?: ContentSource;
  inventory?: ContentSource;
}

export class ContentRouter implements ContentSource {
  constructor(private impls: ContentImpls) {}

  render(req: ContentRequest, ctx: EngineCtx, rng: () => number): Promise<RenderedContent | null> {
    return this.pick(req).render(req, ctx, rng);
  }

  private pick(req: ContentRequest): ContentSource {
    if (req.entity.profile.drivingMode === 'pure_llm' && this.impls.llm) return this.impls.llm;
    // 半大模型（half_llm）的内容按设计本应走「批量囤好的库存」，但库存机制属后续《内容分层与发布》片、
    // 尚未建，故现仍回落模板池——这是被后续片挡着、不是简化。
    return this.impls.pool;
  }
}
