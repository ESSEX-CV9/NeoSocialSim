import type { Entity, System, TickContext } from '../ecs/types.js';
import type { ApiClient } from '../api-client.js';
import type { TuningService } from '../tuning/tuning-service.js';
import type { WorldRuntime } from './sm/world-runtime.js';
import type { StatusWritebackQueue } from './status-writeback-queue.js';
import { DmRoundRunner, type DmCtx } from './dm-round.js';
import { isOnline } from './sm/activity.js';
import { req } from './sm/util.js';
import { logger } from '../logger.js';

/**
 * 私信收件调度（设计 docs/m5-behavior-parity.md §4）：私信是最接近传统 chat 的体验，但不保证秒回——
 * 回不回、什么时候回由这里判断，她是有自己生活的人不是待命客服。
 * - 扫描：DM 不写通知表，独立扫会话列表（unread + requests 两箱；服务端已读回执就是水位线——
 *   回完标已读，重启后未读还在、自然重排，零本地持久化）。
 * - 攒批：同会话连续消息在 dm.batchWindowSimMin 内攒着一起看（有新消息就顺延合并，像人回过神来连着回）。
 * - 延迟：在线时段隔 dm.replyDelayMin/MaxSimMin 再回（几分钟到几十分钟，确定性 rng 采样）。
 * - 离线看关系：好感或熟悉度过线的人（她惦记的）睡前也回；其余等她下个在线时段再看。
 * 两档都收（pure_llm / half_llm）；时机判断在这（半 LLM 的"状态机判"即此处），内容归 DmRoundRunner。
 */
interface PendingReply {
  entityId: string;
  convId: number;
  dueAtSim: number;
  lastMsgId: number;
  otherId: string;
  otherHandle: string;
  otherName?: string;
  state?: string;
}

export class DmInbox implements System {
  readonly name = 'DmInbox';
  private lastScanReal = new Map<string, number>();
  private pending = new Map<string, PendingReply>();

  constructor(
    private api: ApiClient,
    private tuning: TuningService,
    private runtime: WorldRuntime,
    /** 会话级依赖（无 LLM 时为 null——私信静默堆着，未读不丢）。 */
    private dmRounds: DmRoundRunner | null,
    private statusQueue: StatusWritebackQueue | null,
  ) {}

  async update(entities: Entity[], tick: TickContext): Promise<void> {
    if (!this.dmRounds) return;
    const simNow = tick.simTime;
    const ctx: DmCtx = { simNow, statusQueue: this.statusQueue, log: (m) => logger.info(m) };

    // ── 扫收件箱（真实时间节流，逐账号）──
    const interval = req<number>(this.tuning, 'dm.scanIntervalRealMs');
    const nowReal = Date.now();
    for (const e of entities) {
      const dm = e.profile.drivingMode;
      if (dm !== 'pure_llm' && dm !== 'half_llm') continue;
      const token = e.auth?.token;
      if (!token) continue;
      if (nowReal - (this.lastScanReal.get(e.profile.userId) ?? 0) < interval) continue;
      this.lastScanReal.set(e.profile.userId, nowReal);
      try {
        await this.scanEntity(e, simNow, tick.tickNumber);
      } catch (err) {
        logger.warn(`私信箱扫描失败 @${e.profile.handle}（下轮再试）：${String(err)}`);
      }
    }

    // ── 到点处理 ──
    const entityById = new Map(entities.map((e) => [e.profile.userId, e]));
    for (const [key, p] of [...this.pending]) {
      if (simNow < p.dueAtSim) continue;
      const entity = entityById.get(p.entityId);
      if (!entity) {
        this.pending.delete(key);
        continue;
      }
      // 离线看关系：她惦记的人（好感/熟悉度过线）睡前也回；其余顺延到下个在线时段。
      if (!isOnline(entity, simNow, this.tuning)) {
        const edge = entity.relationships.get(p.otherId);
        const deep =
          (edge?.affinity ?? 0) >= req<number>(this.tuning, 'dm.offlineReplyAffinity') ||
          (edge?.salience ?? 0) >= req<number>(this.tuning, 'dm.offlineReplySalience');
        if (!deep) {
          const rng = this.runtime.rngFor(`dm-online:${key}:${p.lastMsgId}`, tick.tickNumber);
          p.dueAtSim = this.nextOnlineSim(entity, simNow) + rng() * 20 * 60_000;
          continue;
        }
      }
      this.pending.delete(key);
      this.dmRounds.fireReply(entity, ctx, {
        conversationId: p.convId,
        otherId: p.otherId,
        otherHandle: p.otherHandle,
        ...(p.otherName ? { otherName: p.otherName } : {}),
        ...(p.state ? { state: p.state } : {}),
      });
    }
  }

  /** 扫一个账号的未读会话，排/重排回复计划（冒烟直调）。 */
  async scanEntity(e: Entity, simNow: number, tickNumber: number): Promise<void> {
    const token = e.auth!.token;
    const [unread, requests] = await Promise.all([
      this.api.listConversations(token, 'unread', 20),
      this.api.listConversations(token, 'requests', 20),
    ]);
    for (const conv of [...(unread.items ?? []), ...(requests.items ?? [])]) {
      const c = conv as {
        id: number;
        unreadCount?: number;
        state?: string;
        lastMessage?: { id: number; senderId: number | string; createdAt: number } | null;
        otherParticipant?: { id: number | string; handle: string; displayName?: string };
      };
      if (!c.lastMessage || !c.otherParticipant) continue;
      if (!(c.unreadCount && c.unreadCount > 0) && c.state !== 'request') continue;
      if (String(c.lastMessage.senderId) === e.profile.userId) continue; // 最新是自己说的：不欠回复
      const key = `${e.profile.userId}:${c.id}`;
      const existing = this.pending.get(key);
      if (existing && existing.lastMsgId === c.lastMessage.id) continue; // 已排且没有更新的消息
      // （重）排：最后一条消息 + 攒批窗口 + 在线回复延迟（确定性采样——同一批消息重启后同一时刻回）
      const rng = this.runtime.rngFor(`dm:${key}:${c.lastMessage.id}`, tickNumber);
      const dMin = req<number>(this.tuning, 'dm.replyDelayMinSimMin');
      const dMax = req<number>(this.tuning, 'dm.replyDelayMaxSimMin');
      const delayMs = (dMin + rng() * Math.max(0, dMax - dMin)) * 60_000;
      const dueAtSim = c.lastMessage.createdAt + req<number>(this.tuning, 'dm.batchWindowSimMin') * 60_000 + delayMs;
      this.pending.set(key, {
        entityId: e.profile.userId,
        convId: c.id,
        dueAtSim,
        lastMsgId: c.lastMessage.id,
        otherId: String(c.otherParticipant.id),
        otherHandle: c.otherParticipant.handle,
        ...(c.otherParticipant.displayName ? { otherName: c.otherParticipant.displayName } : {}),
        ...(c.state ? { state: c.state } : {}),
      });
      if (!existing) logger.info(`📥 @${e.profile.handle} 收到 ${c.otherParticipant.displayName ?? '@' + c.otherParticipant.handle} 的私信，${((dueAtSim - simNow) / 60_000).toFixed(0)} 模拟分钟后看`);
    }
  }

  /** 她下一个在线时段的开头（按 activeHours 逐小时找；48 小时内找不到就一小时后再试）。 */
  private nextOnlineSim(entity: Entity, simNow: number): number {
    const hours = entity.schedule.activeHours;
    const d = new Date(simNow);
    const hourStart = new Date(simNow);
    hourStart.setMinutes(0, 0, 0);
    for (let i = 1; i <= 48; i++) {
      const h = (d.getHours() + i) % 24;
      if ((hours[h] ?? 0) > 0) return hourStart.getTime() + i * 3_600_000;
    }
    return simNow + 3_600_000;
  }

  /** 待回队列快照（冒烟断言用）。 */
  pendingSnapshot(): PendingReply[] {
    return [...this.pending.values()];
  }
}
