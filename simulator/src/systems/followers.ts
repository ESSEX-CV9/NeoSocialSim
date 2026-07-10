import type { Entity } from '../ecs/types.js';
import type { TuningService } from '../tuning/tuning-service.js';
import type { PostingArchetype } from '../state/inner-state.js';
import { req } from './sm/util.js';
import { seededRng } from '../content-pool/assembler.js';
import { hashSeed } from './counts-formula.js';

/**
 * 合成粉丝（"账号盘子"）：灌水公式的主驱动。真站粉丝数是真实关注边计数，新世界里接近 0；
 * 给驱动账号播一个符合档位的内部盘子（KOL 大、潜水号小），写回端把它推成主页显示的注入粉丝数。
 * 移植自 sim-lab `engine/world.ts` defaultFollowers + `engine/systems/reply-system.ts` gainFollowers。
 */

/** 按档位确定性播种粉丝盘子（仅当从未播种过 = 现值 0 时调用；已持久化的增长值不覆盖）。 */
export function seedSyntheticFollowers(entity: Entity, tuning: TuningService): void {
  const ranges = req<Record<PostingArchetype, [number, number]>>(tuning, 'counts.followerDefaults');
  const [min, max] = ranges[entity.profile.archetype] ?? ranges.regular;
  const r = seededRng(hashSeed(`${entity.profile.handle}#followers`))();
  entity.flags.syntheticFollowers = Math.round(min + r * (max - min));
}

/** 动态涨粉：驱动账号被真实赞 / 被友好回复 / 被转发时盘子小幅上涨（粉丝量在模拟中是活的，不只是静态盘子）。 */
export function gainFollowers(entity: Entity, kind: 'like' | 'friendlyReply' | 'repost', tuning: TuningService): void {
  const g = req<{ perLike: number; perFriendlyReply: number; perRepost: number }>(tuning, 'counts.followerGain');
  entity.flags.syntheticFollowers += kind === 'like' ? g.perLike : kind === 'repost' ? g.perRepost : g.perFriendlyReply;
}
