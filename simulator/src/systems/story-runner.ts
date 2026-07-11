import type { NarrativeEvent, StoryRunRequest, StoryRunResponse } from '@socialsim/shared';
import type { ApiClient } from '../api-client.js';
import type { Entity } from '../ecs/types.js';
import type { LlmResolver } from '../llm/registry.js';
import type { TuningService } from '../tuning/tuning-service.js';
import type { TraceSink } from '../trace/trace-sink.js';
import type { NpcStateStore } from '../state/npc-state-store.js';
import { readNarrative, readConcerns } from '../state/lifeline-baseline.js';
import { listPlayerProfiles } from '../state/player-profile.js';
import { loadTopicDossiers } from './sm/topic-dossier-files.js';
import { resolveContentLanguage } from '../prompt/content-language.js';
import { resolveAgentOverride } from '../prompt/agent-prompt-config.js';
import {
  runStoryAgent,
  runStoryResearch,
  type StoryBriefing,
  type StoryCharacterState,
  type StoryTopicState,
} from '../agents/story.js';
import { readGmConfig } from './gm-config.js';
import { req as reqTuning } from './sm/util.js';
import type { AgentLogEntry } from '../llm/agent-runtime.js';
import { logger } from '../logger.js';

/** 世界级水位键：上次剧情运行的模拟时刻（world_kv；GM 唤醒控制器拿它当节律起点——手动跑过即重置节律）。 */
export const KV_LAST_STORY_RUN = 'story.lastRunAtSim';
/** 近期退潮话题进上下文的条数上限（复活候选，多了没有判断价值）。 */
const RETIRED_IN_CONTEXT = 8;

/**
 * 一条"火了的真人帖"候选（升格为话题的输入，#10）。作者信息以昵称 (@handle) 呈现——盲评：不带
 * 「真人」标记，导演只当是平台上一条正在起势的帖。followers/interactions 是判它够不够格的数值。
 */
export interface HumanPostCandidate {
  postId: string;
  authorHandle: string;
  authorName?: string;
  text: string;
  followers: number;
  interactions: number;
}

/** 本次剧情运行的触发来源（设计 docs/llm-layer/m5-gm-director.md）：手动=编辑器按钮；节律/事件到点/真人帖起势=自动导演。 */
export type StoryTrigger =
  | { kind: 'manual' }
  | { kind: 'cadence'; sinceH: number }
  | { kind: 'event'; dueEvents: NarrativeEvent[] }
  | { kind: 'humanPost'; posts: HumanPostCandidate[] };

/** 最近导演运行摘要的环形记录（world_kv；只是提示词与状态行用的速览，完整过程在 gm_agent_log）。 */
const KV_RECENT_RUNS = 'gm.recentRuns';
const RECENT_RUNS_STORE_CAP = 10;

export interface GmRecentRun {
  atSim: number;
  trigger: string;
  summary: string;
}

export function readGmRecentRuns(store: NpcStateStore): GmRecentRun[] {
  const raw = store.getWorldKv(KV_RECENT_RUNS);
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) ? (parsed as GmRecentRun[]).filter((r) => typeof r?.summary === 'string') : [];
  } catch {
    return [];
  }
}

export function appendGmRecentRun(store: NpcStateStore, entry: GmRecentRun): void {
  const rows = readGmRecentRuns(store);
  rows.push(entry);
  store.setWorldKv(KV_RECENT_RUNS, JSON.stringify(rows.slice(-RECENT_RUNS_STORE_CAP)));
}

/** 自动触发原因块正文（英文脚手架；到点事件的正文保持原语言）。 */
function autoReasonText(trigger: StoryTrigger): string | undefined {
  if (trigger.kind === 'cadence') {
    return `Automatic run — cadence: about ${trigger.sinceH.toFixed(1)} in-world hours have passed since the last story run. Review the world and, if the coming days call for it, arrange what happens next; a quiet stretch is a fine answer.`;
  }
  if (trigger.kind === 'event') {
    return `Automatic run — scheduled events due: the following narrative events have just arrived. Judge their aftermath: whether they set the platform talking (a topic), weigh on someone's mind (a concern), or call for follow-up events.\n${trigger.dueEvents.map((e) => `- 【${e.title}】${e.text}`).join('\n')}`;
  }
  if (trigger.kind === 'humanPost') {
    return `Automatic run — a post is gaining real traction. The following post is drawing genuine engagement on the platform. Consider, ONLY if it truly warrants it, promoting it into a trending topic (build the full dossier, audience words required). Promoting an ordinary user's post is a RARE event — most such posts run their course and fade; do it only when there is a clear reason the platform would latch onto this one. Otherwise leave it be.\n${trigger.posts
      .map((p) => `- ${p.authorName ? `${p.authorName} (@${p.authorHandle})` : `@${p.authorHandle}`}（${p.followers} followers, ${p.interactions} interactions）：「${p.text}」`)
      .join('\n')}`;
  }
  return undefined;
}

/**
 * 剧情推演运行器（设计 docs/llm-layer/m5-story-agent.md）：编辑器手动触发（控制口 /story/run）
 * 与自动导演唤醒（GmDirector，docs/llm-layer/m5-gm-director.md）两条路共用。
 * 备料（世界概况/旁白全量/话题现状/角色近况/lore 索引 + 方针/触发原因/最近运行摘要）→ 跑 story agent →
 * 审计落 gm_agent_log（kind='story'，含 request_research 各趟子循环的完整过程）。照 LifeRunner 的姿势：
 * inflight 守卫防并发重入（手动与自动天然互斥）。
 */
export class StoryRunner {
  private inflight = false;

  constructor(
    private llm: LlmResolver,
    private tuning: TuningService,
    private trace: TraceSink,
    private store: NpcStateStore,
    private api: ApiClient,
    private dataDir: string,
    private adminToken: string,
    /** 当前世界的被驱动实体（story 借第一个的登录态做站内只读；角色近况从这里取）。 */
    private getEntities: () => Entity[],
  ) {}

  /** 同步等待一次剧情推演（控制口手动触发 / GM 唤醒控制器自动触发）。 */
  async runNow(req: StoryRunRequest, simNow: number, trigger: StoryTrigger = { kind: 'manual' }): Promise<StoryRunResponse> {
    if (this.inflight) return { ok: false, error: '上一次剧情推演还在跑' };
    const resolved = this.llm.resolve('story');
    if (!resolved) return { ok: false, error: '「剧情推演」环节没有可用模型（LLM 配置或预算闸）' };
    const worldId = this.tuning.worldId;
    if (!worldId) return { ok: false, error: '世界会话未就绪' };
    const entities = this.getEntities();
    const readToken = entities.find((e) => e.auth?.token)?.auth?.token ?? '';
    const byHandle = new Map(entities.map((e) => [e.profile.handle.toLowerCase(), e.profile.userId]));
    const contentLanguage = resolveContentLanguage(this.tuning.root, worldId, undefined);
    const ov = resolveAgentOverride(this.tuning.root, worldId, 'story');

    this.inflight = true;
    try {
      // ── 备料 ──
      const briefing = await this.assembleBriefing(worldId, simNow, req.guidance, trigger);
      const topicsByTitle = new Map(briefing.topics.map((t) => [t.title, { id: t.id, stage: t.stage }]));
      const researchRuns: Array<{ instruction: string; log: AgentLogEntry[] }> = [];
      const applied: string[] = [];

      const result = await runStoryAgent(
        resolved.provider,
        resolved.model,
        this.tuning,
        briefing,
        {
          api: this.api,
          adminToken: this.adminToken,
          dataDir: this.dataDir,
          worldId,
          nowSim: simNow,
          topicsByTitle,
          knownHandles: new Set(entities.map((e) => e.profile.handle)),
          applied,
          research: async (instruction) => {
            const r = await runStoryResearch(
              resolved.provider,
              resolved.model,
              this.tuning,
              {
                api: this.api,
                store: this.store,
                resolveUserId: (handle) => byHandle.get(handle.toLowerCase()),
                readToken,
                adminToken: this.adminToken,
              },
              instruction,
              contentLanguage,
              ov,
            );
            researchRuns.push({ instruction, log: r.log });
            return r.briefing;
          },
        },
        contentLanguage,
        readToken,
        ov,
      );

      this.store.setWorldKv(KV_LAST_STORY_RUN, String(simNow));
      appendGmRecentRun(this.store, {
        atSim: simNow,
        trigger: trigger.kind,
        summary: (result.applied.join('；') || result.summary || '无操作').slice(0, 200),
      });
      this.trace.emitAgentLog({
        at: Date.now(),
        simTime: simNow,
        kind: 'story',
        taskLabel: `Story:${worldId}`,
        summary: `${trigger.kind === 'manual' ? '' : '[自动]'}${result.applied.join('；') || '无操作'}｜${result.summary.slice(0, 200)}`,
        detail: JSON.stringify({
          guidance: req.guidance ?? null,
          trigger: trigger.kind,
          ...(trigger.kind === 'event' ? { dueEvents: trigger.dueEvents.map((e) => e.title) } : {}),
          ...(trigger.kind === 'humanPost' ? { humanPosts: trigger.posts.map((p) => `@${p.authorHandle}:${p.postId}`) } : {}),
          userMessage: result.userMessage,
          log: result.log,
          research: researchRuns,
          applied: result.applied,
          summary: result.summary,
        }),
      });
      logger.info(`🎬 剧情推演完成（${trigger.kind}）：${result.applied.join('；') || '无操作'}`);
      return { ok: true, applied: result.applied, summary: result.summary };
    } catch (err) {
      this.trace.emitAgentLog({
        at: Date.now(),
        simTime: simNow,
        kind: 'story',
        taskLabel: `Story:${worldId}`,
        summary: `剧情推演失败：${String(err).slice(0, 120)}`,
        detail: JSON.stringify({ guidance: req.guidance ?? null, trigger: trigger.kind, error: String(err) }),
      });
      logger.error('剧情推演失败:', err);
      return { ok: false, error: String(err) };
    } finally {
      this.inflight = false;
    }
  }

  private async assembleBriefing(worldId: string, simNow: number, guidance: string | undefined, trigger: StoryTrigger): Promise<StoryBriefing> {
    // 世界概况（active 端点的 meta 字段集比接口声明宽，按有则用没有则退的姿势取名与简介）
    let worldTitle = worldId;
    let worldDesc = '';
    try {
      const data = (await this.api.get('/api/admin/worlds/active', this.adminToken)) as { meta?: Record<string, unknown> };
      if (typeof data.meta?.name === 'string' && data.meta.name) worldTitle = data.meta.name;
      if (typeof data.meta?.description === 'string') worldDesc = data.meta.description;
    } catch (err) {
      logger.warn(`story 备料：世界概况获取失败（用 id 顶）：${String(err)}`);
    }

    // 一时话题现状：活跃全量 + 近期退潮（复活候选）
    let topics: StoryTopicState[] = [];
    try {
      const dossierNames = new Set(loadTopicDossiers(this.dataDir, worldId).map((d) => d.name));
      const data = (await this.api.getAllTopics(this.adminToken)) as { topics: Array<Record<string, any>> };
      const toState = (t: Record<string, any>): StoryTopicState => ({
        id: Number(t.id),
        title: String(t.title ?? ''),
        description: String(t.description ?? ''),
        heat: typeof t.heat === 'number' ? t.heat : 0,
        stage: String(t.stage ?? ''),
        tags: Array.isArray(t.tags) ? t.tags.filter((x: unknown): x is string => typeof x === 'string') : [],
        hasDossier: dossierNames.has(String(t.title ?? '')),
      });
      const all = (data.topics ?? []).map(toState);
      const live = all.filter((t) => t.stage !== 'retired');
      const retired = all.filter((t) => t.stage === 'retired').sort((a, b) => b.id - a.id).slice(0, RETIRED_IN_CONTEXT);
      topics = [...live, ...retired];
    } catch (err) {
      logger.warn(`story 备料：话题列表获取失败（按无话题继续）：${String(err)}`);
    }

    // 角色近况：被驱动账号的进行中生活线（含私密——导演侧全知）+ 各自的心事档案
    const entities = this.getEntities();
    const characters: StoryCharacterState[] = entities.map((e) => ({
      handle: e.profile.handle,
      displayName: e.profile.displayName,
      lines: this.store
        .listLifeLines(e.profile.userId)
        .map((l) => ({ title: l.title, status: l.status, visibility: l.visibility })),
    }));
    const concerns = entities.map((e) => ({
      handle: e.profile.handle,
      entries: readConcerns(this.dataDir, worldId, e.profile.handle),
    }));

    // 平台人物志（真人玩家档案全文——导演全知，m5-player-presence.md §2.2）。
    const players = listPlayerProfiles(this.dataDir, worldId);

    // lore 索引卡（失败容错为空，照 CA 姿势）
    let loreIndex: { filename: string; summary: string }[] = [];
    try {
      const data = (await this.api.get('/api/admin/lore', this.adminToken)) as { files?: { filename: string; summary: string }[] };
      loreIndex = (data.files ?? []).map((f) => ({ filename: f.filename, summary: f.summary }));
    } catch (err) {
      logger.warn(`story 备料：lore 索引获取失败（继续无索引）：${String(err)}`);
    }

    const lastRaw = this.store.getWorldKv(KV_LAST_STORY_RUN);
    const last = lastRaw !== null ? Number(lastRaw) : NaN;

    // 自动导演的三块（设计 m5-gm-director.md §4）：长期方针（手动与自动都注入）/ 自动触发原因 / 最近运行摘要
    const gm = readGmConfig(this.dataDir, worldId);
    const autoReason = autoReasonText(trigger);
    const recentRuns = readGmRecentRuns(this.store).slice(-reqTuning<number>(this.tuning, 'gm.recentRunsInContext'));

    return {
      ...(guidance?.trim() ? { guidance: guidance.trim() } : {}),
      ...(gm.standingGuidance ? { standingGuidance: gm.standingGuidance } : {}),
      ...(autoReason ? { autoReason } : {}),
      ...(recentRuns.length ? { recentRuns } : {}),
      worldTitle,
      worldDesc,
      narrative: readNarrative(this.dataDir, worldId),
      topics,
      characters,
      ...(players.length ? { players } : {}),
      concerns,
      loreIndex,
      nowSim: simNow,
      sinceLastRunH: Number.isFinite(last) ? (simNow - last) / 3_600_000 : null,
    };
  }
}
