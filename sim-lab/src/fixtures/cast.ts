import type { NpcProfile } from '@socialsim/shared';

/**
 * 沙盒演员表。前三个是 demo 世界 npc-profiles 的原样照搬（林辰/悠悠/丸子），
 * 后两个是为「保证撕逼能发生」补的好战党派号（一边一个），让原神↔鸣潮对立有充分火药。
 * 真项目装回时 NPC 仍来自 npc-profiles.json，这里只是 lab 的固定阵容。
 */

export interface CastMember {
  profile: NpcProfile;
  displayName: string;
}

export const CAST: CastMember[] = [
  {
    displayName: '林辰',
    profile: {
      userId: 1,
      handle: 'linchen_ph',
      drivingMode: 'pure_sim',
      degradePolicy: 'degrade',
      alignment: { lawfulness: 40, morality: 50 },
      interests: ['原神'],
      factions: ['原神', '二游玩家', '米哈游'],
      chronotype: 'balanced',
      poolAffinities: { 原神: 1, 鸣潮: 0, 明日方舟: 0, 灌水: 0.3, 正常讨论: 1, 吹捧: 1, 贬低: 0, 挑衅: 0 },
    },
  },
  {
    displayName: '悠悠',
    profile: {
      userId: 2,
      handle: 'yoyo_eats',
      drivingMode: 'pure_sim',
      degradePolicy: 'degrade',
      alignment: { lawfulness: 10, morality: 40 },
      interests: ['美食', '日常'],
      factions: ['美食'],
      chronotype: 'early',
      poolAffinities: { 灌水: 1, 原神: 0, 鸣潮: 0, 明日方舟: 0 },
    },
  },
  {
    displayName: '丸子',
    profile: {
      userId: 3,
      handle: 'techmaru',
      drivingMode: 'pure_sim',
      degradePolicy: 'degrade',
      alignment: { lawfulness: -50, morality: -20 },
      interests: ['鸣潮'],
      factions: ['鸣潮', '二游玩家', '库洛'],
      chronotype: 'night',
      poolAffinities: { 鸣潮: 1, 原神: 0, 明日方舟: 0, 灌水: 0.2, 挑衅: 1, 贬低: 0.6, 正常讨论: 0.4, 吹捧: 0.3 },
    },
  },
  {
    displayName: '原批战神',
    profile: {
      userId: 4,
      handle: 'ys_zhanshen',
      drivingMode: 'pure_sim',
      degradePolicy: 'degrade',
      alignment: { lawfulness: -30, morality: -45 },
      interests: ['原神'],
      factions: ['原神', '二游玩家', '米哈游'],
      chronotype: 'night',
      poolAffinities: { 原神: 1, 鸣潮: 0, 明日方舟: 0, 灌水: 0.2, 挑衅: 1, 贬低: 0.8, 正常讨论: 0.3, 吹捧: 0.4 },
    },
  },
  {
    displayName: '鸣潮老哥',
    profile: {
      userId: 5,
      handle: 'mc_laoge',
      drivingMode: 'pure_sim',
      degradePolicy: 'degrade',
      alignment: { lawfulness: -40, morality: -40 },
      interests: ['鸣潮'],
      factions: ['鸣潮', '二游玩家', '库洛'],
      chronotype: 'balanced',
      poolAffinities: { 鸣潮: 1, 原神: 0, 明日方舟: 0, 灌水: 0.2, 挑衅: 1, 贬低: 0.8, 正常讨论: 0.3, 吹捧: 0.4 },
    },
  },
];

/**
 * 派系对立表（世界数据，非 tuning）：哪些 faction 互为对家。决定「谁的帖戳到谁」。
 * 美食等中立 faction 不入表（无对家）。
 */
export const FACTION_RIVALS: Record<string, string[]> = {
  原神: ['鸣潮', '明日方舟'],
  鸣潮: ['原神', '明日方舟'],
  明日方舟: ['原神', '鸣潮'],
};

/** s 的某个 faction 是否与 factions 里任一互为对家。 */
export function isRivalScene(scene: string | undefined, factions: string[]): boolean {
  if (!scene) return false;
  for (const f of factions) {
    if (FACTION_RIVALS[f]?.includes(scene)) return true;
  }
  return false;
}

/** factions 是否含 scene（同阵营）。 */
export function isSameScene(scene: string | undefined, factions: string[]): boolean {
  return scene !== undefined && factions.includes(scene);
}
