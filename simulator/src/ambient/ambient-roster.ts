import fs from 'node:fs';
import path from 'node:path';
import type { ApiClient } from '../api-client.js';
import type { TuningService } from '../tuning/tuning-service.js';
import type { Poster } from '../systems/sm/commit.js';
import type {
  AmbientAnchorsFile,
  AmbientEntryUpdateRequest,
  AmbientEntryView,
  AmbientPremintRequest,
  AmbientPremintResponse,
  AmbientSyncAnchorsResponse,
  InventoryStance,
} from '@socialsim/shared';
import { HANDLE_REGEX, looksLikeBotHandle } from '@socialsim/shared';
import type { FactionRivals } from '../systems/sm/faction-rivals.js';
import type { TopicInfo } from '../systems/sm/topic-registry.js';
import type { AmbientEntry, AmbientRosterFile } from './types.js';
import { AmbientGenerator } from './ambient-generator.js';
import { loadIdentity } from './identity/word-banks.js';
import type { WordBanks } from './identity/types.js';
import { drawFromLists, loadNameLists, remainingIn } from './name-lists.js';
import type { AmbientNameListsFile } from '@socialsim/shared';
import { assignAvatar } from './avatar.js';
import { req } from '../systems/sm/util.js';
import { logger } from '../logger.js';

/**
 * 氛围人口册（docs/m5-ambient-population.md）：管驱动账号之外的两层人口——
 * 锚点氛围号（作者 ambient-anchors.json 声明的常驻面孔，开世界/同步时实体化入册）与长尾氛围号（生成的路人）。
 * 长尾现造有两条货源（docs/m5-ambient-name-lists.md）：氛围号名单（作者声明的有限名字表，抽走不放回、
 * 产出带素描与派系）优先，无名单/名单抽干开了回落开关才走身份语法随机拼装。
 *
 * 防"总是这几张脸"规则（设计 §三）：
 *  ① 一条串同号至多一次——靠调用方传入的 threadUsed 名单排除；
 *  ② 冷却——lastUsedAtSim + tuning `ambient.reuseIntervalSimMin`（锚点该常出现，用单独放宽的 anchorReuseIntervalSimMin）；
 *  ③ 防翻脸——发过哪边记 pro/anti，之后不发对立面；
 *  ④ 低曝光优先——挑人按 usedCount 升序（次键 lastUsedAtSim 升序），近期露过脸的排后；
 *  ⑤ 持续扩张——三条件凑不出合适老号 → 现造一个新号（白纸、无冷却、无矛盾）。
 * 露脸记账（设计 §五）：每次发布回写 usedCount/lastUsedAtSim + history 追加正文摘录（滚动封顶），
 * 下次该号进说话人名单时喂回提示词，口吻越攒越连贯。
 *
 * 账号持久（存社交站 + ambient-roster.json，模拟器单写；编辑器改条目走控制口），token 每次切世界重登。
 * 绝不建 npc-state 行、不进 npc-profiles.json。
 */
export class AmbientRoster {
  private entries: AmbientEntry[] = [];
  private tokens = new Map<string, string>();
  private posters = new Map<string, Poster>();
  private generator: AmbientGenerator | null = null;
  /** 世界无指定内容语言时的回落（取自身份语法 defaultLanguage）。 */
  private defaultLanguage = 'zh';
  /** 已占用 handle 集（名单抽取与语法生成器共享，两条货源互不撞名）。 */
  private taken = new Set<string>();
  /** 身份词库（名单 handle 模板的 {num}/{alpha} 尾用）。 */
  private identityBanks: WordBanks = {};
  /** 氛围号名单消耗账本（名单 id → 已抽走的名字英文拼法小写；随名册落盘，重启不重抽）。 */
  private listConsumed: Record<string, string[]> = {};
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

  /** 读名册文件 + 按锚点声明同步 + 逐号重登拿 token + 备好生成器。返回成功登录数。 */
  async loadAndLogin(): Promise<number> {
    const roster = this.readRoster();
    this.entries = roster.entries;
    this.listConsumed = roster.listConsumed;
    const identity = loadIdentity(this.dataDir, this.worldId);
    this.defaultLanguage = identity.grammar.defaultLanguage;
    this.identityBanks = identity.banks;
    this.taken = new Set(this.entries.map((e) => e.handle.toLowerCase()));
    this.generator = new AmbientGenerator(this.api, this.adminToken, identity, this.taken);
    await this.syncAnchorsInternal(false); // 锚点声明先入册（新锚点在下面统一登录）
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
    this.persist();
    return ok;
  }

  /**
   * 按 ambient-anchors.json 同步锚点层（控制口供编辑器存盘后立即生效）：
   * 新声明 → 建号 + 挂头像 + 登录 + 入册 anchor=true；已有条目（按 handle 对上）→ 回灌 sketch/activity/language。
   * 声明文件是作者配置（编辑器直写文件）；名册是运行数据（本方法是它唯一的锚点写入口）。
   */
  async syncAnchors(): Promise<AmbientSyncAnchorsResponse> {
    const r = await this.syncAnchorsInternal(true);
    this.persist();
    return r;
  }

  private async syncAnchorsInternal(loginNew: boolean): Promise<AmbientSyncAnchorsResponse> {
    const defs = this.readAnchors();
    let created = 0;
    let updated = 0;
    for (const def of defs) {
      if (!def?.handle || !def.displayName || !def.sketch) continue; // 三件必填，缺了当没写
      const existing = this.entries.find((e) => e.handle.toLowerCase() === def.handle.toLowerCase());
      if (existing) {
        // 声明是锚点内容的准源：sketch/activity/language 回灌（displayName 建号时定，改名走 NPC 设计器身份页签）。
        const next = {
          anchor: true,
          sketch: def.sketch,
          activity: def.activity,
          language: def.language ?? existing.language,
        };
        if (existing.anchor !== true || existing.sketch !== next.sketch || existing.activity !== next.activity || existing.language !== next.language) {
          existing.anchor = true;
          existing.sketch = next.sketch;
          if (def.activity !== undefined) existing.activity = def.activity;
          existing.language = next.language;
          this.dirty = true;
          updated++;
        }
        continue;
      }
      if (!HANDLE_REGEX.test(def.handle) || looksLikeBotHandle(def.handle)) {
        logger.warn(`锚点氛围号声明 @${def.handle} 不合建号规范，跳过`);
        continue;
      }
      try {
        const u = await this.api.adminCreateUser(this.adminToken, { handle: def.handle, displayName: def.displayName });
        const entry: AmbientEntry = {
          userId: String(u.id),
          handle: def.handle,
          displayName: def.displayName,
          language: def.language ?? this.defaultLanguage,
          style: 'anchor',
          sketch: def.sketch,
          anchor: true,
          ...(def.activity !== undefined ? { activity: def.activity } : {}),
          usedCount: 0,
          lastUsedAtSim: 0,
          pro: [],
          anti: [],
          history: [],
        };
        this.entries.push(entry);
        this.taken.add(entry.handle.toLowerCase());
        this.dirty = true;
        created++;
        if (loginNew) {
          const login = await this.api.adminLoginAs(this.adminToken, Number(entry.userId));
          this.tokens.set(entry.userId, login.token);
          this.posters.set(entry.userId, buildPoster(entry, login.token));
        }
        logger.info(`⚓ 锚点氛围号入册 @${entry.handle}（${entry.displayName}）`);
      } catch (err) {
        logger.warn(`锚点氛围号建号失败（@${def.handle}）：${String(err)}`);
      }
    }
    return { ok: true, created, updated };
  }

  /**
   * 领一个氛围号发这层。stance=本层立场，topic=所属话题（受众词供防翻脸判定），threadUsed=本串已用账号。
   * 合格者按低曝光优先排（usedCount 升序、次键 lastUsedAtSim 升序）；都不合格就现造。
   * 领到即记账（次数/时刻/立场），置脏；正文摘录由发布成功后 recordPublished 补记。
   */
  async lease(topic: TopicInfo | undefined, stance: InventoryStance, threadUsed: Set<string>, simNow: number, rng: () => number, language?: string): Promise<Poster | null> {
    const factions = topic?.audience ?? [];
    const polarity = leanPolarity(stance);
    const reuseMs = req<number>(this.tuning, 'ambient.reuseIntervalSimMin') * 60_000;
    // 锚点该常出现（新闻号天天发快讯不出戏），冷却单独放宽。
    const anchorReuseMs = req<number>(this.tuning, 'ambient.anchorReuseIntervalSimMin') * 60_000;
    // 语言是入参（内容需要什么语言就发什么号）；缺省回落世界默认语言。老名册无语言字段的按默认语言对待。
    const lang = language ?? this.defaultLanguage;

    const eligible = this.entries
      .filter(
        (e) =>
          this.tokens.has(e.userId) &&
          (e.language ?? this.defaultLanguage) === lang &&
          !threadUsed.has(e.userId) &&
          (e.usedCount === 0 || e.lastUsedAtSim + (e.anchor ? anchorReuseMs : reuseMs) <= simNow) &&
          !conflicts(e, factions, polarity, this.rivals),
      )
      // 低曝光优先：露脸少的先上，同曝光里最久没露的先上——治"翻来覆去总是这几张脸"。
      .sort((a, b) => a.usedCount - b.usedCount || a.lastUsedAtSim - b.lastUsedAtSim);

    let entry = eligible[0] ?? null;
    if (!entry) entry = await this.mintOne(rng, lang);
    if (!entry) return null;

    entry.usedCount += 1;
    entry.lastUsedAtSim = simNow;
    recordLean(entry, factions, polarity);
    this.dirty = true;
    return this.posters.get(entry.userId) ?? null;
  }

  /**
   * 说话人名单候选（v2 补货 cast，设计 m5-content-production.md §3.6 的引擎硬约束一半）：
   * 语言对 + 不在冷却（锚点放宽）+ 低曝光优先排序。立场门/活跃档由 cast 组装侧接着筛
   * （立场要看 pro/anti 对话题受众，活跃档要看当下模拟时刻——都在 sm/cast.ts）。
   * 返回条目引用（只读用；写回经 recordPublished/backfillSketch/lease）。
   */
  listForCast(lang: string, simNow: number, limit: number): AmbientEntry[] {
    const reuseMs = req<number>(this.tuning, 'ambient.reuseIntervalSimMin') * 60_000;
    const anchorReuseMs = req<number>(this.tuning, 'ambient.anchorReuseIntervalSimMin') * 60_000;
    return this.entries
      .filter(
        (e) =>
          this.tokens.has(e.userId) &&
          (e.language ?? this.defaultLanguage) === lang &&
          (e.usedCount === 0 || e.lastUsedAtSim + (e.anchor ? anchorReuseMs : reuseMs) <= simNow),
      )
      .sort((a, b) => a.usedCount - b.usedCount || a.lastUsedAtSim - b.lastUsedAtSim)
      .slice(0, Math.max(0, limit));
  }

  /** 按 handle 找条目（补货解析说话人用）。 */
  findByHandle(handle: string): AmbientEntry | undefined {
    const key = handle.toLowerCase();
    return this.entries.find((e) => e.handle.toLowerCase() === key);
  }

  /**
   * 从指定名单预铸若干氛围号（docs/m5-ambient-name-lists.md §4.3，控制口）：循环现造（建号+登录+头像+入册），
   * 名字不够造到抽干为止，created 少于 count 不算错。语言由名单自己说了算。
   */
  async premint(req: AmbientPremintRequest): Promise<AmbientPremintResponse> {
    const file = loadNameLists(this.dataDir, this.worldId);
    const list = file?.lists.find((l) => l.id === req?.listId);
    if (!file || !list) return { ok: false, created: 0, remaining: 0, error: `没有这份名单（${req?.listId ?? '?'}）` };
    const count = Math.min(Math.max(Math.floor(req.count ?? 1), 1), 200);
    let created = 0;
    for (let i = 0; i < count; i++) {
      const entry = await this.mintFromLists(file, Math.random, list.language ?? this.defaultLanguage, list.id);
      if (!entry) break;
      created++;
    }
    this.persist();
    return { ok: true, created, remaining: remainingIn(file, list.id, this.listConsumed) };
  }

  /** 名单里没素描的号被批量调用顺手补写后回灌入册（设计 m5-ambient-population.md §六 懒补）。已有素描不覆盖。 */
  backfillSketch(handle: string, sketch: string): void {
    const entry = this.findByHandle(handle);
    if (!entry || entry.sketch || !sketch.trim()) return;
    entry.sketch = sketch.trim();
    this.dirty = true;
  }

  /**
   * 现造一个带素描的新号（补货"宁造新人不硬塞旧嘴"/戏剧当事人专属号）。成功返回条目（已登录可发）。
   * 名单货源的号已带模板素描（名单给的组织/派系身份保底），LLM 写的场景人设接在后面；语法货源照旧整替。
   */
  async mintWithSketch(sketch: string, language: string | undefined, rng: () => number): Promise<AmbientEntry | null> {
    const entry = await this.mintOne(rng, language ?? this.defaultLanguage);
    if (!entry) return null;
    const extra = sketch.trim();
    if (extra) entry.sketch = entry.sketch ? `${entry.sketch.replace(/[。.\s]+$/, '')}。${extra}` : extra;
    this.dirty = true;
    return entry;
  }

  /** 册内账号的 Poster（发布执行用；未登录/非册内返回 null）。 */
  posterOf(userId: string): Poster | null {
    return this.posters.get(userId) ?? null;
  }

  /** 主人执行发布后的露脸记账（不经 lease 的发布路径用；非册内静默忽略）。可带立场记账防翻脸。 */
  markUsed(userId: string, simNow: number, topic?: TopicInfo, stance?: InventoryStance): void {
    const entry = this.entries.find((e) => e.userId === userId);
    if (!entry) return;
    entry.usedCount += 1;
    entry.lastUsedAtSim = simNow;
    if (topic && stance) recordLean(entry, topic.audience, leanPolarity(stance));
    this.dirty = true;
  }

  /** 发布成功后补记发言摘录（滚动封顶）：下次该号被代写时喂回，保口吻与既往立场连贯。非册内账号（状态机号等）静默忽略。 */
  recordPublished(userId: string, text: string): void {
    const entry = this.entries.find((e) => e.userId === userId);
    if (!entry) return;
    const cap = req<number>(this.tuning, 'ambient.historyCap');
    const chars = req<number>(this.tuning, 'ambient.historyExcerptChars');
    const excerpt = text.length > chars ? `${text.slice(0, chars)}…` : text;
    entry.history = [...(entry.history ?? []), excerpt].slice(-Math.max(1, cap));
    this.dirty = true;
  }

  /** 人口册全量视图（控制口 → 编辑器人口册面板）。 */
  list(): AmbientEntryView[] {
    return this.entries.map((e) => ({
      userId: e.userId,
      handle: e.handle,
      displayName: e.displayName,
      language: e.language,
      style: e.style,
      ...(e.sketch !== undefined ? { sketch: e.sketch } : {}),
      anchor: e.anchor === true,
      ...(e.list !== undefined ? { list: e.list } : {}),
      ...(e.activity !== undefined ? { activity: e.activity } : {}),
      usedCount: e.usedCount,
      lastUsedAtSim: e.lastUsedAtSim,
      pro: e.pro,
      anti: e.anti,
      history: e.history ?? [],
    }));
  }

  /** 编辑器改条目（单写者原则：名册由模拟器写，编辑器经控制口来改）。改到即落盘。 */
  updateEntry(reqBody: AmbientEntryUpdateRequest): { ok: boolean; error?: string } {
    const entry = this.entries.find((e) => e.userId === reqBody.userId);
    if (!entry) return { ok: false, error: `人口册无此账号（userId ${reqBody.userId}）` };
    if (reqBody.sketch !== undefined) {
      if (reqBody.sketch.trim()) entry.sketch = reqBody.sketch.trim();
      else delete entry.sketch;
    }
    if (reqBody.activity !== undefined) {
      if (reqBody.activity === null) delete entry.activity;
      else entry.activity = reqBody.activity;
    }
    this.dirty = true;
    this.persist();
    return { ok: true };
  }

  /**
   * 现造一个新号并登录 + 挂头像（失败回落默认头像不阻塞）。按目标语言造。成功登记进名册返回条目，否则 null。
   * 货源（docs/m5-ambient-name-lists.md §4.1）：有名单先走名单（有限人口、名字不放回）；
   * 名单抽干/该语言无名单时按 useGrammarFallback 决定回落身份语法还是不再造（缺省不造，宁缺毋滥）；
   * 无名单文件 = 走身份语法，行为与既有一致。声明文件现读，编辑器存盘即生效。
   */
  private async mintOne(rng: () => number, language: string): Promise<AmbientEntry | null> {
    const lists = loadNameLists(this.dataDir, this.worldId);
    if (lists?.lists.length) {
      const entry = await this.mintFromLists(lists, rng, language);
      if (entry) return entry;
      if (!lists.useGrammarFallback) return null;
    }
    return this.mintFromGrammar(rng, language);
  }

  /** 名单货源：抽名字 → 建号（撞名重抽）→ 记消耗账本 → 登录 + 头像 → 入册（带素描/派系/名单标记）。 */
  private async mintFromLists(
    file: AmbientNameListsFile,
    rng: () => number,
    language: string,
    listId?: string,
  ): Promise<AmbientEntry | null> {
    for (let attempt = 0; attempt < 4; attempt++) {
      const draw = drawFromLists({
        file,
        banks: this.identityBanks,
        defaultLanguage: this.defaultLanguage,
        language,
        consumed: this.listConsumed,
        taken: this.taken,
        rng,
        ...(listId !== undefined ? { listId } : {}),
      });
      if (!draw) return null;
      let userId: string;
      try {
        const created = await this.api.adminCreateUser(this.adminToken, { handle: draw.handle, displayName: draw.displayName });
        userId = String(created.id);
      } catch (err) {
        // 409 撞站上已有号等：handle 已进 taken，重抽会换一个；名字未消耗
        logger.warn(`名单氛围号建号失败（@${draw.handle}，重试）：${String(err)}`);
        continue;
      }
      // 建号成功即记消耗（登录失败也不重抽这个名字，防止同名造出第二个号）。
      this.listConsumed[draw.listId] = [...(this.listConsumed[draw.listId] ?? []), draw.nameKey];
      this.dirty = true;
      let token: string;
      try {
        const login = await this.api.adminLoginAs(this.adminToken, Number(userId));
        token = login.token;
      } catch (err) {
        logger.warn(`新氛围号登录失败（@${draw.handle}）：${String(err)}`);
        return null;
      }
      try {
        await assignAvatar(this.api, token, this.dataDir, this.worldId, rng, draw.language, draw.avatarKeywords);
      } catch {
        /* 头像失败回落默认，无所谓 */
      }
      const entry: AmbientEntry = {
        userId,
        handle: draw.handle,
        displayName: draw.displayName,
        language: draw.language,
        style: 'list',
        sketch: draw.sketch,
        list: draw.listId,
        ...(draw.activity !== undefined ? { activity: draw.activity } : {}),
        usedCount: 0,
        lastUsedAtSim: 0,
        pro: [...draw.factions],
        anti: [],
        history: [],
      };
      this.entries.push(entry);
      this.tokens.set(entry.userId, token);
      this.posters.set(entry.userId, buildPoster(entry, token));
      logger.info(`🆕 名单氛围号入册 @${entry.handle}（${entry.displayName}，名单 ${draw.listId}）`);
      return entry;
    }
    return null;
  }

  /** 语法货源（既有路径）：身份组装器随机拼装现实人口。 */
  private async mintFromGrammar(rng: () => number, language: string): Promise<AmbientEntry | null> {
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
      await assignAvatar(this.api, token, this.dataDir, this.worldId, rng, skin.language);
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
      history: [],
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
      const file: AmbientRosterFile = { entries: this.entries, listConsumed: this.listConsumed };
      fs.writeFileSync(path.join(dir, 'ambient-roster.json'), JSON.stringify(file, null, 2), 'utf-8');
    } catch (err) {
      logger.error(`氛围号名册落盘失败：${String(err)}`);
    }
  }

  size(): number {
    return this.entries.length;
  }

  private readRoster(): { entries: AmbientEntry[]; listConsumed: Record<string, string[]> } {
    try {
      let text = fs.readFileSync(path.join(this.dataDir, 'worlds', this.worldId, 'ambient-roster.json'), 'utf-8');
      if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
      const parsed = JSON.parse(text) as AmbientRosterFile;
      return {
        entries: Array.isArray(parsed?.entries) ? parsed.entries : [],
        // 老文件无消耗账本键 = 空（向后兼容零迁移）。
        listConsumed: parsed?.listConsumed && typeof parsed.listConsumed === 'object' ? parsed.listConsumed : {},
      };
    } catch {
      return { entries: [], listConsumed: {} };
    }
  }

  private readAnchors(): AmbientAnchorsFile['anchors'] {
    try {
      let text = fs.readFileSync(path.join(this.dataDir, 'worlds', this.worldId, 'ambient-anchors.json'), 'utf-8');
      if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
      const parsed = JSON.parse(text) as AmbientAnchorsFile;
      return Array.isArray(parsed?.anchors) ? parsed.anchors : [];
    } catch {
      return []; // 无文件 = 该世界只有长尾层，行为不变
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
