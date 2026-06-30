import type { EngineCtx } from '../systems/sm/engine-ctx.js';
import type { ContentRequest, ContentSource, RenderedContent } from './types.js';

/**
 * 内容来源路由：按账号 drivingMode 选措辞实现（设计 §6.2 的「按驱动模式切档」）。
 *
 * 本轮（地基）只挂模板实现 `pool`：所有账号都走模板，运行时行为与重构前一致。
 * 大模型实现 `llm`（CA→RP）在「接通大模型」一步注入；届时纯大模型账号 drivingMode==='pure_llm' 路由到 llm，
 * 即「让主角真发帖」那一处开关——本轮明确不接（llm 为空时纯大模型账号回落 pool，发不出顶层帖 = 现状）。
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
    // half_llm 的内容走 LLM 留后（库存/实时择一），本轮一律 pool。
    return this.impls.pool;
  }
}
