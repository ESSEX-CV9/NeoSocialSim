import type { InventoryPackageNode } from '@socialsim/shared';
import type { LlmResolver } from '../llm/registry.js';
import type { LLMScheduler } from '../llm/scheduler.js';
import type { TuningService } from '../tuning/tuning-service.js';
import type { NpcStateStore, NewInventoryItem } from '../state/npc-state-store.js';
import type { ApiClient } from '../api-client.js';
import type { TraceSink } from '../trace/trace-sink.js';
import type { Entity, System, TickContext } from '../ecs/types.js';
import type { AmbientRoster } from '../ambient/ambient-roster.js';
import type { WorldRuntime } from './sm/world-runtime.js';
import type { FactionRivals } from './sm/faction-rivals.js';
import type { TopicInfo } from './sm/topic-registry.js';
import { loadTopicDossiers } from './sm/topic-dossier-files.js';
import { buildCast, type CastMember } from './sm/cast.js';
import { buildBatchUserMessage, runBatchGeneration, type BatchRequest, type BatchLooseItem } from '../agents/batch.js';
import { loadIdentity } from '../ambient/identity/word-banks.js';
import { req } from './sm/util.js';
import { logger } from '../logger.js';

/**
 * 库存水位补水（v2 有主生成，设计 docs/llm-layer/m5-content-production.md §3；话题资料见 docs/m5-topic-dossier.md）：
 * 两源——**长期话题**（话题文件夹 `data/worlds/<id>/topics/<话题名>/`，作者经编辑器写）与
 * **活跃话题**（world.db topics 表 active 条目，按标题关联同名话题文件夹取厚资料）。
 * 批次按话题组织、条目按说话人绑定：补货前引擎组说话人名单（cast，硬约束查表筛——
 * 见 sm/cast.ts），批量调用替名单各人写各的，产出带归属入库；名单外的新素描当场实体化
 * （生成器出皮 + 建号 + 入册），无素描老号的懒补素描回灌人口册。
 * 回复不预生成（点火现写 §5.4）——松散批只产顶层帖，水位只看 standalone。
 * 受众缺省/空的话题组不出名单 → 跳过不产（显式列举先例：谁都不能领）。
 * 检查按真实时间节流；同一 话题×任务 在飞时不重复入队；每次补水审计入 gm_agent_log（kind='batch'）。
 */

interface ActiveTopicRow {
  id: number;
  title: string;
  description?: string;
  tags?: string[];
  heat?: number;
}

export class InventoryRefill implements System {
  readonly name = 'InventoryRefill';
  private lastCheckRealMs = 0;
  private inflight = new Set<string>();
  private fireSeq = 0;
  /** 世界默认内容语言（身份语法 defaultLanguage）；懒加载缓存，无指定语言的话题库存回落到它。 */
  private worldDefaultLang: string | null = null;

  /** 世界默认内容语言（缺省 zh）；懒加载一次。 */
  private defaultLang(worldId: string): string {
    if (this.worldDefaultLang === null) {
      try {
        this.worldDefaultLang = loadIdentity(this.dataDir, worldId).grammar.defaultLanguage;
      } catch {
        this.worldDefaultLang = 'zh';
      }
    }
    return this.worldDefaultLang;
  }

  constructor(
    private llm: LlmResolver,
    private scheduler: LLMScheduler,
    private tuning: TuningService,
    private store: NpcStateStore,
    private api: ApiClient,
    private trace: TraceSink,
    private dataDir: string,
    private adminToken: string,
    private entityMap: Map<string, Entity>,
    private roster: AmbientRoster,
    private rivals: FactionRivals,
    private runtime: WorldRuntime,
  ) {}

  update(_entities: Entity[], tick: TickContext): Promise<void> {
    return this.maybeRefill(tick.simTime);
  }

  /** 每 tick 调一次；内部按 inventory.checkIntervalRealMs 节流。 */
  async maybeRefill(simNow: number): Promise<void> {
    const interval = req<number>(this.tuning, 'inventory.checkIntervalRealMs');
    const now = Date.now();
    if (now - this.lastCheckRealMs < interval) return;
    this.lastCheckRealMs = now;
    if (!this.llm.resolve('batch')) return;
    const worldId = this.tuning.worldId;
    if (!worldId) return;

    const wm = req<{ standalone: number }>(this.tuning, 'inventory.watermark');
    const batchSize = req<{ posts: number }>(this.tuning, 'inventory.batchSize');

    // 话题文件夹：长期话题直接补水；一时档案存表待与活跃行关联。
    const dossiers = loadTopicDossiers(this.dataDir, worldId);
    const dossierByName = new Map(dossiers.map((d) => [d.name, d]));
    for (const { name, dossier: def, fewshot } of dossiers) {
      if (def.lifespan === 'topical') continue; // 一时话题的档案：等下面按活跃行标题关联
      if (this.store.countInventory(name, 'standalone') < (def.watermark?.standalone ?? wm.standalone)) {
        const language = def.language ?? this.defaultLang(worldId);
        const desc = def.background?.trim() || `关于「${name}」的日常讨论`;
        const topic: TopicInfo = {
          name,
          audience: def.audience ?? [],
          keywords: def.keywords ?? [],
          lifespan: 'evergreen',
          heat: 0,
          dossier: def,
          fewshot,
        };
        this.fire(
          {
            mode: 'loose',
            topic: name,
            desc,
            ...(def.keywords ? { keywords: def.keywords } : {}),
            language,
            posts: batchSize.posts,
            cast: [],
            dossier: def,
            ...(fewshot.length ? { topicFewshot: fewshot } : {}),
          },
          topic,
          'evergreen',
          undefined,
          simNow,
        );
      }
    }

    // 活跃话题：topics 表 active 条目（松散 + 打包保底）
    let active: ActiveTopicRow[] = [];
    try {
      const r = await this.api.getActiveTopics(this.adminToken);
      active = (r.topics ?? []) as ActiveTopicRow[];
    } catch (err) {
      logger.warn(`库存补水：活跃话题拉取失败（跳过本轮活跃源）：${String(err)}`);
    }
    const pkgTarget = req<number>(this.tuning, 'inventory.activeTopicPackages');
    const pkgReplies = req<[number, number]>(this.tuning, 'inventory.packageReplies');
    for (const t of active) {
      // 有同名档案的活跃话题带厚资料：背景/受众/关键词/语言档案优先，缺省回落 topics 行。
      const dz = dossierByName.get(t.title);
      const desc = dz?.dossier.background?.trim() || t.description?.trim() || `平台上最近的活跃话题「${t.title}」`;
      const keywords = dz?.dossier.keywords?.length ? dz.dossier.keywords : Array.isArray(t.tags) && t.tags.length ? t.tags : undefined;
      const activeLang = dz?.dossier.language ?? this.defaultLang(worldId);
      const topic: TopicInfo = {
        name: t.title,
        audience: dz?.dossier.audience?.length ? dz.dossier.audience : t.tags ?? [],
        keywords: keywords ?? t.tags ?? [],
        lifespan: 'topical',
        heat: t.heat ?? 0,
        sourceTopicId: t.id,
        ...(dz ? { dossier: dz.dossier, fewshot: dz.fewshot } : {}),
      };
      const dossierExtras = dz ? { dossier: dz.dossier, ...(dz.fewshot.length ? { topicFewshot: dz.fewshot } : {}) } : {};
      if (this.store.countInventory(t.title, 'standalone') < (dz?.dossier.watermark?.standalone ?? wm.standalone)) {
        this.fire(
          { mode: 'loose', topic: t.title, desc, ...(keywords ? { keywords } : {}), language: activeLang, posts: batchSize.posts, cast: [], ...dossierExtras },
          topic,
          'topical',
          t.id,
          simNow,
        );
      }
      const pkgCount = this.store.listInventory({ topic: t.title, kind: 'package' }).items.length;
      if (pkgCount < pkgTarget) {
        this.fire(
          { mode: 'package', topic: t.title, desc, ...(keywords ? { keywords } : {}), language: activeLang, replies: pkgReplies, cast: [], ...dossierExtras },
          topic,
          'topical',
          t.id,
          simNow,
        );
      }
    }
  }

  /** 脱钩执行一个补水任务（在飞守卫按 话题×模式）。组不出名单（受众缺省/空或没人合适）就不产。 */
  private fire(request: BatchRequest, topic: TopicInfo, lifespan: 'evergreen' | 'topical', sourceTopicId: number | undefined, simNow: number): void {
    const key = `${request.topic}|${request.mode}`;
    if (this.inflight.has(key)) return;
    const resolved = this.llm.resolve('batch');
    if (!resolved) return;

    const cast = buildCast({
      topic,
      language: request.language,
      entities: this.entityMap.values(),
      roster: this.roster,
      rivals: this.rivals,
      tuning: this.tuning,
      simNow,
    });
    if (!cast.length) {
      logger.info(`库存补水「${request.topic}」组不出说话人名单（受众缺省或没人合适），本轮不产`);
      return;
    }
    request.cast = cast;

    this.inflight.add(key);
    void (async () => {
      try {
        const result = await runBatchGeneration(resolved.provider, resolved.model, this.scheduler, this.tuning, request);
        const rng = this.runtime.rngFor(`refill:${request.topic}`, this.fireSeq++);
        // 无素描老号的懒补素描回灌入册（设计 m5-ambient-population.md §六）。
        for (const s of result.sketches) this.roster.backfillSketch(s.speaker, s.sketch);

        const items: NewInventoryItem[] = [];
        for (const it of result.loose) {
          const owner = await this.resolveOwner(it, cast, request.language, rng);
          if (!owner) continue; // 实体化失败/说话人失踪：丢弃该条（有主是硬约束，不入无主货）
          items.push({
            kind: 'loose',
            lifespan,
            topic: request.topic,
            shape: 'standalone',
            stance: it.stance,
            ...(it.genre ? { genre: it.genre } : {}),
            text: it.text,
            language: request.language,
            ownerUserId: owner.userId,
            ownerHandle: owner.handle,
            ...(sourceTopicId !== undefined ? { sourceTopicId } : {}),
          });
        }
        if (result.pkg) {
          // 打包：角色表在树节点（根若绑定已有账号则冗余到归属列便查；当事人现造根发布时实体化）。
          const rootOwner = result.pkg.speaker ? this.ownerOfHandle(result.pkg.speaker, cast) : null;
          items.push({
            kind: 'package',
            lifespan,
            topic: request.topic,
            shape: 'standalone',
            stance: result.pkg.stance,
            text: result.pkg.text,
            pkg: result.pkg,
            language: request.language,
            ...(rootOwner ? { ownerUserId: rootOwner.userId, ownerHandle: rootOwner.handle } : {}),
            ...(sourceTopicId !== undefined ? { sourceTopicId } : {}),
          });
        }
        const n = this.store.insertInventoryItems(items, simNow);
        this.roster.persist(); // 懒补素描/现造入册若有变动即落盘
        // 审计带上生成请求全文与入库条目全文（观测面板要能看到具体补了什么，不止 meta 统计）。
        this.trace.emitAgentLog({
          at: Date.now(),
          simTime: simNow,
          kind: 'batch',
          taskLabel: `Batch:${request.topic}(${request.mode})`,
          summary: `补水入库 ${n} 条（${lifespan}，名单 ${cast.length} 人）`,
          detail: JSON.stringify({
            request: { ...request, cast: cast.map((m) => `${m.displayName} (@${m.handle})`) },
            userMessage: buildBatchUserMessage(request, this.tuning),
            inserted: n,
            looseCount: result.loose.length,
            hasPackage: !!result.pkg,
            sketchBackfills: result.sketches.length,
            items: items.map((it) => ({
              kind: it.kind,
              shape: it.shape,
              stance: it.stance,
              ...(it.genre ? { genre: it.genre } : {}),
              ...(it.ownerHandle ? { owner: `@${it.ownerHandle}` } : {}),
              text: it.text,
              ...(it.pkg ? { pkg: it.pkg } : {}),
            })),
          }),
        });
        logger.info(`📦 库存补水 ${request.topic}(${request.mode})：入库 ${n} 条（名单 ${cast.length} 人）`);
      } catch (err) {
        logger.warn(`库存补水失败 ${key}（下轮水位检查重试）：${String(err)}`);
      } finally {
        this.inflight.delete(key);
      }
    })();
  }

  /** 名单成员 handle → 归属（sim 实体或册内号）。名单是 resolve 的唯一词典（batch 解析已归一化）。 */
  private ownerOfHandle(handle: string, cast: CastMember[]): { userId: string; handle: string } | null {
    const m = cast.find((c) => c.handle.toLowerCase() === handle.toLowerCase());
    return m ? { userId: m.userId, handle: m.handle } : null;
  }

  /** 解析一条松散产出的主人：名单成员直取；现造素描当场实体化（生成器出皮 + 建号 + 入册）。 */
  private async resolveOwner(it: BatchLooseItem, cast: CastMember[], language: string, rng: () => number): Promise<{ userId: string; handle: string } | null> {
    if (it.speaker) return this.ownerOfHandle(it.speaker, cast);
    if (it.newSketch) {
      const entry = await this.roster.mintWithSketch(it.newSketch, language, rng);
      return entry ? { userId: entry.userId, handle: entry.handle } : null;
    }
    return null;
  }
}

/** 打包树里是否还有未实体化的现造说话人（发布侧在 slice C 消费；此处导出便于冒烟断言）。 */
export function packageHasNewPersona(node: InventoryPackageNode): boolean {
  if (node.newPersona) return true;
  return (node.replies ?? []).some(packageHasNewPersona);
}
