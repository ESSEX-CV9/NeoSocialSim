import type { TuningService } from '../../tuning/tuning-service.js';
import { seededRng } from '../../content-pool/assembler.js';
import { req } from './util.js';
import { logger } from '../../logger.js';

/**
 * 引擎级世界运行时态（非 per-NPC、内存内、随世界切换/重启即弃）：场景热度 + 种子 RNG。
 * 忠实移植自 sim-lab `World` 中非帖子的那部分（帖子改由 worldView 实时读真站）。
 * 理由见计划：sceneHeat 数 sim-小时衰到 0 再积起，丢了不影响连贯（per-post birthSceneHeat 已落 sim_post_meta）。
 */

function hashSeed(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

export class WorldRuntime {
  /** 各场景当前热度（发帖/互动累加、随时间衰减）。注水话题热度倍率来源（Phase 3）。 */
  readonly sceneHeat = new Map<string, number>();

  /** 当前场景热度（出生即定 birthSceneHeat 用，发帖加热前捕获）。 */
  sceneHeatOf(scene: string | undefined): number {
    return scene ? (this.sceneHeat.get(scene) ?? 0) : 0;
  }

  bumpSceneHeat(scene: string, amount: number): void {
    this.sceneHeat.set(scene, (this.sceneHeat.get(scene) ?? 0) + amount);
  }

  /** 场景热度随时间衰减（每 tick 调）。 */
  decaySceneHeat(simMinutes: number, tuning: TuningService): void {
    const dec = req<{ decayPerMin: number }>(tuning, 'sceneHeat').decayPerMin * simMinutes;
    for (const [scene, h] of this.sceneHeat) {
      const next = h - dec;
      if (next <= 0) this.sceneHeat.delete(scene);
      else this.sceneHeat.set(scene, next);
    }
  }

  /** 为某 NPC 本 tick 取一个种子化 RNG（同 handle+tick 可复现）。 */
  rngFor(handle: string, tick: number): () => number {
    return seededRng((hashSeed(handle) ^ (tick * 0x9e3779b1)) >>> 0);
  }

  // ── 片段 novelty 账本（pools.noveltyWindowMs/noveltyPenalty 的真值源）──
  // 世界级"最近用过哪些片段"（按片段原文，模拟时间窗口）：窗口内用过的片段组装时降权，
  // 治全站短时间复读同一句式。内存态与 sceneHeat 同待遇——重启即弃，丢了不影响连贯。
  private fragUsedAtSim = new Map<string, number>();

  /** 记一批片段刚被用过（组装成文后调；顺手清窗口外旧账防无限膨胀）。 */
  noteFragmentsUsed(fragTexts: string[], simNow: number, windowMs: number): void {
    for (const t of fragTexts) this.fragUsedAtSim.set(t, simNow);
    if (this.fragUsedAtSim.size > 2000) {
      for (const [t, at] of this.fragUsedAtSim) if (at + windowMs < simNow) this.fragUsedAtSim.delete(t);
    }
  }

  /** 某片段原文在窗口内用过吗（assembler 的 recentlyUsed 闭包接这里）。 */
  fragmentUsedWithin(fragText: string, simNow: number, windowMs: number): boolean {
    const at = this.fragUsedAtSim.get(fragText);
    return at !== undefined && at + windowMs > simNow;
  }

  // ── 内容节奏护栏（设计 m5-llm-usage-budget.md §5）──
  // 两个按**真实时间**回填的令牌桶（顶层帖/回复与引用）：时钟倍率决定世界时间过多快，
  // 护栏决定作者屏幕上每真实小时冒多少条——20 倍速 ≠ 20 倍帖子。桶随世界会话重建即满。
  private paceBuckets: Record<'post' | 'reply', { tokens: number | null; lastMs: number }> = {
    post: { tokens: null, lastMs: 0 },
    reply: { tokens: null, lastMs: 0 },
  };
  private paceLogAt: Record<'post' | 'reply', number> = { post: 0, reply: 0 };
  /** 冒烟用时钟注入口（缺省真实时间）。 */
  paceNow: () => number = () => Date.now();

  /**
   * 按形态向护栏要一个发布名额。borrow=true（LLM 实时内容）时记账不拦——贵内容绝不白写，
   * 桶可透支，欠账由后续便宜内容偿还（长程总速率仍有界）。速率 0/负 = 不限（unlimited 档）。
   * lowPriority=true（source='pool' 免费模板内容）时桶内让位：余量须高于保留线
   * （pace.poolReserveFrac × 桶容量）才放行——桶紧张时名额留给已付调用费的库存/现写内容（清单 #14）。
   */
  paceAllow(kind: 'post' | 'reply', tuning: TuningService, borrow: boolean, lowPriority = false): boolean {
    const preset = req<string>(tuning, 'pace.preset');
    const presets = req<Record<string, { postsPerRealHour: number; repliesPerRealHour: number }>>(tuning, 'pace.presets');
    const rates = presets[preset] ?? presets['daily'];
    if (!rates) return true;
    const perHour = kind === 'post' ? rates.postsPerRealHour : rates.repliesPerRealHour;
    if (!perHour || perHour <= 0) return true; // 不限档
    const burstMinutes = req<number>(tuning, 'pace.burstMinutes');
    const cap = Math.max(1, (perHour * burstMinutes) / 60);
    const b = this.paceBuckets[kind];
    const now = this.paceNow();
    if (b.tokens === null) {
      b.tokens = cap;
      b.lastMs = now;
    }
    b.tokens = Math.min(cap, b.tokens + ((now - b.lastMs) * perHour) / 3_600_000);
    b.lastMs = now;
    const need = lowPriority ? 1 + cap * req<number>(tuning, 'pace.poolReserveFrac') : 1;
    if (b.tokens >= need || borrow) {
      b.tokens -= 1;
      return true;
    }
    if (now - this.paceLogAt[kind] > 60_000) {
      this.paceLogAt[kind] = now;
      const why = lowPriority && b.tokens >= 1
        ? '余量进保留区（留给已付费内容），模板内容让位'
        : `已空（档位 ${preset}，${perHour}/真实小时），便宜内容暂缓`;
      logger.info(`内容节奏护栏：${kind === 'post' ? '顶层帖' : '回复'}桶${why}——世界只是稀一点，不是坏了`);
    }
    return false;
  }
}
