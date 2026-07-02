/**
 * 只读活动世界的 npc-state.db（模拟器独占写；编辑器后端经 WAL 只读——同 trace-reader 的坑与对策：
 * 每次查询新开只读连接、读完即关，不缓存连接）。供时间轴剧情模式与 NPC 生活线页签展示
 * 生活线/发帖意向的运行态；手改运行态不走这里（单写者原则，经模拟器控制口）。
 */
import path from 'node:path';
import { existsSync } from 'node:fs';
import Database from 'better-sqlite3';
import type { LifeIntent, LifeLineEntry, LifeMediaRef } from '@socialsim/shared';

interface LifeLineRow {
  user_id: string;
  id: string;
  title: string;
  status: string;
  started_at: number;
  updated_at: number;
  visibility: string;
  affects_mood: number;
  media_json: string | null;
  archived: number;
  archived_at: number | null;
  archive_summary: string | null;
}

interface LifeIntentRow {
  user_id: string;
  id: string;
  due_at: number;
  note: string;
  line_id: string | null;
  status: string;
  created_at: number;
}

export class NpcStateReader {
  constructor(private dataDir: string) {}

  private open(worldId: string): Database.Database | null {
    const dbPath = path.join(this.dataDir, 'worlds', worldId, 'npc-state.db');
    if (!existsSync(dbPath)) return null;
    return new Database(dbPath, { readonly: true, fileMustExist: true });
  }

  /** 全部角色的生活线（含 userId，renderer 用 npc-profiles 映射回 handle）。 */
  lifelines(worldId: string, includeArchived: boolean): Array<{ userId: string; entry: LifeLineEntry }> {
    let db: Database.Database | null = null;
    try {
      db = this.open(worldId);
      if (!db) return [];
      const where = includeArchived ? '' : 'WHERE archived = 0';
      const rows = db.prepare(`SELECT * FROM life_line ${where} ORDER BY user_id, started_at ASC`).all() as LifeLineRow[];
      return rows.map((r) => ({
        userId: r.user_id,
        entry: {
          id: r.id,
          title: r.title,
          status: r.status,
          startedAt: r.started_at,
          updatedAt: r.updated_at,
          visibility: r.visibility === 'private' ? 'private' : 'public',
          ...(r.affects_mood ? { affectsMood: true } : {}),
          ...(r.media_json ? { media: JSON.parse(r.media_json) as LifeMediaRef[] } : {}),
          ...(r.archived ? { archived: true } : {}),
          ...(r.archived_at !== null ? { archivedAt: r.archived_at } : {}),
          ...(r.archive_summary !== null ? { archiveSummary: r.archive_summary } : {}),
        },
      }));
    } catch {
      return []; // 表尚未建（世界还没被模拟器跑过）等一律容错为空
    } finally {
      if (db) { try { db.close(); } catch { /* ignore */ } }
    }
  }

  /** 全部角色的发帖意向（缺省只列待发）。 */
  intents(worldId: string, status: 'pending' | 'all'): Array<{ userId: string; intent: LifeIntent }> {
    let db: Database.Database | null = null;
    try {
      db = this.open(worldId);
      if (!db) return [];
      const where = status === 'all' ? '' : "WHERE status = 'pending'";
      const rows = db.prepare(`SELECT * FROM life_intent ${where} ORDER BY due_at ASC`).all() as LifeIntentRow[];
      return rows.map((r) => ({
        userId: r.user_id,
        intent: {
          id: r.id,
          dueAt: r.due_at,
          note: r.note,
          ...(r.line_id !== null ? { lineId: r.line_id } : {}),
          status: r.status === 'done' ? 'done' : r.status === 'skipped' ? 'skipped' : 'pending',
          createdAt: r.created_at,
        },
      }));
    } catch {
      return [];
    } finally {
      if (db) { try { db.close(); } catch { /* ignore */ } }
    }
  }
}
