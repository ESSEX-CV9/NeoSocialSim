import fs from 'node:fs';
import path from 'node:path';
import type { EvergreenTopicsFile } from '@socialsim/shared';
import type { LlmResolver } from '../llm/registry.js';
import type { LLMScheduler } from '../llm/scheduler.js';
import type { TuningService } from '../tuning/tuning-service.js';
import type { NpcStateStore, NewInventoryItem } from '../state/npc-state-store.js';
import type { ApiClient } from '../api-client.js';
import type { TraceSink } from '../trace/trace-sink.js';
import type { Entity, System, TickContext } from '../ecs/types.js';
import { buildBatchUserMessage, runBatchGeneration, type BatchRequest } from '../agents/batch.js';
import { loadIdentity } from '../ambient/identity/word-banks.js';
import { req } from './sm/util.js';
import { logger } from '../logger.js';

/**
 * 库存水位补水（设计 docs/llm-layer/m5-content-production.md §3.2）：
 * 两源——**长青话题**（世界文件 `data/worlds/<id>/evergreen-topics.json`，作者写）与
 * **活跃话题**（world.db topics 表 active 条目，作者/将来 GM 注入）。
 * 某话题某形态的可用存量低于水位即入队批量生成任务（LLMScheduler low 档，软过期作废不补发）；
 * 活跃话题另按 `inventory.activeTopicPackages` 保底结构化打包（热帖 + 配套回复树）。
 * 检查按真实时间节流（补水是运营行为，非业务时间）；同一 话题×任务 在飞时不重复入队。
 * 每次补水审计入 gm_agent_log（kind='batch'）。batch 环节无可用模型时静默不补——库存空着，
 * 消费端自然落模板兜底，不阻塞世界。
 */

interface ActiveTopicRow {
  id: number;
  title: string;
  description?: string;
  tags?: string[];
}

export class InventoryRefill implements System {
  readonly name = 'InventoryRefill';
  private lastCheckRealMs = 0;
  private inflight = new Set<string>();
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

    const wm = req<{ standalone: number; reply: number }>(this.tuning, 'inventory.watermark');
    const batchSize = req<{ posts: number; replies: number }>(this.tuning, 'inventory.batchSize');

    // 长青话题：世界文件（作者写；无文件 = 该世界不用长青库存，静默跳过）
    const evergreen = this.readEvergreenTopics(worldId);
    for (const [name, def] of Object.entries(evergreen)) {
      const need =
        this.store.countInventory(name, 'standalone') < (def.watermark?.standalone ?? wm.standalone) ||
        this.store.countInventory(name, 'reply') < (def.watermark?.reply ?? wm.reply);
      if (need) {
        const language = def.language ?? this.defaultLang(worldId);
        this.fire(
          { mode: 'loose', topic: name, desc: def.desc, ...(def.keywords ? { keywords: def.keywords } : {}), language, posts: batchSize.posts, replies: batchSize.replies },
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
    const activeLang = this.defaultLang(worldId); // 活跃话题（world.db topics 表）暂无语言字段，用世界默认语言
    for (const t of active) {
      const desc = t.description?.trim() || `平台上最近的活跃话题「${t.title}」`;
      const keywords = Array.isArray(t.tags) && t.tags.length ? t.tags : undefined;
      if (this.store.countInventory(t.title, 'standalone') < wm.standalone || this.store.countInventory(t.title, 'reply') < wm.reply) {
        this.fire(
          { mode: 'loose', topic: t.title, desc, ...(keywords ? { keywords } : {}), language: activeLang, posts: batchSize.posts, replies: batchSize.replies },
          'topical',
          t.id,
          simNow,
        );
      }
      const pkgCount = this.store.listInventory({ topic: t.title, kind: 'package' }).items.length;
      if (pkgCount < pkgTarget) {
        this.fire(
          { mode: 'package', topic: t.title, desc, ...(keywords ? { keywords } : {}), language: activeLang, replies: pkgReplies },
          'topical',
          t.id,
          simNow,
        );
      }
    }
  }

  private readEvergreenTopics(worldId: string): EvergreenTopicsFile {
    try {
      let text = fs.readFileSync(path.join(this.dataDir, 'worlds', worldId, 'evergreen-topics.json'), 'utf-8');
      if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
      const parsed = JSON.parse(text) as EvergreenTopicsFile;
      return parsed && typeof parsed === 'object' ? parsed : {};
    } catch {
      return {};
    }
  }

  /** 脱钩执行一个补水任务（在飞守卫按 话题×模式）。 */
  private fire(request: BatchRequest, lifespan: 'evergreen' | 'topical', sourceTopicId: number | undefined, simNow: number): void {
    const key = `${request.topic}|${request.mode}`;
    if (this.inflight.has(key)) return;
    const resolved = this.llm.resolve('batch');
    if (!resolved) return;
    this.inflight.add(key);
    void (async () => {
      try {
        const result = await runBatchGeneration(resolved.provider, resolved.model, this.scheduler, this.tuning, request);
        const items: NewInventoryItem[] = [];
        for (const it of result.loose) {
          items.push({
            kind: 'loose',
            lifespan,
            topic: request.topic,
            shape: it.shape,
            stance: it.stance,
            ...(it.genre ? { genre: it.genre } : {}),
            text: it.text,
            language: request.language,
            ...(sourceTopicId !== undefined ? { sourceTopicId } : {}),
          });
        }
        if (result.pkg) {
          items.push({
            kind: 'package',
            lifespan,
            topic: request.topic,
            shape: 'standalone',
            stance: result.pkg.stance,
            text: result.pkg.text,
            pkg: result.pkg,
            language: request.language,
            ...(sourceTopicId !== undefined ? { sourceTopicId } : {}),
          });
        }
        const n = this.store.insertInventoryItems(items, simNow);
        // 审计带上生成请求全文与入库条目全文（观测面板要能看到具体补了什么，不止 meta 统计）。
        this.trace.emitAgentLog({
          at: Date.now(),
          simTime: simNow,
          kind: 'batch',
          taskLabel: `Batch:${request.topic}(${request.mode})`,
          summary: `补水入库 ${n} 条（${lifespan}）`,
          detail: JSON.stringify({
            request,
            userMessage: buildBatchUserMessage(request, this.tuning),
            inserted: n,
            looseCount: result.loose.length,
            hasPackage: !!result.pkg,
            items: items.map((it) => ({
              kind: it.kind,
              shape: it.shape,
              stance: it.stance,
              ...(it.genre ? { genre: it.genre } : {}),
              text: it.text,
              ...(it.pkg ? { pkg: it.pkg } : {}),
            })),
          }),
        });
        logger.info(`📦 库存补水 ${request.topic}(${request.mode})：入库 ${n} 条`);
      } catch (err) {
        logger.warn(`库存补水失败 ${key}（下轮水位检查重试）：${String(err)}`);
      } finally {
        this.inflight.delete(key);
      }
    })();
  }
}
