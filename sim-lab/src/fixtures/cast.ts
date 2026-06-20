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
    displayName: '显卡老哥',
    profile: {
      userId: 1,
      handle: 'gpu_laoge',
      drivingMode: 'pure_sim',
      degradePolicy: 'degrade',
      alignment: { lawfulness: 65, morality: 30 },
      personaOverrides: { egoSize: 68 },
      interests: ['显卡'],
      factions: ['科技', '显卡'],
      chronotype: 'balanced',
      poolAffinities: { 显卡: 1, 正常讨论: 1, 吹捧: 0.8, 灌水: 0.1 },
    },
  },
  {
    displayName: 'AI炼丹师',
    profile: {
      userId: 2,
      handle: 'ai_alch',
      drivingMode: 'pure_sim',
      degradePolicy: 'degrade',
      alignment: { lawfulness: -45, morality: 5 },
      personaOverrides: { egoSize: 58 },
      interests: ['本地AI'],
      factions: ['科技', '本地AI'],
      chronotype: 'night',
      poolAffinities: { 本地AI: 1, 正常讨论: 1, 吹捧: 0.8, 灌水: 0.1 },
    },
  },
  {
    displayName: '数码区up',
    profile: {
      userId: 3,
      handle: 'digi_up',
      drivingMode: 'pure_sim',
      degradePolicy: 'degrade',
      alignment: { lawfulness: 20, morality: 65 },
      personaOverrides: { egoSize: 64 },
      interests: ['显卡', '本地AI', '在线AI'],
      factions: ['科技', '显卡', '本地AI', '在线AI'],
      chronotype: 'balanced',
      poolAffinities: { 显卡: 0.6, 本地AI: 0.6, 在线AI: 0.6, 正常讨论: 1, 吹捧: 0.7, 灌水: 0.1 },
    },
  },
  {
    displayName: '务实装机党',
    profile: {
      userId: 4,
      handle: 'build_pragmatic',
      drivingMode: 'pure_sim',
      degradePolicy: 'degrade',
      alignment: { lawfulness: 45, morality: 25 },
      personaOverrides: { egoSize: 46 },
      interests: ['显卡'],
      factions: ['科技', '显卡'],
      chronotype: 'early',
      poolAffinities: { 显卡: 0.9, 正常讨论: 1, 吹捧: 0.6, 灌水: 0.1 },
    },
  },
  {
    displayName: '给AI打工的',
    profile: {
      userId: 5,
      handle: 'ai_worker',
      drivingMode: 'pure_sim',
      degradePolicy: 'degrade',
      alignment: { lawfulness: -55, morality: -35 },
      personaOverrides: { egoSize: 33 },
      interests: ['在线AI'],
      factions: ['科技', '在线AI'],
      chronotype: 'balanced',
      poolAffinities: { 在线AI: 1, 正常讨论: 1, 吹捧: 0.8, 灌水: 0.1 },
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
