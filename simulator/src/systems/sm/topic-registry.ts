import fs from 'node:fs';
import path from 'node:path';
import type { EvergreenTopicsFile, InventoryStance } from '@socialsim/shared';
import { INVENTORY_STANCES } from '@socialsim/shared';
import type { ApiClient } from '../../api-client.js';
import type { TuningService } from '../../tuning/tuning-service.js';
import { isRivalScene, type FactionRivals } from './faction-rivals.js';
import { req } from './util.js';
import { logger } from '../../logger.js';

/**
 * 话题注册表（L5-3，设计 m5-content-production.md §3 + 口径定案「显式受众字段」）：
 * 库存的话题名（"出cos日常"）与账号的兴趣词（"coser"）是两套词汇，本表是二者之间唯一的桥——
 * 话题名 → 受众词（audience，与 factions/interests 同一套词汇）。三个消费方：
 *  ① 领取资格（inventory-content-source：账号兴趣与受众词有交集才可领该话题顶层帖）；
 *  ② 立场门（自家不骂 / 对家只踩 / 路人随意）；
 *  ③ 相关性（intent.relevance：库存帖的 scene=话题名，经受众词对上兴趣，否则没人刷得到它）。
 *
 * 两源：长青 = 世界文件 evergreen-topics.json 的 audience 字段；活跃 = world.db topics 表的 tags 列。
 * 受众缺省/空 = 谁都不能领（同 Pool.allowedModes 先例：显式列举，不靠规则推断）。
 * 刷新按真实时间节流（复用 inventory.checkIntervalRealMs）；活跃源拉取失败保留上次快照。
 */

export interface TopicInfo {
  name: string;
  audience: string[];
  /** 参考关键词 / 常见说法（长青 = def.keywords，活跃 = tags）：供 LLM 帖打话题标记时的文本信号匹配。 */
  keywords: string[];
  lifespan: 'evergreen' | 'topical';
  /** 话题热度 0..1（活跃 = world.db topics.heat；长青 = tuning attention.evergreenHeat）：注意力判档输入之一。 */
  heat: number;
  /** 话题阶段（活跃 = world.db topics.stage：emerging/peak/retired；长青无）。 */
  stage?: string;
  /** 活跃话题来源（world.db topics 表 id）；长青无。 */
  sourceTopicId?: number;
}

export class TopicRegistry {
  private byName = new Map<string, TopicInfo>();
  private lastRefreshRealMs = 0;
  private refreshing = false;

  constructor(
    private dataDir: string,
    private api: ApiClient,
    private adminToken: string,
    private tuning: TuningService,
  ) {}

  get(name: string | undefined): TopicInfo | undefined {
    return name === undefined ? undefined : this.byName.get(name);
  }

  all(): TopicInfo[] {
    return [...this.byName.values()];
  }

  /** 每 tick 调一次；内部按真实时间节流，脱钩刷新不阻塞 tick。 */
  maybeRefresh(): void {
    const interval = req<number>(this.tuning, 'inventory.checkIntervalRealMs');
    const now = Date.now();
    if (this.refreshing || now - this.lastRefreshRealMs < interval) return;
    this.lastRefreshRealMs = now;
    this.refreshing = true;
    void this.refresh().finally(() => {
      this.refreshing = false;
    });
  }

  /** 全量重建快照（冒烟 / 首建可直接 await）。 */
  async refresh(): Promise<void> {
    const worldId = this.tuning.worldId;
    if (!worldId) return;
    // 长青话题的默认热度（暖档→氛围号发长青帖=mid，见 attention.classifyTier）。
    const evergreenHeat = this.tuning.get<number>('attention.evergreenHeat') ?? 0.5;
    const next = new Map<string, TopicInfo>();
    try {
      let text = fs.readFileSync(path.join(this.dataDir, 'worlds', worldId, 'evergreen-topics.json'), 'utf-8');
      if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
      const parsed = JSON.parse(text) as EvergreenTopicsFile;
      for (const [name, def] of Object.entries(parsed ?? {})) {
        next.set(name, {
          name,
          audience: Array.isArray(def.audience) ? def.audience : [],
          keywords: Array.isArray(def.keywords) ? def.keywords : [],
          lifespan: 'evergreen',
          heat: evergreenHeat,
        });
      }
    } catch {
      /* 无文件 = 该世界不用长青话题 */
    }
    try {
      const r = await this.api.getActiveTopics(this.adminToken);
      for (const t of (r.topics ?? []) as Array<{ id: number; title: string; tags?: string[]; heat?: number; stage?: string }>) {
        const tags = Array.isArray(t.tags) ? t.tags : [];
        next.set(t.title, {
          name: t.title,
          audience: tags,
          keywords: tags,
          lifespan: 'topical',
          heat: typeof t.heat === 'number' ? t.heat : evergreenHeat,
          ...(t.stage !== undefined ? { stage: t.stage } : {}),
          sourceTopicId: t.id,
        });
      }
    } catch (err) {
      // 拉取失败：保留上次快照里的活跃条目，不让消费端瞬间失明
      for (const t of this.byName.values()) {
        if (t.lifespan === 'topical' && !next.has(t.name)) next.set(t.name, t);
      }
      logger.warn(`话题注册表：活跃话题拉取失败（沿用上次快照）：${String(err)}`);
    }
    this.byName = next;
  }
}

/** 账号与话题的关系：自家圈子 / 对家 / 路人兴趣 / 无关。fan 优先（受众同时含自家与对家的作者笔误按自家算）。 */
export type TopicRelation = 'fan' | 'rival' | 'passerby' | 'none';

export function topicRelationOf(topic: TopicInfo, factions: string[], interests: string[], rivals: FactionRivals): TopicRelation {
  if (topic.audience.some((w) => factions.includes(w))) return 'fan';
  if (topic.audience.some((w) => isRivalScene(w, factions, rivals))) return 'rival';
  if (topic.audience.some((w) => interests.includes(w))) return 'passerby';
  return 'none';
}

/**
 * 立场门（设计 m5-content-production.md §4：立场与账号人设必须相容——原神黑帖不得由原神粉号发出）：
 * 自家不骂自家、对家只来踩、路人随意、无关不发。
 */
export function allowedStancesFor(rel: TopicRelation): readonly InventoryStance[] {
  switch (rel) {
    case 'fan':
      return ['support', 'earnest', 'neutral'];
    case 'rival':
      return ['attack', 'mock'];
    case 'passerby':
      return INVENTORY_STANCES;
    default:
      return [];
  }
}

/**
 * 给一条 LLM 实时顶层帖挑一个话题标记（v2 收紧口径，devlog 2026-07-09 小修①）。
 * RP 是自由文本生成（不让她填话题表单，保纯 LLM 自主），故话题由引擎在产出后就近判定：
 *  ① 文本里出现某个"自己会聊的话题"（fan/passerby）的名字/关键词 → 按信号最强的挑；
 *    **受众词不算文本信号**——"coser"这类人群词在任何帖里都常见，拿它当信号会把撕逼帖
 *    标成晒图话题（tide 实证：#102 撕逼评论帖被标「糖水人像出片」）；
 *    平手按话题热度高者优先（正在烧的事更可能是这帖在聊的事）。
 *  ② 无文本信号 → 落到作者的主场（fan）话题（账号的帖默认关于它的圈子；无 fan 话题则不打标）。
 * 不打标（返回 undefined）= 这帖不明确属于任何注册话题，级联回复不挂靠（正确，不硬凑）。
 */
export function pickPostTopic(reg: TopicRegistry, factions: string[], interests: string[], rivals: FactionRivals, text: string): string | undefined {
  const hay = text.toLowerCase();
  let bestSignal: { name: string; hits: number; heat: number } | undefined;
  let firstFan: string | undefined;
  for (const topic of reg.all()) {
    const rel = topicRelationOf(topic, factions, interests, rivals);
    if (rel !== 'fan' && rel !== 'passerby') continue; // 只标"自己会聊的"（对家/无关不标）
    // 信号 = 话题名 + 内容关键词。受众词（audience）不进信号集——它是"谁在聊"不是"聊什么"。
    // 活跃话题 tags 兼两职（audience=keywords），内容词请作者补进 tags（devlog 2026-07-09 配套数据修）。
    const signals = new Set([topic.name, ...topic.keywords]);
    let hits = 0;
    for (const s of signals) if (s && hay.includes(s.toLowerCase())) hits++;
    if (hits > 0) {
      const better = !bestSignal || hits > bestSignal.hits || (hits === bestSignal.hits && topic.heat > bestSignal.heat);
      if (better) bestSignal = { name: topic.name, hits, heat: topic.heat };
    }
    if (rel === 'fan' && firstFan === undefined) firstFan = topic.name;
  }
  return bestSignal?.name ?? firstFan;
}
