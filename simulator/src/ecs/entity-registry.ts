import type { Entity, DrivenAccount } from './types.js';
import type { TuningService } from '../tuning/tuning-service.js';
import type { PostingArchetype } from '../state/inner-state.js';
import { emptyRuntimeFlags, initActivity } from '../state/inner-state.js';
import { initParams } from '../state/param-engine.js';
import { derivePersona, deriveBehavior, deriveActiveHours } from './derive-npc.js';

const ARCHETYPES: readonly PostingArchetype[] = ['kol', 'active', 'regular', 'lurker'];

export class EntityRegistry {
  private entities = new Map<string, Entity>();

  /**
   * 注册一个被驱动账号：性格细项 / 行为参数 / 活跃曲线由档案经 TuningService 派生；
   * 运行时内态（mood/关系/记忆/活动…）以"新 NPC"默认初始化（mood=persona 派生 baseline），
   * 随后由 NpcStateStore 用 npc-state.db 的持久态覆盖（有行）或保留此默认（无行）。
   */
  register(account: DrivenAccount, tuning: TuningService): Entity {
    const p = account.profile;
    const persona = derivePersona(p, tuning);
    const archetype: PostingArchetype = ARCHETYPES.includes(p.postingArchetype as PostingArchetype)
      ? (p.postingArchetype as PostingArchetype)
      : 'regular';
    const entity: Entity = {
      id: account.userId,
      profile: {
        userId: account.userId,
        handle: p.handle,
        displayName: account.displayName,
        drivingMode: p.drivingMode,
        degradePolicy: p.degradePolicy ?? 'degrade',
        ...(typeof p.language === 'string' && p.language.trim() ? { language: p.language.trim() } : {}),
        alignment: p.alignment,
        persona,
        archetype,
        interests: p.interests ?? [],
        factions: p.factions ?? [],
        ...(p.follows?.length ? { follows: p.follows } : {}),
        ...(p.initialRelations?.length ? { initialRelations: p.initialRelations } : {}),
        stances: p.stances ?? {},
        ...(p.poolAffinities !== undefined ? { poolAffinities: p.poolAffinities } : {}),
      },
      schedule: {
        activeHours: deriveActiveHours(p, tuning),
        nextActionAt: 0,
      },
      behavior: deriveBehavior(persona, p, tuning),
      emotion: { mood: 'neutral', intensity: 0.5 },
      topicInterest: { topicWeights: new Map() },
      mood: initParams(p.handle, persona, tuning),
      relationships: new Map(),
      memory: [],
      sceneSeen: new Map(),
      activity: initActivity(0),
      recentEvents: [],
      scheduleOverride: null,
      recentForms: [],
      vars: {},
      varLog: [],
      flags: emptyRuntimeFlags(),
    };
    this.entities.set(account.userId, entity);
    return entity;
  }

  get(id: string): Entity | undefined {
    return this.entities.get(id);
  }

  getAll(): Entity[] {
    return [...this.entities.values()];
  }

  count(): number {
    return this.entities.size;
  }
}
