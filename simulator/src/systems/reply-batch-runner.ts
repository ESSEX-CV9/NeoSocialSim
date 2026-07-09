import type { InventoryStance } from '@socialsim/shared';
import type { Entity } from '../ecs/types.js';
import type { ReplyIntent } from '../state/inner-state.js';
import type { LlmResolver } from '../llm/registry.js';
import type { LLMScheduler } from '../llm/scheduler.js';
import type { AmbientRoster } from '../ambient/ambient-roster.js';
import type { AmbientEntry } from '../ambient/types.js';
import type { EngineCtx } from './sm/engine-ctx.js';
import type { WorldPost } from './sm/world-view.js';
import type { Poster, CommitCtx } from './sm/commit.js';
import { commitPost } from './sm/commit.js';
import { commitReplyAndSettle } from './sm/reply.js';
import { maybeBranchReaction } from './sm/cascade.js';
import type { AttentionTier } from './sm/attention.js';
import { renderSimSketch } from './sm/cast.js';
import { modeForIntent } from './sm/content.js';
import { runReplyBatch, type ReplyJob, type ReplyTopicNote } from '../agents/reply-batch.js';
import { languageEnName } from '../prompt/content-language.js';
import { req } from './sm/util.js';
import { logger } from '../logger.js';

/**
 * 回复现写批收集器（v2 §5.4 + §4.1 调用纪律）：级联点火、撕逼/定向接话等 pure_sim 与氛围号的
 * 零散便宜回复攒进当 tick 的一批，tick 末一次批量调用集体写出（每 tick 至多一次调用）。
 * 写的时候看得到父帖原文（及串根），罐头式失配从机制上消失。
 * 批调用失败即这批反应作废（宁缺毋滥，不硬凑罐头），下批照常。
 *
 * 提交侧分两路：sim 说话人走 commitReplyAndSettle（与实时回复同一后果段——精力/记忆/关系/
 * 被回复者收后果）；册内氛围号只 commit + 露脸记账（无内在状态）。
 */

/** 追楼中楼所需的反应引用（点火来源的级联任务；watchThread 等窄环无此，不追）。 */
export interface BranchRef {
  rootPostId: string;
  topic?: string;
  tier: AttentionTier;
  depth: number;
  poolOnly: boolean;
  language?: string;
}

interface SimJob {
  kind: 'sim';
  entity: Entity;
  parent: WorldPost;
  intent: ReplyIntent;
  reaction?: BranchRef;
}
interface AmbientJob {
  kind: 'ambient';
  entry: AmbientEntry;
  poster: Poster;
  parent: WorldPost;
  stance: InventoryStance;
  topic: string;
  reaction?: BranchRef;
}
type PendingJob = SimJob | AmbientJob;

export class ReplyBatchRunner {
  private jobs: PendingJob[] = [];

  constructor(
    private llm: LlmResolver,
    private scheduler: LLMScheduler,
    private roster: AmbientRoster,
  ) {}

  /** batch 环节有没有可用模型（没有则调用方走各自的无 LLM 老路：sim 模板兜底 / 氛围冷着）。 */
  hasLlm(): boolean {
    return !!this.llm.resolve('batch');
  }

  size(): number {
    return this.jobs.length;
  }

  /** 攒一条 sim 说话人的现写任务。超出单批上限返回 false（调用方按作废处理）。 */
  collectSim(entity: Entity, parent: WorldPost, intent: ReplyIntent, ctx: EngineCtx, reaction?: BranchRef): boolean {
    return this.push({ kind: 'sim', entity, parent, intent, ...(reaction ? { reaction } : {}) }, ctx);
  }

  /** 攒一条册内氛围号的现写任务（说话人已由调用方 lease，冷却/防翻脸已记账）。 */
  collectAmbient(entry: AmbientEntry, poster: Poster, parent: WorldPost, stance: InventoryStance, topic: string, ctx: EngineCtx, reaction?: BranchRef): boolean {
    return this.push({ kind: 'ambient', entry, poster, parent, stance, topic, ...(reaction ? { reaction } : {}) }, ctx);
  }

  private push(job: PendingJob, ctx: EngineCtx): boolean {
    const cap = req<number>(ctx.tuning, 'cascade.batchMaxJobs');
    if (this.jobs.length >= cap) return false;
    this.jobs.push(job);
    return true;
  }

  /** tick 末冲批：快照清空 + 一次批量调用 + 逐条提交（脱钩执行不阻塞 tick）。 */
  flush(ctx: EngineCtx, rng: () => number): void {
    if (!this.jobs.length) return;
    const batch = this.jobs;
    this.jobs = [];
    const resolved = this.llm.resolve('batch');
    if (!resolved) {
      logger.warn(`现写批：batch 环节模型不可用，${batch.length} 条反应作废`);
      return;
    }
    void (async () => {
      try {
        // 串根原文（父帖非根时给，让写手知道这串在吵什么）。
        const rootTexts = new Map<string, string>();
        for (const j of batch) {
          if (j.parent.rootId && j.parent.rootId !== j.parent.id && !rootTexts.has(j.parent.rootId)) {
            const root = await ctx.view.postById(j.parent.rootId);
            if (root) rootTexts.set(j.parent.rootId, root.text);
          }
        }
        const jobs: ReplyJob[] = batch.map((j) => {
          const speakerLine =
            j.kind === 'sim'
              ? `${j.entity.profile.displayName} (@${j.entity.profile.handle}) — ${renderSimSketch(j.entity)}`
              : `${j.entry.displayName} (@${j.entry.handle})${j.entry.sketch ? ` — ${j.entry.sketch}` : ''}${
                  j.entry.history?.length ? ` — recent: ${j.entry.history.map((h) => `"${h}"`).join(' / ')}` : ''
                }`;
          const parentWho = j.parent.authorName ? `${j.parent.authorName} (@${j.parent.authorHandle ?? '?'})` : `@${j.parent.authorHandle ?? j.parent.authorId}`;
          const rootText = j.parent.rootId && j.parent.rootId !== j.parent.id ? rootTexts.get(j.parent.rootId) : undefined;
          const lang = j.kind === 'sim' ? j.entity.profile.language ?? ctx.worldLanguage ?? 'zh' : j.entry.language || (ctx.worldLanguage ?? 'zh');
          return {
            speakerLine,
            parentText: `${parentWho}：「${j.parent.text}」`,
            ...(rootText ? { rootText: `「${rootText}」` } : {}),
            stance: j.kind === 'sim' ? j.intent : j.stance,
            topic: j.reaction?.topic ?? (j.kind === 'ambient' ? j.topic : j.parent.scene ?? '(none)'),
            language: languageEnName(lang),
          };
        });
        // 话题资料：批内出现的话题若有档案，把背景与说话习惯给写手（回帖人跟发帖人是同一个圈子）。
        const topicNotes: ReplyTopicNote[] = [];
        const notedTopics = new Set<string>();
        for (const jj of jobs) {
          if (!jj.topic || jj.topic === '(none)' || notedTopics.has(jj.topic)) continue;
          notedTopics.add(jj.topic);
          const dz = ctx.topics?.get(jj.topic)?.dossier;
          if (!dz) continue;
          const parts = [dz.background?.trim(), dz.voice?.trim() ? `圈子说话习惯：${dz.voice.trim()}` : undefined].filter(Boolean);
          if (parts.length) topicNotes.push({ topic: jj.topic, notes: parts.join('\n') });
        }
        const texts = await runReplyBatch(resolved.provider, resolved.model, this.scheduler, ctx.tuning, jobs, topicNotes);
        let committed = 0;
        for (let i = 0; i < batch.length; i++) {
          const text = texts[i];
          if (!text) continue; // 写手跳过（宁缺毋滥）
          const j = batch[i]!;
          const newId = j.kind === 'sim' ? await this.commitSim(j, text, ctx, rng) : await this.commitAmbient(j, text, ctx);
          if (!newId) continue;
          committed++;
          if (j.reaction) maybeBranchReaction(ctx.store, ctx.tuning, rng, j.reaction, newId, ctx.simNow);
        }
        this.roster.persist();
        // 审计：现写批也进 Agent 记录（kind='batch'，与补货同类——都是便宜集体产出）。
        ctx.trace.emitAgentLog({
          at: Date.now(),
          simTime: ctx.simNow,
          kind: 'batch',
          taskLabel: `ReplyBatch:${batch.length}`,
          summary: `现写批 ${batch.length} 条任务，写出 ${texts.filter(Boolean).length} 条、落地 ${committed} 条`,
          detail: JSON.stringify({
            jobs: jobs.map((jj, i) => ({ speaker: jj.speakerLine, stance: jj.stance, topic: jj.topic, parent: jj.parentText, text: texts[i] ?? null })),
          }),
        });
        if (committed) logger.info(`💬 现写批落地 ${committed}/${batch.length} 条回复`);
      } catch (err) {
        logger.warn(`现写批失败（这批 ${batch.length} 条反应作废，下批照常）：${String(err)}`);
      }
    })();
  }

  /** sim 说话人：与实时回复同一后果段（精力/记忆/关系/被回复者收后果）。 */
  private async commitSim(j: SimJob, text: string, ctx: EngineCtx, rng: () => number): Promise<string | null> {
    const topicName = j.reaction?.topic ?? j.parent.topic?.scene;
    const r = await commitReplyAndSettle(
      j.entity,
      j.parent,
      j.intent,
      {
        text,
        source: 'llm',
        ...(topicName ? { scene: topicName, topic: { scene: topicName, bindings: {} } } : {}),
        ...(j.intent ? { mode: modeForIntent(j.intent, ctx.tuning) } : {}),
      },
      ctx,
      rng,
    );
    return r?.id ?? null;
  }

  /** 册内氛围号：commit + 露脸记账（无内在状态、不做情绪结算——与旧补位路径同口径）。 */
  private async commitAmbient(j: AmbientJob, text: string, ctx: EngineCtx): Promise<string | null> {
    const sentiment = j.stance === 'attack' || j.stance === 'mock' ? ('hostile' as const) : j.stance === 'support' ? ('friendly' as const) : ('neutral' as const);
    const cctx: CommitCtx = {
      api: ctx.api,
      tuning: ctx.tuning,
      store: ctx.store,
      trace: ctx.trace,
      runtime: ctx.runtime,
      simNow: ctx.simNow,
      log: ctx.log,
    };
    const r = await commitPost(
      j.poster,
      {
        text,
        shape: 'reply',
        replyToId: j.parent.id,
        rootId: j.parent.rootId,
        scene: j.topic,
        topic: { scene: j.topic, bindings: {} },
        source: 'llm',
        sentiment,
        ...(j.stance !== 'neutral' ? { mode: modeForIntent(j.stance as ReplyIntent, ctx.tuning), intent: j.stance as ReplyIntent } : {}),
      },
      cctx,
    );
    if (!r) return null;
    this.roster.recordPublished(j.entry.userId, text);
    logger.info(`💬 现写批 @${j.entry.handle} 回「${j.topic}」：「${text}」`);
    return r.id;
  }
}
