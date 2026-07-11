import type { BandExampleGenre } from '@socialsim/shared';
import type { LLMScheduler } from '../llm/scheduler.js';
import type { LlmResolver } from '../llm/registry.js';
import type { ApiClient } from '../api-client.js';
import type { EngineCtx } from '../systems/sm/engine-ctx.js';
import type { ReplyIntent } from '../state/inner-state.js';
import type { ContentRequest, ContentSource, RenderedContent } from './types.js';
import { runContextAssembly } from '../agents/ca.js';
import { runRpGeneration, type RpMediaTools } from '../agents/rp.js';
import { MediaSession, createMediaToolExecutor } from '../llm/media-tools.js';
import { MediaVision } from '../llm/vision.js';
import { buildPersonaPrompt, readCharacterProfile, type PromptTarget } from '../prompt/persona-prompt.js';
import { resolveAgentOverride } from '../prompt/agent-prompt-config.js';
import { assembleLiveContext } from '../prompt/live-context.js';
import { dossierFor } from '../state/player-profile.js';
import { pickPostTopic } from '../systems/sm/topic-registry.js';
import { req } from '../systems/sm/util.js';

/**
 * 大模型实时生成内容来源（设计 §5.1 / §6.4 的「实时单独生成」实现）：装配近期窗口 → CA 备料 → RP 生成。
 * 上下文按 docs/llm-layer/m5-context-assembly.md §3.1 组装：必给块（自我时间线/近身事件/串上文/当下语境）
 * 由确定性代码厚给；CA 只找近期窗口之外的增量。回写 Status 在互动时机单独走。
 * CA / RP 各按自己的调用环节配置解析模型（作者可给备料配便宜档、给内容生成配最强模型）。
 * 无 worldId / token / rp 环节无可用模型时安全返回 null（调用方按 degradePolicy 降级）。
 */

const INTENT_EN: Record<ReplyIntent, string> = {
  attack: 'hit back (hostile)',
  mock: 'mock / meme it',
  support: 'support / cheer',
  earnest: 'discuss in earnest',
};

/**
 * 任务块按驱动模式分两档（设计 §3.1 任务块约定，导出供冒烟断言；脚手架英文、引用内容原文保留）：
 * - 纯 LLM：只交代触发源（事实），不带立场指令、不带形态指令——发不发、怎么发她自己决定。
 * - 半 LLM：必须携带确定性立场层算出的意图与话题——RP 被告知立场，只把它演丰满，不自行决定敌对与否。
 */
export function buildTask(request: ContentRequest, target?: PromptTarget): string {
  const parent = request.parentPost;
  // 人名统一 昵称 (@handle)（小修②）：只给裸 handle 时 LLM 会拿裸 id 称呼人。
  const who = target ? `${target.displayName ? `${target.displayName} (@${target.handle})` : `@${target.handle}`} ` : '';
  if (request.entity.profile.drivingMode === 'pure_llm') {
    if (parent) {
      return `${who}posted this: 「${parent.text}」 (thread above). Write your reply to it.`;
    }
    return 'It is one of your usual posting moments. Write the post you feel like posting right now.';
  }
  const parts: string[] = [];
  parts.push(parent ? `Reply to ${who}this post: 「${parent.text}」` : 'Write a top-level post.');
  // 形态指令（§5.3）：类别与篇幅由引擎抽样定好，RP 只把它演丰满；配图张数走下面的 media 行 + 工具注入。
  if (request.form) {
    parts.push(`Form: ${request.form.category} (${request.form.desc}); length: ${request.form.lengthTier}.`);
  }
  if (request.intent) {
    parts.push(`Stance: ${INTENT_EN[request.intent]} — the stance is already decided by the engine; act it out fully, never soften or flip it.`);
  }
  if (request.topic) {
    const bound = Object.values(request.topic.bindings);
    parts.push(`Topic: ${request.topic.scene}${bound.length ? `, around ${bound.join('、')}` : ''}.`);
  }
  // 配图/配视频是引擎的形态决定（§6.2）；执行靠注入的媒体工具，任务块只交代要求。不配时无此行也无工具。
  if (request.media) {
    parts.push(
      request.media.kind === 'video'
        ? 'Attach one video: search with search_video, pick with attach_media by candidate number (embeddable sites become a link card appended to your text automatically), then write the text. ' +
            'If nothing fits or ingest fails, post without video — never reference a video you did not attach.'
        : `Attach about ${request.media.count} image(s): pick them with the media tools first (attach_media by candidate number), then write the text. ` +
            'Fewer is fine if nothing fits — but an image you did not attach does not exist, so never reference it in the text.',
    );
  }
  return parts.join('\n');
}

export class LlmContentSource implements ContentSource {
  constructor(
    private llm: LlmResolver,
    private scheduler: LLMScheduler,
    private api: ApiClient,
    private dataDir: string,
    private adminToken: string,
  ) {}

  async render(request: ContentRequest, ctx: EngineCtx, rng: () => number): Promise<RenderedContent | null> {
    const entity = request.entity;
    const worldId = ctx.tuning.worldId;
    if (!worldId || !entity.auth?.token) return null;
    // rp 环节无可用模型则整个跳过（先于 CA 判，别为发不出的内容烧备料 token）。
    const rp = this.llm.resolve('rp');
    if (!rp) return null;
    if (entity.flags.agentBusy) return null; // 防重入：一个 agent 回合正在跑
    entity.flags.agentBusy = true;
    try {
      const parent = request.shape === 'reply' || request.shape === 'quote' ? request.parentPost : undefined;
      const target: PromptTarget | undefined = parent?.authorHandle
        ? {
            userId: parent.authorId,
            handle: parent.authorHandle,
            ...(parent.authorName ? { displayName: parent.authorName } : {}),
          }
        : undefined;

      // 1) 近期窗口装配（必给：自我时间线 + 串上文 + 进行中生活线；近身事件已在 entity.recentEvents）
      const live = await assembleLiveContext(
        {
          api: this.api,
          postById: (id) => ctx.view.postById(id),
          threadReplies: (rootId, limit) => ctx.view.threadReplies(rootId, limit),
        },
        entity,
        ctx.tuning,
        ctx.simNow,
        parent,
      );
      live.lifeLines = ctx.store.listLifeLines(entity.profile.userId);

      const task = buildTask(request, target);

      // 2) CA 备料（长尾检索）：必给全量已知信息，明示窗口边界；ca 环节无可用模型/失败 → 无料生成。
      //    对方有玩家档案则随简报入 CA（按层级与关系证据筛后进材料，m5-player-presence.md §2.3）。
      let material = '';
      const ca = this.llm.resolve('ca');
      if (ca) {
        const dossier = target ? dossierFor(this.dataDir, worldId, target.handle, target.displayName) : undefined;
        try {
          const r = await runContextAssembly(ca.provider, ca.model, this.scheduler, this.api, this.adminToken, ctx.tuning, ctx.store, {
            entity,
            personaText: readCharacterProfile(this.dataDir, worldId, entity.profile.handle),
            live,
            taskDetail: task,
            ...(dossier ? { counterpartDossier: dossier } : {}),
            ...(target ? { counterpartFamiliarity: entity.relationships.get(target.userId)?.salience ?? 0 } : {}),
          }, { trace: ctx.trace, simNow: ctx.simNow });
          material = r.material;
        } catch (err) {
          ctx.log(`CA 备料失败 @${entity.profile.handle}（继续无料生成）：${String(err)}`);
        }
      }

      // 3) 下行桥拼角色提示词（含近期窗口必给块；例帖库全量分组渲染、本次体裁组在前）
      //    作者覆盖 'rp'（系统 + 用户指令 + 媒体工具说明）解析一次，喂给系统提示词与 RP 生成两处。
      const ovRp = resolveAgentOverride(this.dataDir, worldId, 'rp');
      const genre: BandExampleGenre = request.shape === 'reply' ? '回复' : request.shape === 'quote' ? '引用' : '帖子';
      const prompt = buildPersonaPrompt(this.dataDir, worldId, entity, task, ctx.tuning, target, { live, genre }, ovRp);

      // 4) RP 生成。媒体工具注入闸（§6.2）：纯 LLM 恒注入（配不配归她）；
      //    半 LLM 仅当引擎的动作请求带 media 字段时注入——不注入则无从配图，不写"不要配图"式叮嘱。
      const maxTokens = req<number>(ctx.tuning, 'context.rp.maxOutputTokens');
      let media: RpMediaTools | undefined;
      if (entity.profile.drivingMode === 'pure_llm' || request.media) {
        const session = new MediaSession();
        media = {
          executor: createMediaToolExecutor(this.api, ctx.tuning, session, {
            store: ctx.store,
            uid: entity.profile.userId,
            vision: new MediaVision(this.llm, this.api, ctx.tuning),
            // 直接看图（§6.4 第 4 层）：作者开关 + 本次写手模型带能看图标记
            directVision: this.llm.media().directVision && rp.vision === true,
            // 视频工具（m5-behavior-parity §3）：纯 LLM 恒有；半 LLM 只在形态抽中"视频帖"时递进去
            includeVideo: entity.profile.drivingMode === 'pure_llm' || request.media?.kind === 'video',
          }),
          session,
          toolContext: { token: entity.auth.token, adminToken: this.adminToken, userId: entity.profile.userId, handle: entity.profile.handle },
          maxSteps: req<number>(ctx.tuning, 'context.rp.maxSteps'),
        };
      }
      const gen = await runRpGeneration(rp.provider, rp.model, this.scheduler, prompt.system, material, maxTokens, media, ovRp);
      if (!gen) return null;
      const out: RenderedContent = { text: gen.text, source: 'llm', ...(gen.mediaIds.length ? { mediaIds: gen.mediaIds } : {}) };
      // 话题标记（L5-3 遗留）：回复沿父帖话题；顶层帖由引擎就近判定，好让库存回复挂靠。
      if (request.topic) {
        out.topic = request.topic;
        out.scene = request.topic.scene;
      } else if (request.shape === 'standalone' && ctx.topics) {
        const scene = pickPostTopic(ctx.topics, entity.profile.factions, entity.profile.interests, ctx.rivals, gen.text);
        if (scene) {
          out.scene = scene;
          out.topic = { scene, bindings: {} };
        }
      }
      return out;
    } catch (err) {
      ctx.log(`LLM 生成失败 @${entity.profile.handle}：${String(err)}`);
      return null;
    } finally {
      entity.flags.agentBusy = false;
    }
  }
}
