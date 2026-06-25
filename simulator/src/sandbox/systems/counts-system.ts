import { get } from '../tuning.js';
import { SIM_MS_PER_MINUTE, hashSeed } from '../util.js';
import { seededRng } from '../../content-pool/assembler.js';
import type { SandboxPost, NpcRuntime } from '../types.js';

/**
 * 计数注水（「沉默的赞」）：现实里一条帖几百上千个赞，背后是海量我们不会一一建号的路人。
 * 显示赞/转/浏览数 = 注水基数（纯数字、无点赞者、不进关系/情绪）+ 真实互动数。
 * 点赞者列表只列真实的那几个——与真实平台「计数对不上点赞者列表」一致。
 * 对应 docs/m5-design.md「计数注水」。死帖判定仍只看真实互动，注水不算「有人理」。
 *
 * 曝光(帖龄) = 粉丝 × 触达率 × 话题热度倍率 × 互动速度倍率 × 抖动 × 饱和曲线(帖龄)
 * 赞 = 曝光 × 点赞率 + 真实赞 ；转 = 曝光 × 转发率
 */

export interface DisplayCounts {
  likes: number;
  reposts: number;
  views: number;
}

interface CountsTuning {
  reachCap: number;
  jitterFrac: number;
  topicHeatWeight: number;
  velPerLike: number;
  velPerReply: number;
  likeRate: number;
  repostRate: number;
  viewGrowthPerMin: number;
}

/**
 * 一条帖当前显示的赞/转/浏览数（注水 + 真实）。
 * 顶层帖才注水；回复只显示真实赞（沉默的赞主要给顶层帖，回复区热度本就低）。
 */
export function displayedCounts(post: SandboxPost, author: NpcRuntime | undefined, simTime: number): DisplayCounts {
  const realLikes = post.likedBy.size;
  const realReplies = post.replyIds.length;
  if (post.shape !== 'standalone') {
    return { likes: realLikes, reposts: 0, views: 0 };
  }

  const c = get<CountsTuning>('counts');
  const followers = author?.followers ?? 0;
  // 账号盘子：粉丝 × 触达率（满饱和时大致能触达的曝光基数）。
  const reach = followers * c.reachCap;
  // 话题热度倍率：发帖时该场景越热越破圈（出生即定，故曝光只增不减、不随话题冷却回落）。
  const topicMult = 1 + (post.birthSceneHeat ?? 0) * c.topicHeatWeight;
  // 互动速度倍率：真实赞/回复多→算法加推（被顶上去后路人也来）。
  const velMult = 1 + realLikes * c.velPerLike + realReplies * c.velPerReply;
  // per-post 确定性抖动（运气成分）。
  const jitter = 1 + (seededRng(hashSeed(post.id))() * 2 - 1) * c.jitterFrac;
  // 随时间慢慢涨（先快后慢到顶封平）。
  const ageMin = Math.max(0, (simTime - post.createdAt) / SIM_MS_PER_MINUTE);
  const sat = 1 - Math.exp(-c.viewGrowthPerMin * ageMin);

  const views = Math.round(reach * topicMult * velMult * jitter * sat);
  return {
    views,
    likes: Math.round(views * c.likeRate) + realLikes,
    reposts: Math.round(views * c.repostRate),
  };
}
