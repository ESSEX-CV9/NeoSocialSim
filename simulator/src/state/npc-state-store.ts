import path from 'node:path';
import { mkdirSync } from 'node:fs';
import Database from 'better-sqlite3';
import type { TuningService } from '../tuning/tuning-service.js';
import type { Entity } from '../ecs/types.js';
import type { Activity, Attention, Edge, MemoryEntry, Mood, SceneSeen } from './inner-state.js';
import { applyGapMitigation } from '../systems/sm/maintain.js';
import { logger } from '../logger.js';

/**
 * NPC 运行时内态 sink：把每个被驱动 NPC 的 mood/关系/记忆/话题厌倦/活动/注意/标量
 * 落到该世界独占的 npc-state.db（WAL）。分库原则：内态属模拟器运行时态，绝不进社交站 world.db。
 *
 * 模式同 trace-sink：库随活动世界切换（setWorld 关旧开新），开库失败优雅降级、不中断模拟。
 * 落盘策略：每 NPC 一行 + JSON blob（内态是一棵树、整读整写最省）+ 少量真列供查询/gap-mitigation。
 * 提交防抖按真实时间（I/O 节流，非业务时间）；切世界 / 停止时强制 flush。
 * 启动时按 npc-state.db 行恢复内态并做 Gap Mitigation（停机折算衰减），无行则用 registry 的新 NPC 默认。
 */

interface InnerBlob {
  mood: Mood;
  relationships: [string, Edge][];
  memory: MemoryEntry[];
  sceneSeen: [string, SceneSeen][];
  attention: Attention | null;
  activity: Activity;
  lastPostAt: number;
  lastBeefEndAt: number;
}

interface StateRow {
  user_id: string;
  saved_at_real_ms: number;
  saved_at_sim_ms: number;
  activity_state: string;
  activity_entered_at: number;
  synthetic_followers: number;
  blob: string;
}

export class NpcStateStore {
  private db: Database.Database | null = null;
  private upsertStmt: Database.Statement | null = null;
  private selectStmt: Database.Statement | null = null;
  private worldId: string | null = null;
  private lastFlushRealMs = 0;

  constructor(private dataDir: string, private tuning: TuningService) {}

  /** 切到某世界的内态库；同世界重复调用为 no-op。 */
  setWorld(worldId: string): void {
    if (this.worldId === worldId && this.db) return;
    this.close();
    try {
      const dir = path.join(this.dataDir, 'worlds', worldId);
      mkdirSync(dir, { recursive: true });
      const dbPath = path.join(dir, 'npc-state.db');
      const db = new Database(dbPath);
      db.pragma('journal_mode = WAL');
      db.exec(`
        CREATE TABLE IF NOT EXISTS npc_state (
          user_id TEXT PRIMARY KEY,
          saved_at_real_ms INTEGER NOT NULL,
          saved_at_sim_ms INTEGER NOT NULL,
          activity_state TEXT NOT NULL,
          activity_entered_at INTEGER NOT NULL,
          synthetic_followers INTEGER NOT NULL DEFAULT 0,
          blob TEXT NOT NULL
        );
      `);
      if ((db.pragma('user_version', { simple: true }) as number) < 1) {
        db.pragma('user_version = 1');
      }
      this.upsertStmt = db.prepare(`
        INSERT INTO npc_state
          (user_id, saved_at_real_ms, saved_at_sim_ms, activity_state, activity_entered_at, synthetic_followers, blob)
        VALUES
          (@user_id, @saved_at_real_ms, @saved_at_sim_ms, @activity_state, @activity_entered_at, @synthetic_followers, @blob)
        ON CONFLICT(user_id) DO UPDATE SET
          saved_at_real_ms = excluded.saved_at_real_ms,
          saved_at_sim_ms = excluded.saved_at_sim_ms,
          activity_state = excluded.activity_state,
          activity_entered_at = excluded.activity_entered_at,
          synthetic_followers = excluded.synthetic_followers,
          blob = excluded.blob
      `);
      this.selectStmt = db.prepare('SELECT * FROM npc_state WHERE user_id = ?');
      this.db = db;
      this.worldId = worldId;
      logger.info(`NPC state store bound to ${dbPath}`);
    } catch (err) {
      logger.error(`NPC state store failed to open world ${worldId} (continuing without persistence):`, err);
      this.db = null;
      this.upsertStmt = null;
      this.selectStmt = null;
      this.worldId = null;
    }
  }

  /**
   * 用持久态恢复实体内态并做 Gap Mitigation。
   * 有行：反序列化 blob → 覆盖实体内态 → 按 (realNow - saved_at_real_ms) × scale 折算停机衰减。
   * 无行：保留 registry 初始化的新 NPC 默认，仅把 activity.enteredAt 校到当前 sim 时间。
   * @param scale 当前世界时钟流速（real→sim 倍率），用于把停机的真实时长折算成 sim 时长。
   */
  loadInto(entities: Entity[], simNow: number, scale: number): void {
    const realNow = Date.now(); // gap 折算需真实墙钟流逝，非业务时间
    for (const e of entities) {
      let row: StateRow | undefined;
      try {
        row = this.selectStmt?.get(e.profile.userId) as StateRow | undefined;
      } catch (err) {
        logger.error(`NPC state load failed for ${e.profile.handle}:`, err);
      }
      if (!row) {
        e.activity.enteredAt = simNow;
        continue;
      }
      try {
        const blob = JSON.parse(row.blob) as InnerBlob;
        e.mood = blob.mood;
        e.relationships = new Map(blob.relationships);
        e.memory = blob.memory;
        e.sceneSeen = new Map(blob.sceneSeen);
        e.attention = blob.attention;
        e.activity = blob.activity;
        e.flags.lastPostAt = blob.lastPostAt;
        e.flags.lastBeefEndAt = blob.lastBeefEndAt;
        e.flags.syntheticFollowers = row.synthetic_followers;
        const gapSimMs = Math.max(0, (realNow - row.saved_at_real_ms) * scale);
        applyGapMitigation(e, gapSimMs, simNow, this.tuning);
      } catch (err) {
        logger.error(`NPC state deserialize failed for ${e.profile.handle} (using fresh defaults):`, err);
        e.activity.enteredAt = simNow;
      }
    }
  }

  /** 防抖提交：距上次提交超过 persistence.moodDebounceMs（真实时间）才写盘。force=true 立即写。 */
  flush(entities: Entity[], simNow: number, force = false): void {
    if (!this.db || !this.upsertStmt) return;
    const realNow = Date.now();
    const debounceMs = this.tuning.get<number>('persistence.moodDebounceMs') ?? 30000;
    if (!force && realNow - this.lastFlushRealMs < debounceMs) return;
    this.lastFlushRealMs = realNow;
    try {
      const upsert = this.upsertStmt;
      const tx = this.db.transaction((rows: StateRow[]) => {
        for (const r of rows) upsert.run(r);
      });
      tx(entities.map((e) => this.toRow(e, realNow, simNow)));
    } catch (err) {
      logger.error('NPC state flush failed:', err);
    }
  }

  private toRow(e: Entity, realNow: number, simNow: number): StateRow {
    const blob: InnerBlob = {
      mood: e.mood,
      relationships: [...e.relationships.entries()],
      memory: e.memory,
      sceneSeen: [...e.sceneSeen.entries()],
      attention: e.attention,
      activity: e.activity,
      lastPostAt: e.flags.lastPostAt,
      lastBeefEndAt: e.flags.lastBeefEndAt,
    };
    return {
      user_id: e.profile.userId,
      saved_at_real_ms: realNow,
      saved_at_sim_ms: simNow,
      activity_state: e.activity.state,
      activity_entered_at: e.activity.enteredAt,
      synthetic_followers: Math.round(e.flags.syntheticFollowers),
      blob: JSON.stringify(blob),
    };
  }

  close(): void {
    if (this.db) {
      try { this.db.close(); } catch { /* ignore */ }
    }
    this.db = null;
    this.upsertStmt = null;
    this.selectStmt = null;
    this.worldId = null;
  }
}
