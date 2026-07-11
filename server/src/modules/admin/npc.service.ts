import fs from 'node:fs';
import path from 'node:path';
import type { Chronotype, DrivingMode, NpcProfile } from '@socialsim/shared';
import { DRIVING_MODES } from '@socialsim/shared';
import type { WorldManager } from '../../core/world/world-manager.js';
import { NotFoundError } from '../../core/errors/app-error.js';

export type { NpcProfile };

const DRIVING_MODE_KEYS = new Set<string>(DRIVING_MODES.map((m) => m.key));
const CHRONOTYPES = new Set<string>(['early', 'balanced', 'night']);
const ARCHETYPES = new Set<string>(['kol', 'active', 'regular', 'lurker']);
const num = (v: unknown, dflt: number): number => (typeof v === 'number' && Number.isFinite(v) ? v : dflt);

interface NpcProfilesFile {
  profiles: NpcProfile[];
}

export class NpcService {
  constructor(private readonly worldManager: WorldManager) {}

  private profilesPath(): string {
    const ctx = this.worldManager.current();
    return path.join(this.worldManager.getWorldDir(ctx.worldId), 'npc-profiles.json');
  }

  private readAll(): NpcProfile[] {
    const filePath = this.profilesPath();
    if (!fs.existsSync(filePath)) return [];
    const raw = fs.readFileSync(filePath, 'utf-8').replace(/^﻿/, '');
    return (JSON.parse(raw) as NpcProfilesFile).profiles;
  }

  private writeAll(profiles: NpcProfile[]): void {
    const data: NpcProfilesFile = { profiles };
    fs.writeFileSync(this.profilesPath(), JSON.stringify(data, null, 2), 'utf-8');
  }

  list(): NpcProfile[] {
    return this.readAll();
  }

  get(userId: number): NpcProfile {
    const profiles = this.readAll();
    const profile = profiles.find(p => p.userId === userId);
    if (!profile) throw new NotFoundError(`NPC profile for user ${userId} not found`);
    return profile;
  }

  upsert(input: NpcProfile): NpcProfile {
    const { db } = this.worldManager.current();
    const user = db.prepare('SELECT id, handle FROM users WHERE id = ?').get(input.userId) as { id: number; handle: string } | undefined;
    if (!user) throw new NotFoundError(`User ${input.userId} not found`);

    const profiles = this.readAll();
    const idx = profiles.findIndex(p => p.userId === input.userId);
    const drivingMode: DrivingMode = DRIVING_MODE_KEYS.has(input.drivingMode) ? input.drivingMode : 'pure_sim';
    const chronotype: Chronotype = CHRONOTYPES.has(input.chronotype) ? input.chronotype : 'balanced';
    const al = input.alignment ?? { lawfulness: 0, morality: 0 };
    const profile: NpcProfile = {
      userId: input.userId,
      handle: user.handle,
      drivingMode,
      degradePolicy: input.degradePolicy === 'silent' ? 'silent' : 'degrade',
      // 内容语言：非空字符串才落盘（缺省不写，LLM 侧按无处理）。
      ...(typeof input.language === 'string' && input.language.trim() ? { language: input.language.trim() } : {}),
      alignment: { lawfulness: num(al.lawfulness, 0), morality: num(al.morality, 0) },
      interests: input.interests ?? [],
      factions: input.factions ?? [],
      // 初始关注名单：handle 规范化（去 @、裁空白、去重、剔自己）；空数组不落盘。
      ...(Array.isArray(input.follows) && input.follows.length
        ? {
            follows: [...new Set(
              input.follows
                .filter((h): h is string => typeof h === 'string')
                .map((h) => h.trim().replace(/^@/, ''))
                .filter((h) => h && h.toLowerCase() !== user.handle.toLowerCase()),
            )],
          }
        : {}),
      // 初始关系声明：handle 规范化（去 @、剔自己），好感夹 -100..100、熟悉度夹 0..1；空数组不落盘。
      ...(Array.isArray(input.initialRelations) && input.initialRelations.length
        ? {
            initialRelations: input.initialRelations
              .filter((r): r is { handle: string; affinity: number; salience: number } => !!r && typeof r.handle === 'string')
              .map((r) => ({
                handle: r.handle.trim().replace(/^@/, ''),
                affinity: Math.max(-100, Math.min(100, num(r.affinity, 0))),
                salience: Math.max(0, Math.min(1, num(r.salience, 0))),
              }))
              .filter((r) => r.handle && r.handle.toLowerCase() !== user.handle.toLowerCase()),
          }
        : {}),
      chronotype,
      ...(input.postingArchetype !== undefined && ARCHETYPES.has(input.postingArchetype) ? { postingArchetype: input.postingArchetype } : {}),
      ...(input.personaOverrides !== undefined ? { personaOverrides: input.personaOverrides } : {}),
      ...(input.stances !== undefined ? { stances: input.stances } : {}),
      ...(input.poolAffinities !== undefined ? { poolAffinities: input.poolAffinities } : {}),
      ...(Array.isArray(input.activeHours) ? { activeHours: input.activeHours } : {}),
      ...(input.behaviorOverrides !== undefined ? { behaviorOverrides: input.behaviorOverrides } : {}),
    };

    if (idx >= 0) {
      profiles[idx] = profile;
    } else {
      profiles.push(profile);
    }
    this.writeAll(profiles);
    return profile;
  }

  remove(userId: number): void {
    const profiles = this.readAll();
    const idx = profiles.findIndex(p => p.userId === userId);
    if (idx < 0) throw new NotFoundError(`NPC profile for user ${userId} not found`);
    profiles.splice(idx, 1);
    this.writeAll(profiles);
  }
}
