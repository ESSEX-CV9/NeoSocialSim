import type { LoadedPools } from '@socialsim/shared';
import { get } from './tuning';
import { World } from './world';
import { SIM_MS_PER_HOUR, SIM_MS_PER_MINUTE } from './util';
import {
  decayMood,
  applyMoodEvent,
  applyEnergyDynamics,
  applyBoredomDynamics,
  resetBoredom,
  spendEnergy,
  energyThresholds,
  energyCosts,
} from './systems/mood-system';
import { expireMemory } from './systems/memory-system';
import { decaySceneSeen } from './systems/topic-system';
import { decaySalience } from './systems/relationship-system';
import {
  isOnline,
  isAgentDriven,
  pBrowsingToComposing,
  lurkingWakeProb,
  boredomWakeFloor,
  setState,
  stateExpired,
} from './systems/activity-system';
import { composeTopPost } from './systems/posting-system';
import { beefReply, browseAndReact, watchThread } from './systems/reply-system';
import { assembleFrom, selectPool } from './content';
import type { NpcRuntime, WorldSnapshot } from './types';

/**
 * 引擎编排器：每 tick 推进模拟时钟 → 逐 NPC 做维护（mood/memory/关系衰减）→ 跑 Activity FSM。
 * FSM 在各状态调用行为系统（posting/reply/beef）。这是把状态机与内容组装拼起来的总装处。
 */
export class Engine {
  readonly world: World;
  private log: string[] = [];

  constructor(pools: LoadedPools) {
    this.world = new World(pools);
  }

  /** 推进一个 tick，返回该 tick 的世界快照。 */
  tick(): WorldSnapshot {
    this.log = [];
    const step = get<number>('clock.stepSimMs');
    this.world.tick++;
    this.world.simTime += step;
    const simMinutes = step / SIM_MS_PER_MINUTE;
    const simHours = step / SIM_MS_PER_HOUR;

    for (const npc of this.world.npcs) {
      this.maintain(npc, simMinutes, simHours);
      this.stepFsm(npc);
    }
    this.checkDeadPosts();
    this.world.decaySceneHeat(simMinutes);
    return this.snapshot();
  }

  /** 死帖判定：讨论顶层帖过 deadPostAfterMin 仍零互动 → 作者吃 ownPostDead（情绪/自信往下）。每帖只判一次。 */
  private checkDeadPosts(): void {
    const w = this.world;
    const afterMs = get<number>('reaction.deadPostAfterMin') * SIM_MS_PER_MINUTE;
    for (const p of w.posts) {
      if (p.deadChecked || p.shape !== 'standalone' || !p.topic) continue;
      if (w.simTime - p.createdAt < afterMs) continue;
      p.deadChecked = true;
      if (p.likedBy.size === 0 && p.replyIds.length === 0) {
        const author = w.npcById(p.authorId);
        if (author) {
          applyMoodEvent(author, 'ownPostDead');
          this.log.push(`🪹 ${author.displayName} 的帖没人理，有点失落`);
        }
      }
    }
  }

  /** 每 tick 维护：记忆过期、mood/salience 衰减、attention 超时清理。 */
  private maintain(npc: NpcRuntime, simMinutes: number, simHours: number): void {
    expireMemory(npc, this.world.simTime);
    decaySceneSeen(npc, simMinutes);
    decayMood(npc, simMinutes);
    decaySalience(npc, simHours);
    applyEnergyDynamics(npc, simMinutes); // 活动耗精力、休息回血
    applyBoredomDynamics(npc, simMinutes); // 在线越久越无聊
    if (npc.attention && npc.attention.ttl < this.world.simTime) npc.attention = null;
  }

  private stepFsm(npc: NpcRuntime): void {
    const w = this.world;
    const rng = w.rngFor(npc);
    const log = (m: string) => this.log.push(m);

    // 核心号（agent 驱动）：不走确定性行为，只维护在线态 + 按节律入队一个 agent 回合，由驱动层异步兑现。
    if (isAgentDriven(npc)) {
      this.stepAgentDriven(npc, rng);
      return;
    }

    const online = isOnline(npc, w.simTime);
    const st = npc.activity.state;

    switch (st) {
      case 'Offline':
        if (online) setState(npc, 'Lurking', w.simTime);
        break;

      case 'Lurking':
        if (!online) { setState(npc, 'Offline', w.simTime); break; }
        // 精力没回到"够用"前继续休息（精力继续回血、无聊继续涨），不上线。
        if (npc.mood.energy < energyThresholds().wake) break;
        // 精力够了也不立刻上：由无聊决定（越无聊越可能上）；无聊封顶保底上线。
        if (npc.mood.boredom >= boredomWakeFloor() || rng() < lurkingWakeProb(npc)) {
          setState(npc, 'Browsing', w.simTime);
        }
        break;

      case 'Browsing': {
        if (!online) { setState(npc, 'Lurking', w.simTime); break; }
        if (npc.mood.energy < energyThresholds().tired) { setState(npc, 'Lurking', w.simTime); break; } // 累了下线歇
        if (rng() < pBrowsingToComposing(npc, w.simTime)) { setState(npc, 'Composing', w.simTime); break; }
        const outcome = browseAndReact(w, npc, rng, log);
        // 若回复中被对方激怒，receiveReply 可能已把我切到 Beefing/InThread；否则进入所回的串盯梢。
        if (npc.activity.state === 'Browsing' && outcome.enteredThreadId) {
          setState(npc, 'InThread', w.simTime, { targetPostId: outcome.enteredThreadId });
        }
        break;
      }

      case 'Composing': {
        const posted = composeTopPost(w, npc, rng, log);
        if (posted) { spendEnergy(npc, energyCosts().compose); resetBoredom(npc); } // 发帖耗精力、清无聊
        setState(npc, 'Browsing', w.simTime);
        break;
      }

      case 'InThread': {
        if (!online) { setState(npc, 'Lurking', w.simTime); break; }
        if (npc.mood.energy < energyThresholds().tired) { setState(npc, 'Lurking', w.simTime); break; } // 累了歇
        if (stateExpired(npc, w.simTime)) { setState(npc, 'Browsing', w.simTime); break; }
        const acted = watchThread(w, npc, rng, log);
        // 串里没新动静就退回浏览（避免空盯）。被怼升级由 receiveReply 处理（切到 Beefing）。
        if (!acted && npc.activity.state === 'InThread') setState(npc, 'Browsing', w.simTime);
        break;
      }

      case 'Beefing':
        this.stepBeefing(npc, rng, log);
        break;

      case 'Hyped': {
        if (stateExpired(npc, w.simTime)) { setState(npc, 'Lurking', w.simTime); break; }
        if (npc.mood.energy < energyThresholds().tired) { setState(npc, 'Lurking', w.simTime); break; }
        if (!online) { setState(npc, 'Offline', w.simTime); break; }
        // 亢奋：照常浏览互动（频率天然更高，因为停留在活跃态）。
        browseAndReact(w, npc, rng, log);
        break;
      }

      case 'Tilted':
        if (stateExpired(npc, w.simTime)) { setState(npc, 'Lurking', w.simTime); break; }
        if (!online) setState(npc, 'Offline', w.simTime);
        // 破防：本 MVP 只是冷却、不主动行动，超时自然回 Lurking。
        break;
    }
  }

  /** Beefing 一拍：判输（valence 见底）/ 判赢（对手脱离）/ 超时，否则继续回怼对手。 */
  private stepBeefing(npc: NpcRuntime, rng: () => number, log: (m: string) => void): void {
    const w = this.world;
    if (stateExpired(npc, w.simTime)) {
      setState(npc, 'Browsing', w.simTime);
      npc.attention = null;
      npc.lastBeefEndAt = w.simTime;
      return;
    }

    const floor = get<number>('activity.beef.loseValenceFloor');
    if (npc.mood.valence < floor) {
      applyMoodEvent(npc, 'lostBeef');
      setState(npc, 'Tilted', w.simTime);
      npc.attention = null;
      npc.lastBeefEndAt = w.simTime;
      log(`💀 ${npc.displayName} 撕输了，破防退场`);
      return;
    }

    const oppId = npc.activity.targetUserId;
    const opp = oppId !== undefined ? w.npcById(oppId) : undefined;
    const oppEngaged = !!opp && opp.activity.state === 'Beefing' && opp.activity.targetUserId === npc.profile.userId;
    const winMin = get<number>('activity.beef.winMinDurationMs');
    if (!oppEngaged && w.simTime - npc.activity.enteredAt > winMin) {
      applyMoodEvent(npc, 'wonBeef');
      setState(npc, 'Hyped', w.simTime);
      npc.attention = null;
      npc.lastBeefEndAt = w.simTime;
      log(`🏆 ${npc.displayName} 撕赢了（对手脱离），进入亢奋`);
      return;
    }

    // 不是每 tick 都回怼，按概率，让对线一来一回有节奏、不刷屏。
    if (oppId !== undefined && rng() < get<number>('activity.beef.replyProbPerTick')) {
      beefReply(w, npc, oppId, rng, log);
    }
  }

  /**
   * 核心号（agent 驱动）一拍：只维护在线/休息 + 按发帖节律入队一个 agent 回合，由驱动层异步兑现。
   * 引擎不替它行动、不调 LLM（保持同步 + 浏览器安全）。busy 期间不重复入队。
   */
  private stepAgentDriven(npc: NpcRuntime, rng: () => number): void {
    const w = this.world;
    if (!isOnline(npc, w.simTime)) {
      if (npc.activity.state !== 'Offline') setState(npc, 'Offline', w.simTime);
      return;
    }
    if (npc.activity.state === 'Offline') setState(npc, 'Lurking', w.simTime);
    if (npc.agentBusy) return; // 有回合在跑，等它完成
    if (npc.mood.energy < energyThresholds().tired) {
      setState(npc, 'Lurking', w.simTime); // 累了歇
      return;
    }
    // 从 Lurking 起来：精力够 + 无聊驱动 → 活跃态
    if (npc.activity.state === 'Lurking') {
      if (npc.mood.energy < energyThresholds().wake) return;
      if (!(npc.mood.boredom >= boredomWakeFloor() || rng() < lurkingWakeProb(npc))) return;
      setState(npc, 'Browsing', w.simTime);
    }
    // 在线活跃态：按发帖节律（含档位冷却）决定这拍是否采取一个 agent 回合
    if (rng() < pBrowsingToComposing(npc, w.simTime)) {
      w.agentTurnQueue.push(npc.profile.userId);
      npc.agentBusy = true;
    }
  }

  /**
   * 手动「扔炸弹」：让当前在线、最好战的号发一条挑衅顶层帖，搅动撕逼。返回日志行（UI 追加）。
   * 对应设计里上帝控制台/GM 的事件注入的最小形态。
   */
  injectProvocation(): string[] {
    const lines: string[] = [];
    const log = (m: string) => lines.push(m);
    const w = this.world;
    const online = w.npcs.filter((n) => isOnline(n, w.simTime));
    const pool = online.length ? online : w.npcs;
    const agitator = [...pool].sort((a, b) => b.persona.combativeness - a.persona.combativeness)[0];
    if (!agitator) return lines;
    const rng = w.rngFor(agitator);
    const selected = selectPool(w, agitator, 'standalone', '挑衅', rng);
    if (!selected) { log('（没有可用的挑衅顶层帖池）'); return lines; }
    const content = assembleFrom(w, agitator, selected, rng);
    if (!content) { log('（挑衅帖组装失败）'); return lines; }
    const post = w.addPost({
      authorId: agitator.profile.userId,
      text: content.text,
      shape: 'standalone',
      createdAt: w.simTime,
      rootId: '',
      ...(content.scene !== undefined ? { scene: content.scene } : {}),
      ...(content.mode !== undefined ? { mode: content.mode } : {}),
      trace: { poolId: content.poolId, grammar: content.grammar },
    });
    post.rootId = post.id;
    if (agitator.activity.state === 'Offline' || agitator.activity.state === 'Lurking') {
      setState(agitator, 'Browsing', w.simTime);
    }
    log(`💣 [注入] ${agitator.displayName} 发挑衅帖：「${post.text}」`);
    return lines;
  }

  snapshot(): WorldSnapshot {
    return {
      simTime: this.world.simTime,
      tick: this.world.tick,
      npcs: this.world.npcs,
      posts: this.world.posts,
      log: this.log,
    };
  }
}
