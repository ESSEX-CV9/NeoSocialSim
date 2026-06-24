import type { NpcProfile } from '@socialsim/shared';
import type { PostingArchetype } from '../engine/types';

/**
 * 沙盒演员表（10 人）。三摊：显卡圈 + AI 两大对立阵营（本地部署党 / 云端在线党）。
 * 每个被驱动账号自带 alignment（派生性格/腔调）+ egoSize（基础自信）+ 领域 + 偏好。
 * 撕逼主战场=本地AI↔在线AI；每边有好战号（点火）和温和号（围观/讲和）。
 * 真项目装回时 NPC 仍来自 npc-profiles.json，这里只是 lab 的固定阵容。
 */

export interface CastMember {
  profile: NpcProfile;
  displayName: string;
  /**
   * 发帖档位：决定该号发顶层帖的频率量级（互动频率不受此限）。
   * kol 高频博主 / active 活跃 / regular 普通（1–2 帖/天）/ lurker 潜水（几天一帖、主点赞）。
   */
  archetype: PostingArchetype;
  /**
   * 粉丝量（可选）：注水计数的主驱动。不填则按档位默认区间随机派；想精确控某号声量就显式写。
   * 模拟中会被赞/被友好回复动态涨粉。装回 simulator 时改取 world.db 真实关注数。
   */
  followers?: number;
}

/** 所有被驱动号都准用挑衅/贬低池（能不能说），实际撕不撕由立场+好战度+易燃度决定（会不会说）。 */
const COMBAT_AFF = { 挑衅: 0.8, 贬低: 0.8 };

export const CAST: CastMember[] = [
  // —— 显卡圈 ——
  {
    displayName: '显卡老哥',
    archetype: 'active',
    followers: 36000,
    profile: {
      userId: 1, handle: 'gpu_laoge', drivingMode: 'pure_sim', degradePolicy: 'degrade',
      alignment: { lawfulness: 65, morality: 30 }, personaOverrides: { egoSize: 68 },
      interests: ['显卡'], factions: ['科技', '显卡'], chronotype: 'balanced',
      poolAffinities: { 显卡: 1, 正常讨论: 1, 吹捧: 0.8, 灌水: 0.1, ...COMBAT_AFF },
    },
  },
  {
    displayName: '务实装机党',
    archetype: 'regular',
    profile: {
      userId: 2, handle: 'build_pragmatic', drivingMode: 'pure_sim', degradePolicy: 'degrade',
      alignment: { lawfulness: 45, morality: 25 }, personaOverrides: { egoSize: 46 },
      interests: ['显卡'], factions: ['科技', '显卡'], chronotype: 'early',
      poolAffinities: { 显卡: 0.9, 正常讨论: 1, 吹捧: 0.6, 灌水: 0.1, ...COMBAT_AFF },
    },
  },
  {
    displayName: '等等党',
    archetype: 'lurker',
    profile: {
      userId: 3, handle: 'dengdang_pai', drivingMode: 'pure_sim', degradePolicy: 'degrade',
      alignment: { lawfulness: -40, morality: -10 }, personaOverrides: { egoSize: 42 },
      interests: ['显卡'], factions: ['科技', '显卡'], chronotype: 'night',
      poolAffinities: { 显卡: 1, 正常讨论: 0.8, 吹捧: 0.3, 灌水: 0.2, ...COMBAT_AFF },
    },
  },
  // —— AI · 本地部署党 ——
  {
    displayName: 'AI炼丹师',
    archetype: 'active',
    profile: {
      userId: 4, handle: 'ai_alch', drivingMode: 'pure_sim', degradePolicy: 'degrade',
      alignment: { lawfulness: -45, morality: 5 }, personaOverrides: { egoSize: 58 },
      interests: ['本地AI'], factions: ['科技', '本地AI'], chronotype: 'night',
      poolAffinities: { 本地AI: 1, 正常讨论: 1, 吹捧: 0.8, 灌水: 0.1, ...COMBAT_AFF },
    },
  },
  {
    displayName: '开源信徒',
    archetype: 'regular',
    profile: {
      userId: 5, handle: 'opensrc_xt', drivingMode: 'pure_sim', degradePolicy: 'degrade',
      alignment: { lawfulness: -30, morality: -10 }, personaOverrides: { egoSize: 52 },
      interests: ['本地AI'], factions: ['科技', '本地AI'], chronotype: 'balanced',
      poolAffinities: { 本地AI: 1, 正常讨论: 0.8, 吹捧: 0.5, 灌水: 0.1, ...COMBAT_AFF },
    },
  },
  {
    displayName: '隐私党',
    archetype: 'regular',
    profile: {
      userId: 6, handle: 'privacy_first', drivingMode: 'pure_sim', degradePolicy: 'degrade',
      alignment: { lawfulness: 35, morality: 50 }, personaOverrides: { egoSize: 56 },
      interests: ['本地AI'], factions: ['科技', '本地AI'], chronotype: 'balanced',
      poolAffinities: { 本地AI: 1, 正常讨论: 1, 吹捧: 0.9, 灌水: 0.1, ...COMBAT_AFF },
    },
  },
  // —— AI · 云端在线党 ——
  {
    displayName: '给AI打工的',
    archetype: 'regular',
    profile: {
      userId: 7, handle: 'ai_worker', drivingMode: 'pure_sim', degradePolicy: 'degrade',
      alignment: { lawfulness: -55, morality: -35 }, personaOverrides: { egoSize: 33 },
      interests: ['在线AI'], factions: ['科技', '在线AI'], chronotype: 'balanced',
      poolAffinities: { 在线AI: 1, 正常讨论: 1, 吹捧: 0.8, 灌水: 0.1, ...COMBAT_AFF },
    },
  },
  {
    displayName: '云端真香',
    archetype: 'active',
    profile: {
      userId: 8, handle: 'cloud_xiang', drivingMode: 'pure_sim', degradePolicy: 'degrade',
      alignment: { lawfulness: -50, morality: -25 }, personaOverrides: { egoSize: 40 },
      interests: ['在线AI'], factions: ['科技', '在线AI'], chronotype: 'night',
      poolAffinities: { 在线AI: 1, 正常讨论: 0.8, 吹捧: 0.6, 灌水: 0.1, ...COMBAT_AFF },
    },
  },
  {
    displayName: 'AI产品汪',
    archetype: 'active',
    profile: {
      userId: 9, handle: 'ai_pm', drivingMode: 'pure_sim', degradePolicy: 'degrade',
      alignment: { lawfulness: 50, morality: 40 }, personaOverrides: { egoSize: 60 },
      interests: ['在线AI'], factions: ['科技', '在线AI'], chronotype: 'balanced',
      poolAffinities: { 在线AI: 1, 正常讨论: 1, 吹捧: 0.8, 灌水: 0.1, ...COMBAT_AFF },
    },
  },
  // —— 跨圈热情博主 ——
  {
    // 核心号：half_llm——状态机决定行为（何时发/回谁/什么 intent），LLM 只把那条内容写好；
    // 互动（赞）仍由引擎产出；LLM 失败降级回确定性兜底文本（degrade）。
    displayName: '数码区up',
    archetype: 'kol',
    followers: 480000,
    profile: {
      userId: 10, handle: 'digi_up', drivingMode: 'half_llm', degradePolicy: 'degrade',
      alignment: { lawfulness: 20, morality: 65 }, personaOverrides: { egoSize: 64 },
      interests: ['显卡', '本地AI', '在线AI'], factions: ['科技', '显卡', '本地AI', '在线AI'],
      chronotype: 'balanced',
      poolAffinities: { 显卡: 0.6, 本地AI: 0.6, 在线AI: 0.6, 正常讨论: 1, 吹捧: 0.7, 灌水: 0.1, ...COMBAT_AFF },
    },
  },
];

/**
 * 派系对立表（世界数据，非 tuning）：哪些 faction 互为对家。决定「谁的帖戳到谁」。
 * 当前 AI 党争：本地部署党 ↔ 云端在线党。显卡/科技为中立、无对家。（原神/鸣潮留作旧用例。）
 */
export const FACTION_RIVALS: Record<string, string[]> = {
  本地AI: ['在线AI'],
  在线AI: ['本地AI'],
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
