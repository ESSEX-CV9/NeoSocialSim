import type { Entity, DrivenAccount } from './types.js';
import type { TuningService } from '../tuning/tuning-service.js';
import { derivePersona, deriveBehavior, deriveActiveHours } from './derive-npc.js';

export class EntityRegistry {
  private entities = new Map<string, Entity>();

  /** 注册一个被驱动账号：性格细项 / 行为参数 / 活跃曲线由档案经 TuningService 派生。 */
  register(account: DrivenAccount, tuning: TuningService): Entity {
    const p = account.profile;
    const persona = derivePersona(p, tuning);
    const entity: Entity = {
      id: account.userId,
      profile: {
        userId: account.userId,
        handle: p.handle,
        displayName: account.displayName,
        drivingMode: p.drivingMode,
        alignment: p.alignment,
        persona,
        interests: p.interests ?? [],
        factions: p.factions ?? [],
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
