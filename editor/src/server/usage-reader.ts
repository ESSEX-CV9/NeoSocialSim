import path from 'node:path';
import { existsSync } from 'node:fs';
import Database from 'better-sqlite3';

/**
 * LLM 用量账本只读器（data/llm-usage.db，实例级、模拟器独占写）：编辑器「用量」面板的数据源。
 * 照 trace-reader 先例：每次查询开全新只读连接、读完即关（WAL 坑——长期缓存的只读连接会退化为
 * 忽略 -wal 文件）。账本不存在（从没跑过带 LLM 的模拟）返回空集不报错。
 * 钱在读取时不算——面板拿 token 聚合 + llm-config 价格 + 内置资费表自己算（与模拟器同一套共享口径）。
 */

/** 按 (日, 供应商, 模型, 环节, 世界) 聚合的一行。 */
export interface UsageAggRow {
  day: string;
  providerId: string;
  model: string;
  role: string;
  worldId: string | null;
  inputTokens: number;
  outputTokens: number;
  calls: number;
}

export class UsageReader {
  constructor(private dataDir: string) {}

  private dbPath(): string {
    return path.join(this.dataDir, 'llm-usage.db');
  }

  private query<T>(fn: (db: Database.Database) => T, empty: T): T {
    if (!existsSync(this.dbPath())) return empty;
    let db: Database.Database | null = null;
    try {
      db = new Database(this.dbPath(), { readonly: true });
      return fn(db);
    } catch {
      return empty;
    } finally {
      db?.close();
    }
  }

  /** 近 N 个自然日的聚合（含今天）；可按世界筛。 */
  recentDays(days: number, worldId?: string): UsageAggRow[] {
    const n = Math.min(Math.max(days, 1), 90);
    // 下界用本地 N-1 天前的 0 点对应的日期串（day 列本身就是本地自然日）。
    const d = new Date();
    d.setDate(d.getDate() - (n - 1));
    const p = (x: number): string => String(x).padStart(2, '0');
    const fromDay = `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
    return this.query((db) => {
      const cond = worldId ? 'AND world_id = ?' : '';
      const args: unknown[] = worldId ? [fromDay, worldId] : [fromDay];
      return db.prepare(
        `SELECT day, provider_id AS providerId, model, role, world_id AS worldId,
                SUM(input_tokens) AS inputTokens, SUM(output_tokens) AS outputTokens, COUNT(*) AS calls
         FROM usage_call WHERE day >= ? ${cond}
         GROUP BY day, provider_id, model, role, world_id ORDER BY day DESC`,
      ).all(...args) as UsageAggRow[];
    }, []);
  }

  /** 某供应商自某时刻起的按模型聚合（总额进度条用）。 */
  sinceByModel(providerId: string, sinceMs: number): Array<{ model: string; inputTokens: number; outputTokens: number }> {
    return this.query(
      (db) =>
        db.prepare(
          `SELECT model, SUM(input_tokens) AS inputTokens, SUM(output_tokens) AS outputTokens
           FROM usage_call WHERE provider_id = ? AND at >= ? GROUP BY model`,
        ).all(providerId, sinceMs) as Array<{ model: string; inputTokens: number; outputTokens: number }>,
      [],
    );
  }

  /** 账本里出现过的世界 id（筛选下拉用）。 */
  worlds(): string[] {
    return this.query(
      (db) => (db.prepare('SELECT DISTINCT world_id AS w FROM usage_call WHERE world_id IS NOT NULL ORDER BY w').all() as Array<{ w: string }>).map((r) => r.w),
      [],
    );
  }
}
