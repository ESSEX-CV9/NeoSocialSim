import type { EngineCtx } from '../systems/sm/engine-ctx.js';
import { req } from '../systems/sm/util.js';
import type { ContentRequest, ContentSource, RenderedContent } from './types.js';

/**
 * 内容来源路由：按账号 drivingMode + 降级策略选措辞实现
 * （设计 bridge §6.2 切档、§6.4 实现选取；m5-content-production.md §6 消费）。
 *
 * - 纯 LLM（pure_llm）：恒实时生成，不碰库存也不碰模板池——资源不足没有可退的档，产不出即跳过
 *   （与其常配 degrade='silent' 一致：宁可不出现也不出戏，不花 token）。
 * - 半 LLM（half_llm）：走完整 CA→RP→Status 管线实时生成；库存使用按账号 inventoryPolicy 三选项——
 *   off 完全不用（降级只剩模板池）；degrade 资源不足时领库存顶上（降级链 实时→库存→模板池）；
 *   daily 按配比在实时与领库存之间选取，但**只对顶层帖、或父帖本身是罐头/模板贴的回复**生效——
 *   半 LLM 是重要账号，不拿"不知父帖原文"的罐头回复去应真人 / LLM 帖的具体内容（会答非所问穿帮）。
 *   产不出时按 degradePolicy：silent 跳过；degrade 走降级链。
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
    const { drivingMode, degradePolicy, inventoryPolicy } = req_.entity.profile;

    // 级联指定「只用模板」（低档帖 / 深层楼中楼，§5.1）：跳过 LLM/库存直接组装，不看 drivingMode。
    if (req_.poolOnly) return this.impls.pool.render(req_, ctx, rng);

    if (drivingMode === 'pure_llm') {
      if (!this.impls.llm) return null;
      return this.impls.llm.render(req_, ctx, rng);
    }

    if (drivingMode === 'half_llm') {
      const policy = inventoryPolicy ?? 'degrade';
      const canLease = policy !== 'off' && !!this.impls.inventory;
      // daily 配比：掷中且本次动作允许（见类注）才先领库存；领不到照走实时。
      if (policy === 'daily' && canLease && dailyLeaseAllowed(req_)) {
        const ratio = req<number>(ctx.tuning, 'inventory.halfLlmDailyRatio');
        if (rng() < ratio) {
          const stocked = await this.impls.inventory!.render(req_, ctx, rng);
          if (stocked) return stocked;
        }
      }
      const live = this.impls.llm ? await this.impls.llm.render(req_, ctx, rng) : null;
      if (live) return live;
      if (degradePolicy === 'silent') return null; // 宁缺毋 OOC
      if (canLease) {
        const stocked = await this.impls.inventory!.render(req_, ctx, rng);
        if (stocked) return stocked;
      }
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

/** daily 领库存的动作门：顶层帖随意；回复/引用只当父帖本身是罐头（inventory）或模板（pool）贴。 */
function dailyLeaseAllowed(req_: ContentRequest): boolean {
  if (req_.shape === 'standalone') return true;
  const parentSource = req_.parentPost?.source;
  return parentSource === 'inventory' || parentSource === 'pool';
}
