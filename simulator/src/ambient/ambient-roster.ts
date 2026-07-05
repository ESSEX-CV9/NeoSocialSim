import fs from 'node:fs';
import path from 'node:path';
import type { ApiClient } from '../api-client.js';
import type { TuningService } from '../tuning/tuning-service.js';
import type { Poster } from '../systems/sm/commit.js';
import type { InventoryStance } from '@socialsim/shared';
import type { FactionRivals } from '../systems/sm/faction-rivals.js';
import type { TopicInfo } from '../systems/sm/topic-registry.js';
import type { AmbientEntry, AmbientRosterFile } from './types.js';
import { AmbientGenerator } from './ambient-generator.js';
import { loadIdentity } from './identity/word-banks.js';
import { assignAvatar } from './avatar.js';
import { req } from '../systems/sm/util.js';
import { logger } from '../logger.js';

/**
 * 纯氛围号名册：管一池"只有皮"的工具账号，供打包发布器/级联在状态机号不够时补位。
 *
 * 三条管理规则（设计见 devlog L5-3b）：
 *  ① 一条串同号至多一次——靠调用方传入的 threadUsed 名单排除；
 *  ② 发完过冷却才能再出现——按 lastUsedAtSim + tuning `ambient.reuseIntervalSimMin`；
 *  ③ 不许翻脸——发过哪边记 pro/anti，之后不发对立面（挺过 X 不许挺 X 的对家）。
 * 三条件凑不出合适老号 → 当场现造一个新号（白纸、无冷却、无矛盾），新造不卡太死。
 *
 * 账号持久（存社交站 + ambient-roster.json），token 每次切世界重登。绝不建 npc-state 行、不进 npc-profiles.json。
 */
export class AmbientRoster {
  private entries: AmbientEntry[] = [];
  private tokens = new Map<string, string>();
  private posters = new Map<string, Poster>();
  private generator: AmbientGenerator | null = null;
  /** 世界无指定内容语言时的回落（取自身份语法 defaultLanguage）。 */
  private defaultLanguage = 'zh';
  private dirty = false;

  constructor(
    private dataDir: string,
    private worldId: string,
    private api: ApiClient,
    private adminToken: string,
    private tuning: TuningService,
    private rivals: FactionRivals,
  ) {}

  /** 世界默认内容语言（身份语法 defaultLanguage）；无语言标记的库存/账号回落到它。 */
  getDefaultLanguage(): string {
    return this.defaultLanguage;
  }

  /** 读名册文件 + 逐号重登拿 token + 备好生成器。返回成功登录数。 */
  async loadAndLogin(): Promise<number> {
    this.entries = this.readRoster();
    const identity = loadIdentity(this.dataDir, this.worldId);
    this.defaultLanguage = identity.grammar.defaultLanguage;
    this.generator = new AmbientGenerator(this.api, this.adminToken, identity, this.entries.map((e) => e.handle));
    let ok = 0;
    for (const e of this.entries) {
      try {
        const login = await this.api.adminLoginAs(this.adminToken, Number(e.userId));
        this.tokens.set(e.userId, login.token);
        this.posters.set(e.userId, buildPoster(e, login.token));
        ok++;
      } catch (err) {
        logger.warn(`氛围号登录失败（id ${e.userId}，本轮跳过）：${String(err)}`);
      }
    }
    return ok;
  }

  /**
   * 领一个氛围号发这层。stance=本层立场，topic=所属话题（受众词供防翻脸判定），threadUsed=本串已用账号。
   * 挑"本串没用过 + 过冷却 + 立场不矛盾"里最久没用的；都不合格就现造。领到即记账（次数/时刻/立场），置脏。
   */
  async lease(topic: TopicInfo | undefined, stance: InventoryStance, threadUsed: Set<string>, simNow: number, rng: () => number, language?: string): Promise<Poster | null> {
    const factions = topic?.audience ?? [];
    const polarity = leanPolarity(stance);
    const reuseMs = req<number>(this.tuning, 'ambient.reuseIntervalSimMin') * 60_000;
    // 语言是入参（内容需要什么语言就发什么号）；缺省回落世界默认语言。老名册无语言字段的按默认语言对待。
    const lang = language ?? this.defaultLanguage;

    const eligible = this.entries
      .filter(
        (e) =>
          this.tokens.has(e.userId) &&
          (e.language ?? this.defaultLanguage) === lang &&
          !threadUsed.has(e.userId) &&
          (e.usedCount === 0 || e.lastUsedAtSim + reuseMs <= simNow) &&
          !conflicts(e, factions, polarity, this.rivals),
      )
      .sort((a, b) => a.lastUsedAtSim - b.lastUsedAtSim);

    let entry = eligible[0] ?? null;
    if (!entry) entry = await this.mintOne(rng, lang);
    if (!entry) return null;

    entry.usedCount += 1;
    entry.lastUsedAtSim = simNow;
    recordLean(entry, factions, polarity);
    this.dirty = true;
    return this.posters.get(entry.userId) ?? null;
  }

  /** 现造一个新号并登录 + 挂头像（失败回落默认头像不阻塞）。按目标语言造。成功登记进名册返回条目，否则 null。 */
  private async mintOne(rng: () => number, language: string): Promise<AmbientEntry | null> {
    if (!this.generator) return null;
    const skin = await this.generator.mint(rng, language);
    if (!skin) return null;
    let token: string;
    try {
      const login = await this.api.adminLoginAs(this.adminToken, Number(skin.userId));
      token = login.token;
    } catch (err) {
      logger.warn(`新氛围号登录失败（@${skin.handle}）：${String(err)}`);
      return null;
    }
    try {
      await assignAvatar(this.api, token, this.dataDir, rng, skin.language);
    } catch {
      /* 头像失败回落默认，无所谓 */
    }
    const entry: AmbientEntry = {
      userId: skin.userId,
      handle: skin.handle,
      displayName: skin.displayName,
      language: skin.language,
      style: skin.style,
      usedCount: 0,
      lastUsedAtSim: 0,
      pro: [],
      anti: [],
    };
    this.entries.push(entry);
    this.tokens.set(entry.userId, token);
    this.posters.set(entry.userId, buildPoster(entry, token));
    logger.info(`🆕 现造氛围号 @${entry.handle}（${entry.displayName}）`);
    return entry;
  }

  /** 名册有变动即落盘（打包发布器每 tick 末调）。 */
  persist(): void {
    if (!this.dirty) return;
    this.dirty = false;
    try {
      const dir = path.join(this.dataDir, 'worlds', this.worldId);
      fs.mkdirSync(dir, { recursive: true });
      const file: AmbientRosterFile = { entries: this.entries };
      fs.writeFileSync(path.join(dir, 'ambient-roster.json'), JSON.stringify(file, null, 2), 'utf-8');
    } catch (err) {
      logger.error(`氛围号名册落盘失败：${String(err)}`);
    }
  }

  size(): number {
    return this.entries.length;
  }

  private readRoster(): AmbientEntry[] {
    try {
      let text = fs.readFileSync(path.join(this.dataDir, 'worlds', this.worldId, 'ambient-roster.json'), 'utf-8');
      if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
      const parsed = JSON.parse(text) as AmbientRosterFile;
      return Array.isArray(parsed?.entries) ? parsed.entries : [];
    } catch {
      return [];
    }
  }
}

function buildPoster(entry: AmbientEntry, token: string): Poster {
  return {
    auth: { token },
    profile: { userId: entry.userId, handle: entry.handle, displayName: entry.displayName },
    activity: { state: 'ambient' },
  };
}

/** 立场对话题受众的倾向：明确表态才锁边（support=挺、attack/mock=踩），认真聊/中性不锁。 */
function leanPolarity(stance: InventoryStance): 'pro' | 'anti' | null {
  if (stance === 'support') return 'pro';
  if (stance === 'attack' || stance === 'mock') return 'anti';
  return null;
}

/** 这次表态会不会跟历史矛盾：挺某派系而曾踩过它或挺过它对家；踩某派系而曾挺过它。 */
function conflicts(entry: AmbientEntry, factions: string[], polarity: 'pro' | 'anti' | null, rivals: FactionRivals): boolean {
  if (!polarity) return false;
  for (const f of factions) {
    if (polarity === 'pro') {
      if (entry.anti.includes(f)) return true;
      for (const r of rivals[f] ?? []) if (entry.pro.includes(r)) return true;
    } else {
      if (entry.pro.includes(f)) return true;
    }
  }
  return false;
}

function recordLean(entry: AmbientEntry, factions: string[], polarity: 'pro' | 'anti' | null): void {
  if (!polarity) return;
  for (const f of factions) {
    if (polarity === 'pro' && !entry.pro.includes(f)) entry.pro.push(f);
    if (polarity === 'anti' && !entry.anti.includes(f)) entry.anti.push(f);
  }
}
