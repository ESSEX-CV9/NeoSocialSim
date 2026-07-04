import type { EngineCtx } from '../systems/sm/engine-ctx.js';
import type { ContentRequest, ContentSource, RenderedContent } from './types.js';

/**
 * 内容来源路由：按账号 drivingMode + 降级策略选措辞实现
 * （设计 bridge §6.2 切档、§6.4 实现选取；m5-content-production.md §6 消费）。
 *
 * - 纯 LLM（pure_llm）：恒实时生成，不碰库存也不碰模板池——资源不足没有可退的档，产不出即跳过
 *   （与其常配 degrade='silent' 一致：宁可不出现也不出戏，不花 token）。
 * - 半 LLM（half_llm）：走完整 CA→RP→Status 管线实时生成；产不出时按账号 degradePolicy——
 *   silent 跳过；degrade 走降级链 库存（inventory，L5-3）→ 模板池（借 pure_sim 池门，content.ts）。
 *   日常领库存（inventoryPolicy='daily'）的配比路由随 L5-3 库存实现接通。
 * - 纯模拟器 / 一次性氛围：主路领 LLM 预生成库存（L5-3），无货落模板池兜底。
 */
export interface ContentImpls {
  pool: ContentSource;
  llm?: ContentSource;
  inventory?: ContentSource;
}

export class ContentRouter implements ContentSource {
  constructor(private impls: ContentImpls) {}

  async render(req: ContentRequest, ctx: EngineCtx, rng: () => number): Promise<RenderedContent | null> {
    const { drivingMode, degradePolicy } = req.entity.profile;

    if (drivingMode === 'pure_llm') {
      if (!this.impls.llm) return null;
      return this.impls.llm.render(req, ctx, rng);
    }

    if (drivingMode === 'half_llm') {
      const live = this.impls.llm ? await this.impls.llm.render(req, ctx, rng) : null;
      if (live) return live;
      if (degradePolicy === 'silent') return null; // 宁缺毋 OOC
      return this.fromInventoryOrPool(req, ctx, rng);
    }

    // pure_sim / ambient：库存主路 → 模板兜底
    return this.fromInventoryOrPool(req, ctx, rng);
  }

  private async fromInventoryOrPool(req: ContentRequest, ctx: EngineCtx, rng: () => number): Promise<RenderedContent | null> {
    if (this.impls.inventory) {
      const stocked = await this.impls.inventory.render(req, ctx, rng);
      if (stocked) return stocked;
    }
    return this.impls.pool.render(req, ctx, rng);
  }
}
