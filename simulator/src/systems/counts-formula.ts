import { SIM_MS_PER_MINUTE } from './sm/util.js';
import { seededRng } from '../content-pool/assembler.js';

/**
 * 计数注水公式（照搬 sim-lab `engine/systems/counts-system.ts`）。
 *
 * 现实里一条帖几百上千个赞，背后是海量不会一一建号的沉默路人。显示的赞/转/浏览数
 * = 注水（纯数字、无点赞者、不进关系/情绪）+ 真实互动。点赞者列表只列真实那几个——
 * 与真实平台"计数对不上点赞者列表"一致。**只给顶层帖注水，回复只显示真实数。**
 *
 * 按账号情况算、不手填热度：
 *   曝光 = 粉丝盘子 × 触达率 × 话题热度倍率 × 互动速度倍率 × 抖动 × 饱和曲线(帖龄)
 *   赞注入 = 曝光 × 点赞率 ；转注入 = 曝光 × 转发率
 * 粉丝是主驱动（账号盘子越大天然越高、路人号天然低），话题热度让蹭热点的帖破圈，
 * 互动速度是算法加推（真实赞/回复涨得快→更多曝光）。按帖龄算 → 注入老帖自动显示高位。
 *
 * 返回的是**该显示的注入目标（累计）**，只随时间/真实互动单调增长；写回端与"已注入"求
 * 正增量、经增量接口收敛（幂等）。真实赞已在真站 like_count 里，故此处赞只算注入部分。
 */

export interface CountsFormulaTuning {
  reachCap: number;
  jitterFrac: number;
  topicHeatWeight: number;
  velPerLike: number;
  velPerReply: number;
  /** 互动速度倍率上限（算法加推的天花板）：真实平台的破圈加推有上限，且此上限从机制上封住
   *  「注入被误当真实互动 → 倍率暴涨 → 注更多 → 指数跑飞」的自我放大反馈。真实赞几百 → 倍率约 10，
   *  故上限给到十几即可、不误伤真热帖。 */
  velMultCap: number;
  likeRate: number;
  repostRate: number;
  viewGrowthPerMin: number;
}

export interface CountsInput {
  /** 账号粉丝盘子（真实 + 合成，公式主驱动）。 */
  followers: number;
  /** 出生时所在场景热度（发帖时定死，不随话题冷却回落）。 */
  birthSceneHeat: number;
  /** 当前真实赞数（算法加推项 + 与注入赞并存于真站）。 */
  realLikes: number;
  /** 当前真实回复数（算法加推项）。 */
  realReplies: number;
  /** 帖龄（模拟毫秒）。 */
  ageSimMs: number;
  /** 帖 id（per-post 确定性抖动种子）。 */
  postId: string;
}

/** 注入目标（累计已注入应达到的量）。 */
export interface InflatedTarget {
  views: number;
  likes: number;
  reposts: number;
}

/** 字符串 → 32 位种子（注水抖动 / 粉丝播种用，确定性）。 */
export function hashSeed(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

/** 一条顶层帖当前该显示的注入量（浏览/赞/转），随粉丝盘子、话题热度、真实互动、帖龄增长。 */
export function inflatedTarget(input: CountsInput, c: CountsFormulaTuning): InflatedTarget {
  // 账号盘子：粉丝 × 触达率（满饱和时大致能触达的曝光基数）。
  const reach = input.followers * c.reachCap;
  // 话题热度倍率：发帖时该场景越热越破圈（出生即定，故曝光只增不减、不随话题冷却回落）。
  const topicMult = 1 + input.birthSceneHeat * c.topicHeatWeight;
  // 互动速度倍率：真实赞/回复多→算法加推（被顶上去后路人也来）。封顶（velMultCap）——真实平台加推有上限，
  // 也从机制上杜绝「注入被误当真实互动→倍率暴涨→注更多→指数跑飞」（曾因多模拟器并发注水种下漂移而爆到万亿）。
  const velMult = Math.min(c.velMultCap, 1 + input.realLikes * c.velPerLike + input.realReplies * c.velPerReply);
  // per-post 确定性抖动（运气成分）。
  const jitter = 1 + (seededRng(hashSeed(input.postId))() * 2 - 1) * c.jitterFrac;
  // 随时间慢慢涨（先快后慢到顶封平）。
  const ageMin = Math.max(0, input.ageSimMs / SIM_MS_PER_MINUTE);
  const sat = 1 - Math.exp(-c.viewGrowthPerMin * ageMin);

  const views = Math.round(reach * topicMult * velMult * jitter * sat);
  return {
    views,
    likes: Math.round(views * c.likeRate), // 只算注入部分，真实赞已在 like_count 里
    reposts: Math.round(views * c.repostRate),
  };
}
