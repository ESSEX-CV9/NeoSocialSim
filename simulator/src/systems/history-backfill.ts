import type {
  HistoryCommitRequest,
  HistoryCommitResponse,
  HistoryDraftPost,
  HistoryDraftRequest,
  HistoryDraftResponse,
  HistoryDraftThread,
  HistoryDraftThreadNode,
  InventoryPackageNode,
  TopicDossier,
  TopicFewshotRow,
} from '@socialsim/shared';
import type { LlmResolver } from '../llm/registry.js';
import type { LLMScheduler } from '../llm/scheduler.js';
import type { TuningService } from '../tuning/tuning-service.js';
import type { ApiClient } from '../api-client.js';
import type { Entity } from '../ecs/types.js';
import type { AmbientRoster } from '../ambient/ambient-roster.js';
import type { WorldRuntime } from './sm/world-runtime.js';
import type { FactionRivals } from './sm/faction-rivals.js';
import type { TopicRegistry, TopicInfo } from './sm/topic-registry.js';
import { loadTopicDossiers } from './sm/topic-dossier-files.js';
import { buildCast, type CastMember } from './sm/cast.js';
import { runBatchGeneration, type BatchLooseItem, type BatchRequest } from '../agents/batch.js';
import { flattenPackage } from './package-publisher.js';
import { inflatedTarget, type CountsFormulaTuning } from './counts-formula.js';
import { req } from './sm/util.js';
import { logger } from '../logger.js';

/**
 * 铺历史（剩余功能清单 #30，设计 devlog 2026-07-12）：开新世界给时间线填过去的帖子。
 * 复用批量写手（agents/batch.ts）——作者选话题 + 时间段 + 数量，逐话题组说话人名单（含主角，见
 * buildCast includeDriven）产一批草稿（不入库、不建号）；作者在编辑器逐条改弃后，采纳的以回溯时间戳
 * 经 admin 代理发帖发出（backdated），现造说话人此时才建号入册。
 *
 * 两步无状态：draft 只读（读话题档案 + 跑 LLM，零写）；commit 才有副作用（建号 + 发帖）。丢弃的草稿不建号。
 */

/** 发帖账号 + 其粉丝盘子（注水公式主驱动）。 */
interface Owner {
  userId: string;
  followers: number;
}

export class HistoryBackfill {
  private seq = 0;

  constructor(
    private llm: LlmResolver,
    private scheduler: LLMScheduler,
    private tuning: TuningService,
    private api: ApiClient,
    private dataDir: string,
    private adminToken: string,
    private entityMap: Map<string, Entity>,
    private roster: AmbientRoster,
    private rivals: FactionRivals,
    private runtime: WorldRuntime,
    private topics: TopicRegistry,
    private defaultLanguage: string,
  ) {}

  /** 生成一批历史帖草稿（不入库）。逐话题并发跑批量写手；组不出名单/无档案的话题记进 notes 跳过。 */
  async draft(body: HistoryDraftRequest, simNow: number): Promise<HistoryDraftResponse> {
    const resolved = this.llm.resolve('batch');
    if (!resolved) return { ok: false, posts: [], threads: [], error: '未配置大模型（batch 环节无可用模型）' };
    const worldId = this.tuning.worldId;
    if (!worldId) return { ok: false, posts: [], threads: [], error: '无活动世界' };
    const from = body.fromSim;
    const to = body.toSim;
    if (!Number.isFinite(from) || !Number.isFinite(to) || to <= from) {
      return { ok: false, posts: [], threads: [], error: '时间段不合法（结束须晚于开始）' };
    }
    if (!Array.isArray(body.topics) || !body.topics.length) {
      return { ok: false, posts: [], threads: [], error: '未选择任何话题' };
    }
    const cap = req<number>(this.tuning, 'history.postsPerTopicCap');
    const perTopic = Math.max(1, Math.min(Math.floor(body.postsPerTopic) || 8, cap));
    const castSize = req<number>(this.tuning, 'history.castSize');
    const dossiers = loadTopicDossiers(this.dataDir, worldId);
    const dossierByName = new Map(dossiers.map((d) => [d.name, d]));
    const rng = this.runtime.rngFor('history-draft', this.seq++);
    const span = to - from;

    const posts: HistoryDraftPost[] = [];
    const threads: HistoryDraftThread[] = [];
    const notes: string[] = [];

    const jobs = body.topics.map(async (name, ti) => {
      const rt = this.resolveTopic(name, dossierByName);
      if (!rt) {
        notes.push(`话题「${name}」无档案且不在注册表，跳过`);
        return;
      }
      const cast = buildCast({
        topic: rt.topicInfo,
        language: rt.language,
        entities: this.entityMap.values(),
        roster: this.roster,
        rivals: this.rivals,
        tuning: this.tuning,
        simNow,
        includeDriven: true,
        castSize,
      });
      if (!cast.length) {
        notes.push(`话题「${name}」组不出说话人名单（受众缺省或没人合适），跳过`);
        return;
      }
      // 松散顶层帖
      try {
        const r = await runBatchGeneration(resolved.provider, resolved.model, this.scheduler, this.tuning, {
          mode: 'loose',
          topic: name,
          desc: rt.desc,
          ...(rt.keywords ? { keywords: rt.keywords } : {}),
          language: rt.language,
          posts: perTopic,
          cast,
          ...(rt.dossier ? { dossier: rt.dossier } : {}),
          ...(rt.fewshot?.length ? { topicFewshot: rt.fewshot } : {}),
        } satisfies BatchRequest);
        r.loose.forEach((it, i) => posts.push(this.shapeLoosePost(`p:${ti}:${i}`, name, it, cast, Math.round(from + rng() * span))));
      } catch (err) {
        notes.push(`话题「${name}」松散帖生成失败：${String(err)}`);
      }
      // 当年热帖串（可选）
      if (body.includePackages) {
        const replies = req<[number, number]>(this.tuning, 'history.packageReplies');
        try {
          const r = await runBatchGeneration(resolved.provider, resolved.model, this.scheduler, this.tuning, {
            mode: 'package',
            topic: name,
            desc: rt.desc,
            ...(rt.keywords ? { keywords: rt.keywords } : {}),
            language: rt.language,
            replies,
            cast,
            ...(rt.dossier ? { dossier: rt.dossier } : {}),
            ...(rt.fewshot?.length ? { topicFewshot: rt.fewshot } : {}),
          } satisfies BatchRequest);
          if (r.pkg) threads.push(this.shapeThread(`t:${ti}`, name, r.pkg, cast, Math.round(from + rng() * span * 0.9)));
        } catch (err) {
          notes.push(`话题「${name}」热帖串生成失败：${String(err)}`);
        }
      }
    });
    await Promise.all(jobs);
    logger.info(`📜 铺历史草稿：${posts.length} 条松散帖 + ${threads.length} 串（话题 ${body.topics.length} 个）`);
    return { ok: true, posts, threads, ...(notes.length ? { notes } : {}) };
  }

  /** 把审核后的草稿以回溯时间戳发出。现成说话人 handle→id、现造说话人当场建号；打包串顺序插（根帖→回复挂 replyToId）。
   *  顶层帖（含打包串根帖）落库后自动注水（复用 counts-formula，老帖=饱和值），回复保持真实数。 */
  async commit(body: HistoryCommitRequest, simNow: number): Promise<HistoryCommitResponse> {
    const worldId = this.tuning.worldId;
    if (!worldId) return { ok: false, postsCreated: 0, repliesCreated: 0, minted: 0, error: '无活动世界' };
    const rng = this.runtime.rngFor('history-commit', this.seq++);
    const handleCache = new Map<string, Owner | null>();
    const entByHandle = new Map<string, Entity>();
    for (const e of this.entityMap.values()) entByHandle.set(e.profile.handle.toLowerCase(), e);
    const notes: string[] = [];
    const counters = { minted: 0 };
    let postsCreated = 0;
    let repliesCreated = 0;

    for (const p of body.posts ?? []) {
      if (!p?.text?.trim()) continue;
      const owner = await this.resolveOwner(p.speaker, p.newSketch, entByHandle, handleCache, rng, counters);
      if (!owner) {
        notes.push(`「${trim(p.text)}」说话人解析失败，跳过`);
        continue;
      }
      try {
        const { id } = await this.api.adminCreatePost(this.adminToken, {
          authorId: owner.userId,
          content: p.text.trim(),
          createdAt: Math.round(p.atSim),
        });
        postsCreated++;
        await this.inflate(id, owner.followers, p.topic, p.atSim, simNow); // 顶层帖注水（老帖=饱和值）
      } catch (err) {
        notes.push(`「${trim(p.text)}」发帖失败：${String(err)}`);
      }
    }

    for (const t of body.threads ?? []) {
      const r = await this.commitThread(t, entByHandle, handleCache, rng, counters, notes, simNow);
      postsCreated += r.roots;
      repliesCreated += r.replies;
    }

    this.roster.persist(); // 现造号入册若有变动即落盘
    logger.info(`📜 铺历史入库：${postsCreated} 顶层 + ${repliesCreated} 回复，新建 ${counters.minted} 号`);
    return { ok: true, postsCreated, repliesCreated, minted: counters.minted, ...(notes.length ? { notes } : {}) };
  }

  /** 顺序发一个打包串：根帖先落拿 id，回复按楼层挂 replyToId；时刻从根帖起逐楼累加错峰。父楼跳过则子楼连带跳。
   *  只根帖注水（顶层帖），回复保持真实数。 */
  private async commitThread(
    t: HistoryDraftThread,
    entByHandle: Map<string, Entity>,
    handleCache: Map<string, Owner | null>,
    rng: () => number,
    counters: { minted: number },
    notes: string[],
    simNow: number,
  ): Promise<{ roots: number; replies: number }> {
    const nodes = t?.nodes ?? [];
    if (!nodes.length) return { roots: 0, replies: 0 };
    const progress: Array<{ postId: string; owner: Owner } | null> = [];
    let roots = 0;
    let replies = 0;
    let runningAt = Math.round(t.atSim);
    for (let idx = 0; idx < nodes.length; idx++) {
      const node = nodes[idx]!;
      if (idx > 0) runningAt += this.sampleReplyGapMs(rng);
      const parent = node.parent >= 0 ? progress[node.parent] : undefined;
      if (node.parent >= 0 && !parent) {
        progress.push(null); // 父楼没发出去，本楼无处可挂
        continue;
      }
      const root = progress[0];
      let owner: Owner | null = null;
      if (node.op) owner = root ? root.owner : null; // 楼主再发言 = 根帖作者
      else owner = await this.resolveOwner(node.speaker, node.newSketch, entByHandle, handleCache, rng, counters);
      if (!owner) {
        progress.push(null);
        notes.push(`串「${trim(node.text)}」某楼说话人解析失败，跳过`);
        continue;
      }
      try {
        const { id } = await this.api.adminCreatePost(this.adminToken, {
          authorId: owner.userId,
          content: node.text.trim(),
          createdAt: idx === 0 ? Math.round(t.atSim) : runningAt,
          ...(node.parent >= 0 ? { replyToId: parent!.postId } : {}),
        });
        progress.push({ postId: id, owner });
        if (idx === 0) { roots++; await this.inflate(id, owner.followers, t.topic, t.atSim, simNow); } // 根帖注水
        else replies++;
      } catch (err) {
        progress.push(null);
        notes.push(`串「${trim(node.text)}」某楼发帖失败：${String(err)}`);
      }
    }
    return { roots, replies };
  }

  /** 一条顶层历史帖注水（复用 counts-formula）：帖龄=现在−发布时刻（老帖→饱和），无真实互动，粉丝盘子越大数字越大。
   *  adminUpdateCounts 是增量接口，历史帖已注入=0 → 推 target 即绝对值。粉丝盘子为 0 的号（现造路人）注水为 0，省调用。 */
  private async inflate(postId: string, followers: number, topic: string, atSim: number, simNow: number): Promise<void> {
    if (followers <= 0) return;
    const c = req<CountsFormulaTuning>(this.tuning, 'counts');
    const heat = this.topics.get(topic)?.heat ?? 0;
    const ageSimMs = Math.max(0, simNow - Math.round(atSim));
    const target = inflatedTarget({ followers, birthSceneHeat: heat, realLikes: 0, realReplies: 0, ageSimMs, postId }, c);
    const body = {
      ...(target.views > 0 ? { viewCount: target.views } : {}),
      ...(target.likes > 0 ? { likeCount: target.likes } : {}),
      ...(target.reposts > 0 ? { repostCount: target.reposts } : {}),
    };
    if (!Object.keys(body).length) return;
    try {
      await this.api.adminUpdateCounts(this.adminToken, postId, body);
    } catch (err) {
      logger.warn(`铺历史注水失败 ${postId}: ${String(err)}`);
    }
  }

  /** 解析说话人为可发帖账号：被驱动实体直取（含合成粉丝盘子）；现造素描 → 当场建号（粉丝 0）；现成 handle → 查服务端（含显示粉丝数）。 */
  private async resolveOwner(
    speaker: string | undefined,
    newSketch: string | undefined,
    entByHandle: Map<string, Entity>,
    handleCache: Map<string, Owner | null>,
    rng: () => number,
    counters: { minted: number },
  ): Promise<Owner | null> {
    if (newSketch?.trim()) {
      const entry = await this.roster.mintWithSketch(newSketch.trim(), this.defaultLanguage, rng);
      if (!entry) return null;
      counters.minted++;
      return { userId: entry.userId, followers: 0 }; // 现造路人白纸起步、无粉丝盘子
    }
    if (speaker?.trim()) return this.resolveHandle(speaker.trim(), entByHandle, handleCache);
    return null;
  }

  /** handle → 发帖账号：优先被驱动实体（拿内存里的合成粉丝盘子，比查服务端准——注水写回可能还没推过）；
   *  否则查服务端（显示粉丝数=真实+注入）。查不到记 null 缓存防重查。 */
  private async resolveHandle(handle: string, entByHandle: Map<string, Entity>, cache: Map<string, Owner | null>): Promise<Owner | null> {
    const key = handle.toLowerCase().replace(/^@/, '');
    const ent = entByHandle.get(key);
    if (ent) return { userId: ent.profile.userId, followers: ent.flags?.syntheticFollowers ?? 0 };
    if (cache.has(key)) return cache.get(key)!;
    try {
      const res = (await this.api.getUserByHandle(key)) as { user?: { id?: number; followerCount?: number } };
      const id = res?.user?.id;
      const v: Owner | null = id === undefined || id === null ? null : { userId: String(id), followers: res.user?.followerCount ?? 0 };
      cache.set(key, v);
      return v;
    } catch {
      cache.set(key, null);
      return null;
    }
  }

  private sampleReplyGapMs(rng: () => number): number {
    const gap = req<{ min: number; max: number }>(this.tuning, 'history.replyGapSimMin');
    return (gap.min + rng() * Math.max(0, gap.max - gap.min)) * 60_000;
  }

  /** 松散产出条目 → 草稿帖（补说话人昵称供审核显示）。 */
  private shapeLoosePost(id: string, topic: string, it: BatchLooseItem, cast: CastMember[], atSim: number): HistoryDraftPost {
    const member = it.speaker ? cast.find((m) => m.handle.toLowerCase() === it.speaker!.toLowerCase()) : undefined;
    return {
      id,
      topic,
      ...(it.speaker ? { speaker: it.speaker } : {}),
      ...(member ? { displayName: member.displayName } : {}),
      ...(it.newSketch ? { newSketch: it.newSketch } : {}),
      text: it.text,
      stance: it.stance,
      ...(it.genre ? { genre: it.genre } : {}),
      atSim,
    };
  }

  /** 打包树 → 草稿串（拍平成楼层，补昵称）。 */
  private shapeThread(id: string, topic: string, pkg: InventoryPackageNode, cast: CastMember[], atSim: number): HistoryDraftThread {
    const nodes: HistoryDraftThreadNode[] = flattenPackage(pkg).map((n) => {
      const member = n.speaker ? cast.find((m) => m.handle.toLowerCase() === n.speaker!.toLowerCase()) : undefined;
      return {
        text: n.text,
        stance: n.stance,
        ...(n.speaker ? { speaker: n.speaker } : {}),
        ...(member ? { displayName: member.displayName } : {}),
        ...(n.newPersona ? { newSketch: n.newPersona.sketch } : {}),
        ...(n.op ? { op: true } : {}),
        parent: n.parentIdx,
      };
    });
    return { id, topic, atSim, nodes };
  }

  /** 话题名 → 生成所需资料：优先话题档案（背景/受众/关键词/语言），无档案回落注册表（受众来自 tags）。 */
  private resolveTopic(
    name: string,
    dossierByName: Map<string, { name: string; dossier: TopicDossier; fewshot: TopicFewshotRow[] }>,
  ): { topicInfo: TopicInfo; desc: string; language: string; keywords?: string[]; dossier?: TopicDossier; fewshot?: TopicFewshotRow[] } | null {
    const dz = dossierByName.get(name);
    if (dz) {
      const language = dz.dossier.language ?? this.defaultLanguage;
      const keywords = dz.dossier.keywords?.length ? dz.dossier.keywords : undefined;
      const topicInfo: TopicInfo = {
        name,
        audience: dz.dossier.audience ?? [],
        keywords: dz.dossier.keywords ?? [],
        lifespan: dz.dossier.lifespan === 'topical' ? 'topical' : 'evergreen',
        heat: 0,
        dossier: dz.dossier,
        fewshot: dz.fewshot,
      };
      return {
        topicInfo,
        desc: dz.dossier.background?.trim() || `关于「${name}」的日常讨论`,
        language,
        ...(keywords ? { keywords } : {}),
        dossier: dz.dossier,
        ...(dz.fewshot.length ? { fewshot: dz.fewshot } : {}),
      };
    }
    const ti = this.topics.get(name);
    if (ti) {
      return {
        topicInfo: ti,
        desc: `平台上的话题「${name}」`,
        language: this.defaultLanguage,
        ...(ti.keywords.length ? { keywords: ti.keywords } : {}),
      };
    }
    return null;
  }
}

function trim(s: string): string {
  const t = s.trim();
  return t.length > 14 ? `${t.slice(0, 14)}…` : t;
}
