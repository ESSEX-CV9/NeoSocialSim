import type { InventoryStance, AmbientActivity } from '@socialsim/shared';
import type { Entity } from '../../ecs/types.js';
import type { TuningService } from '../../tuning/tuning-service.js';
import type { AmbientRoster } from '../../ambient/ambient-roster.js';
import type { AmbientEntry } from '../../ambient/types.js';
import type { FactionRivals } from './faction-rivals.js';
import { isRivalScene } from './faction-rivals.js';
import type { TopicInfo } from './topic-registry.js';
import { allowedStancesFor, pinFor, stancesForAccount, type TopicRelation } from './topic-registry.js';
import { req } from './util.js';

/**
 * 说话人名单（cast）组装（v2 有主生成，设计 m5-content-production.md §3.6）：
 * 批次生成前由引擎查表筛硬约束——圈子与话题受众有交集（立场门顺带得出各人允许立场）、
 * 语言对、不在冷却、活跃时段合理、低曝光优先；软判断（谁此刻会说什么、要不要跳过、要不要造新人）
 * 归批量调用里的 LLM。候选池 = pure_sim 状态机号（素描由档案现渲染）+ 人口册氛围号（自带素描）。
 * 纯 LLM / 半 LLM 永不进名单——它们的每个字实时生成。
 */

export interface CastMember {
  userId: string;
  handle: string;
  displayName: string;
  /** 一句话人设（sim=档案现渲染；ambient=册面 sketch，缺失时 needsSketch=true 由批量调用顺手补）。 */
  sketch?: string;
  /** 最近发言摘录（仅 ambient 有账本；sim 暂不喂）。 */
  history: string[];
  /** 该成员对本话题的允许立场（作者指定的看法优先，否则立场门推断：自家不骂/对家只踩/路人随意）。 */
  stances: readonly InventoryStance[];
  /** 作者指定的看法名（话题档案 pins；写手替这个人写时照此看法写）。 */
  viewpoint?: string;
  source: 'sim' | 'ambient';
  needsSketch: boolean;
}

/** 氛围号是白纸路人，立场按库存 stanceMix 权重抽（防翻脸由名册 pro/anti 兜）。 */
export function pickAmbientStance(tuning: TuningService, rng: () => number): InventoryStance {
  const mix = req<Record<string, number>>(tuning, 'inventory.stanceMix');
  const entries = Object.entries(mix) as Array<[InventoryStance, number]>;
  const total = entries.reduce((s, [, w]) => s + w, 0);
  let x = rng() * total;
  for (const [s, w] of entries) {
    x -= w;
    if (x <= 0) return s;
  }
  return 'neutral';
}

/** 活跃档在当下模拟时刻是否合理（窗口小时进 tuning `ambient.activityWindows`；to 可 >24 表跨夜）。 */
export function isActiveAt(activity: AmbientActivity | undefined, simNow: number, tuning: TuningService): boolean {
  if (!activity || activity === 'always') return true;
  const windows = req<Record<string, { from: number; to: number }>>(tuning, 'ambient.activityWindows');
  const w = windows[activity];
  if (!w) return true;
  const hour = new Date(simNow).getHours();
  return w.to > 24 ? hour >= w.from || hour < w.to - 24 : hour >= w.from && hour < w.to;
}

/** 人口册条目对话题的关系（立场账本 pro/anti 替代 sim 的 factions；白纸=路人）。 */
function ambientRelation(entry: AmbientEntry, audience: string[], rivals: FactionRivals): TopicRelation {
  if (audience.some((w) => entry.pro.includes(w))) return 'fan';
  if (audience.some((w) => entry.anti.includes(w) || isRivalScene(w, entry.pro, rivals))) return 'rival';
  return 'passerby';
}

/** pure_sim 档案渲染成一句话素描（内容层，随角色语言——当前按中文渲染，非中文世界后续按语言表扩）。 */
export function renderSimSketch(entity: Entity): string {
  const p = entity.profile;
  const parts: string[] = [];
  if (p.factions.length) parts.push(`${p.factions.join('、')}圈的`);
  const flavor = p.archetype === 'kol' ? '大号' : p.archetype === 'active' ? '话痨' : p.archetype === 'lurker' ? '潜水党' : '普通用户';
  parts.push(flavor);
  if (p.interests.length) parts.push(`，平时聊${p.interests.slice(0, 4).join('、')}`);
  return parts.join('');
}

/**
 * 给一个话题组说话人名单。audience 空 = 作者没写受众 = 谁都不能领（显式列举先例），返回空名单
 * （调用方跳过该批生成）；例外：作者在话题档案里指定了看法的账号点名即资格（受众词对不上也算）。
 * 被指定的账号优先排入；sim 号优先于人口册补位；不够 castSize 由人口册低曝光补满。
 */
export function buildCast(opts: {
  topic: TopicInfo;
  language: string;
  entities: Iterable<Entity>;
  roster: AmbientRoster;
  rivals: FactionRivals;
  tuning: TuningService;
  simNow: number;
  /**
   * 铺历史专用（清单 #30）：把被驱动的主角（纯 LLM / 半 LLM 号）也纳入名单——它们平时每字实时生成、
   * 不进补货名单，但铺历史要让它们在过去也有存在感（以话题说话的群像帖，正文由作者审核）。缺省 false，
   * 自动补货等其它调用方不受影响。 */
  includeDriven?: boolean;
  /** castSize 覆盖（铺历史一次可要更多人；缺省用 tuning inventory.castSize）。 */
  castSize?: number;
}): CastMember[] {
  const { topic, language, roster, rivals, tuning, simNow } = opts;
  const hasSpeakingPins = !!topic.dossier?.pins?.some((p) => p.viewpoint !== null);
  if (!topic.audience.length && !hasSpeakingPins) return [];
  const castSize = opts.castSize ?? req<number>(tuning, 'inventory.castSize');
  const pinnedSim: CastMember[] = [];
  const plainSim: CastMember[] = [];

  // 不提前截断：被指定的账号可能在迭代靠后，先收全、收尾按优先级统一裁到 castSize。
  for (const e of opts.entities) {
    // 缺省只收 pure_sim（补货是"预写群众内容"、不为实时生成的主角写）；铺历史开 includeDriven 把主角也纳入。
    if ((!opts.includeDriven && e.profile.drivingMode !== 'pure_sim') || !e.auth?.token) continue;
    if ((e.profile.language ?? language) !== language) continue;
    const r = stancesForAccount(topic, e.profile.handle, e.profile.factions, e.profile.interests, rivals);
    if (!r.stances.length) continue; // 指定不聊 / 推断无关：都不进名单
    (r.pinned ? pinnedSim : plainSim).push({
      userId: e.profile.userId,
      handle: e.profile.handle,
      displayName: e.profile.displayName,
      sketch: renderSimSketch(e),
      history: [],
      stances: r.stances,
      ...(r.viewpoint ? { viewpoint: r.viewpoint } : {}),
      source: 'sim',
      needsSketch: false,
    });
  }

  const pinnedAmb: CastMember[] = [];
  const plainAmb: CastMember[] = [];
  for (const entry of roster.listForCast(language, simNow, castSize * 2)) {
    if (!isActiveAt(entry.activity, simNow, tuning)) continue;
    const pin = pinFor(topic, entry.handle);
    if (pin === 'silent') continue;
    const stances = pin ? pin.stances : allowedStancesFor(ambientRelation(entry, topic.audience, rivals));
    if (!stances.length) continue;
    (pin ? pinnedAmb : plainAmb).push({
      userId: entry.userId,
      handle: entry.handle,
      displayName: entry.displayName,
      ...(entry.sketch ? { sketch: entry.sketch } : {}),
      history: entry.history ?? [],
      stances,
      ...(pin ? { viewpoint: pin.viewpoint } : {}),
      source: 'ambient',
      needsSketch: !entry.sketch,
    });
  }
  // 被指定的优先占位（sim 先于 ambient），超 castSize 从未指定的末尾裁。
  return [...pinnedSim, ...plainSim, ...pinnedAmb, ...plainAmb].slice(0, castSize);
}
