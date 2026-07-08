import type { EngineCtx } from '../systems/sm/engine-ctx.js';
import type { ContentRequest, ContentSource, RenderedContent } from './types.js';

/**
 * 内容来源路由：按账号 drivingMode + 降级策略选措辞实现
 * （设计 bridge §6.2 切档、§6.4 实现选取；m5-content-production.md §6 消费）。
 *
 * - 纯 LLM（pure_llm）：恒实时生成，不碰库存也不碰模板池——资源不足没有可退的档，产不出即跳过
 *   （与其常配 degrade='silent' 一致：宁可不出现也不出戏，不花 token）。
 * - 半 LLM（half_llm）：走完整 CA→RP→Status 管线实时生成，**任何情况下不碰库存**——预生成罐头是
 *   无主的路人腔，落在有人设有历史的账号上就是穿帮（摄影师发 coser 赶工帖）。产不出时按
 *   degradePolicy：silent 跳过；degrade 退模板池。
 * - 纯模拟器 / 一次性氛围：主路领 LLM 预生成库存（批量预生成是成文内容主体），无货落模板池兜底。
 */
export interface ContentImpls {
  pool: ContentSource;
  llm?: ContentSource;
  inventory?: ContentSource;
}

export class ContentRouter implements ContentSource {
  constructor(private impls: ContentImpls) {}

  async render(req_: ContentRequest, ctx: EngineCtx, rng: () => number): Promise<RenderedContent | null> {
    const { drivingMode, degradePolicy } = req_.entity.profile;

    // 级联指定「只用模板」（低档帖 / 深层楼中楼，§5.1）：跳过 LLM/库存直接组装，不看 drivingMode。
    if (req_.poolOnly) return this.impls.pool.render(req_, ctx, rng);

    if (drivingMode === 'pure_llm') {
      if (!this.impls.llm) return null;
      return this.impls.llm.render(req_, ctx, rng);
    }

    if (drivingMode === 'half_llm') {
      const live = this.impls.llm ? await this.impls.llm.render(req_, ctx, rng) : null;
      if (live) return live;
      if (degradePolicy === 'silent') return null; // 宁缺毋 OOC
      return this.impls.pool.render(req_, ctx, rng);
    }

    // pure_sim / ambient：库存主路 → 模板兜底
    if (this.impls.inventory) {
      const stocked = await this.impls.inventory.render(req_, ctx, rng);
      if (stocked) return stocked;
    }
    return this.impls.pool.render(req_, ctx, rng);
  }
}
