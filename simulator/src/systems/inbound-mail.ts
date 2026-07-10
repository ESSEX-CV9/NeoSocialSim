import type { StatusEvent } from '@socialsim/shared';
import type { Entity } from '../ecs/types.js';
import type { EngineCtx } from './sm/engine-ctx.js';
import type { WorldPost } from './sm/world-view.js';
import { recordNpcEvent } from './status-writeback-queue.js';
import { scheduleCascadeForPost } from './sm/cascade.js';
import { maybeFollowBack } from './sm/follow.js';
import { tierRank, type AttentionTier } from './sm/attention.js';
import { req } from './sm/util.js';
import { logger } from '../logger.js';

/**
 * 送信员：把**引擎外**发生在纯 LLM 账号身上的互动送到她面前（设计 m5-context-assembly §4.1/§4.3）。
 *
 * 分工原则（与引擎内路径互斥，绝无双份）：被驱动账号之间的互动在引擎内发生、进程内直接送达
 * （sm/reply.ts / doLike，带引擎自知的语气标签）；真人与非驱动账号的互动引擎看不见——
 * 唯一可靠的入口是她自己账号的通知流。本模块每 tick 用她的 login-as 票据拉通知、
 * 跳过发起者是被驱动账号的条目（那些引擎路径已记）、其余送达。
 *
 * 水位线：已扫描过的最大通知 id，存内态 flags 随 npc-state.db 持久化（通知 id 单调，
 * 模拟时钟回拨也不乱）。首次扫描（水位线 -1）只立水位不重放历史——开新世界不补发远古；
 * 停机期间攒下的通知重启后全部进近身事件流水，但只为最新一条唤起回合（回合里她看得到全量流水）。
 *
 * 类型映射：reply/quote/mention → 近身事件 + 可唤起 RP 回合（走既有内容盲频率闸）；
 * like → 只进流水（量大不值得逐条判断，与引擎内路径一致）；repost/follow → 流水 + Status 攒批。
 *
 * 真人升档（L5-4 §5.2）：本模块也是"真人到场"的唯一可靠信号口。真人 reply/quote/mention 我的低/中档帖
 * → 把那条串的根升到高档 + 高优先级联补回复（"真人来了这串必须活"）。纯模拟号（pure_sim）也纳入扫描
 * 只为此升档（它们发的正是低档底噪帖）；纯 LLM 号帖本就高档、升档对它是 no-op，但沿用它的既有全扫。
 * 点赞不触发升档（用户定：避免赞一下就冒出假回复）。氛围号顶层帖默认关（ambient.topLevelPostsPerTickPerAccount=0），
 * 底噪顶层帖实为 pure_sim 所发，故驱动号覆盖即完整覆盖当前配置。
 */

interface NotificationItem {
  id: number;
  type: 'reply' | 'quote' | 'mention' | 'like' | 'repost' | 'follow';
  actor: { id: number | string; handle: string; displayName?: string };
  postId: number | null;
  postExcerpt: string | null;
}

/** 可唤起 RP 回合的通知类型（别人对她说了话）。 */
const WAKE_TYPES = new Set(['reply', 'quote', 'mention']);
/**
 * 点赞只进流水不进 Status 批（与引擎内 doLike 路径一致）。被关注不在此列：站外来人（多为真人）
 * 关注是低频高信号事件，值得 Status agent 判一笔；引擎内 NPC 互关量大，由 doFollow 侧按流水处理。
 */
const STATUS_BLIND_TYPES = new Set(['like']);

export async function scanInboundMail(entity: Entity, ctx: EngineCtx): Promise<void> {
  const dm = entity.profile.drivingMode;
  // 纯 LLM：既送近身事件/唤起回合、又检测真人升档；纯模拟号：只为真人升档而扫。其余不扫。
  if (dm !== 'pure_llm' && dm !== 'pure_sim') return;
  const token = entity.auth?.token;
  if (!token) return;

  const scanLimit = req<number>(ctx.tuning, 'context.inbound.scanLimit');
  const maxPages = req<number>(ctx.tuning, 'context.inbound.maxPagesPerScan');
  const watermark = entity.flags.lastSeenNotificationId;

  // 收新条目（新→旧翻页，到水位线为止）
  const fresh: NotificationItem[] = [];
  let cursor: string | undefined;
  try {
    for (let page = 0; page < maxPages; page++) {
      const res = await ctx.api.getNotifications(token, scanLimit, cursor);
      const items = (res.items ?? []) as NotificationItem[];
      if (!items.length) break;
      let reachedWatermark = false;
      for (const it of items) {
        if (watermark >= 0 && it.id <= watermark) { reachedWatermark = true; break; }
        fresh.push(it);
      }
      if (reachedWatermark || !res.nextCursor) break;
      cursor = res.nextCursor;
    }
  } catch (err) {
    logger.warn(`送信员拉通知失败 @${entity.profile.handle}（本 tick 跳过）：${String(err)}`);
    return; // 取数失败不动水位线，下 tick 重试
  }
  if (watermark < 0) {
    // 首次扫描：只立水位（无通知立 0），不重放历史——此后的一切照常送达
    entity.flags.lastSeenNotificationId = fresh.length ? fresh[0]!.id : 0;
    return;
  }
  if (!fresh.length) return;

  const maxId = fresh[0]!.id; // 通知新→旧，第一条即最大 id

  // 旧→新处理，保证流水时间序；唤起候选取最新一条
  fresh.reverse();
  let wake: { ev: StatusEvent; parent: WorldPost } | null = null;
  for (const it of fresh) {
    // 发起者是被驱动账号 → 引擎内路径已送达，跳过（分流去重）
    if (ctx.entityMap.has(String(it.actor.id))) continue;
    // 真人升档（§5.2）：真人 reply/quote/mention 我的帖 → 把那条串升档 + 高优先级联补回复。
    if (WAKE_TYPES.has(it.type) && it.postId !== null) await maybeUpTierThread(entity, ctx, it);
    // 被站外账号（真人/氛围号）关注 → 掷回关（pure_sim 也回——真人关注底噪号能得到回关的真实感）。
    if (it.type === 'follow') {
      await maybeFollowBack(entity, { id: String(it.actor.id), handle: it.actor.handle, ...(it.actor.displayName ? { displayName: it.actor.displayName } : {}) }, ctx);
    }
    // 纯模拟号到此为止（无 RP 回合、不记近身事件；它只为升档与回关而扫）。
    if (dm !== 'pure_llm') continue;
    const ev = await toEvent(it, ctx);
    if (!ev) continue;
    recordNpcEvent(entity, ev.event, ctx.statusQueue, ctx.tuning, !STATUS_BLIND_TYPES.has(it.type));
    if (WAKE_TYPES.has(it.type) && ev.post) wake = { ev: ev.event, parent: ev.post };
  }
  entity.flags.lastSeenNotificationId = maxId;

  if (wake) ctx.rpRounds?.maybeRunReact(entity, wake.ev, wake.parent, ctx);
}

/**
 * 真人升档（§5.2）：真人（外部账号）碰了我这条串 → 把串根升到高档并排一批高优先级联回复。
 * 只抬不降、抬过即幂等（tier 列本身是去重闸）；根不是我们发的（无档位）则不升。
 */
async function maybeUpTierThread(entity: Entity, ctx: EngineCtx, it: NotificationItem): Promise<void> {
  if (!req<boolean>(ctx.tuning, 'attention.upTier.onReply')) return; // 总开关（默认真人回复触发）
  const toTier = req<AttentionTier>(ctx.tuning, 'attention.upTier.toTier');
  const touched = await ctx.view.postById(String(it.postId!));
  if (!touched) return;
  // 找这条串的根：touched 是我的帖→它的 root；touched 是真人的回复→取它回的我帖的 root。
  let rootId: string | undefined;
  if (touched.authorId === entity.profile.userId) rootId = touched.rootId;
  else if (touched.replyToId) rootId = ctx.store.getPostMeta(touched.replyToId)?.rootId ?? touched.replyToId;
  if (!rootId) return;

  const meta = ctx.store.getPostMeta(rootId);
  if (!meta?.authorId) return; // 根不是我们发的 → 无档位可升
  const cur = meta.attentionTier;
  if (cur && tierRank(cur) >= tierRank(toTier)) return; // 已达/超目标 → 幂等，不重复升档与级联

  ctx.store.upTierPost(rootId, toTier);
  const rng = ctx.runtime.rngFor(`uptier:${rootId}`, ctx.tickNumber);
  const delay = req<{ min: number; max: number }>(ctx.tuning, 'attention.upTier.delaySimMin');
  scheduleCascadeForPost({
    store: ctx.store,
    tuning: ctx.tuning,
    rng,
    simNow: ctx.simNow,
    tier: toTier,
    rootPostId: rootId,
    ...(meta.topic?.scene ? { topic: meta.topic.scene } : {}),
    ...(ctx.worldLanguage ? { language: ctx.worldLanguage } : {}),
    countRange: req<[number, number]>(ctx.tuning, 'attention.upTier.reactionCount'),
    firstDelay: delay,
    gap: delay,
  });
  logger.info(`⬆️ 真人升档：串根 ${rootId} → ${toTier}（@${entity.profile.handle} 收到真人 ${it.type}），排级联补回复`);
}

/** 通知条目 → 近身事件（reply/quote/mention 连帖子全文一起取，供唤起回合当上文）。 */
async function toEvent(
  it: NotificationItem,
  ctx: EngineCtx,
): Promise<{ event: StatusEvent; post?: WorldPost } | null> {
  const h = it.actor.handle;
  // 人名统一 昵称 (@handle)（小修②）：上下文里只有裸 id 时 LLM 会拿裸 id 称呼人。
  const who = it.actor.displayName ? `${it.actor.displayName} (@${h})` : `@${h}`;
  let post: WorldPost | undefined;
  if (it.postId !== null) post = await ctx.view.postById(String(it.postId));
  const text = post?.text ?? it.postExcerpt ?? '';
  let kind: StatusEvent['kind'];
  let description: string;
  switch (it.type) {
    case 'reply':
      kind = 'reply_received';
      description = `${who} 回复了你：「${text}」`;
      break;
    case 'quote':
      kind = 'quote_received';
      description = `${who} 引用了你的帖：「${text}」`;
      break;
    case 'mention':
      kind = 'mention_received';
      description = `${who} 在帖子里提到了你：「${text}」`;
      break;
    case 'like':
      kind = 'like_received';
      description = `${who} 赞了你的帖${text ? `：「${text}」` : ''}`;
      break;
    case 'repost':
      kind = 'repost_received';
      description = `${who} 转发了你的帖${text ? `：「${text}」` : ''}`;
      break;
    case 'follow':
      kind = 'follow_received';
      description = `${who} 关注了你`;
      break;
    default:
      return null;
  }
  return {
    event: {
      kind,
      simTime: ctx.simNow,
      description,
      fromUserId: String(it.actor.id),
      fromHandle: h,
      ...(it.postId !== null ? { postId: String(it.postId) } : {}),
    },
    ...(post ? { post } : {}),
  };
}
