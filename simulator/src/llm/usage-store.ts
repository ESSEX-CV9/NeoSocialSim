import path from 'node:path';
import { mkdirSync } from 'node:fs';
import Database from 'better-sqlite3';
import { logger } from '../logger.js';

/**
 * LLM 用量账本（设计 docs/llm-layer/m5-llm-usage-budget.md §2）：实例级 SQLite data/llm-usage.db。
 * 钱跟 API key 走、key 是实例级资产（跨世界共用），所以账本实例级、行带 worldId 归因。
 * 一次成功调用一行；失败调用无 usage 不记。模拟器是唯一写者（WAL）；编辑器后端照 sim-trace.db
 * 先例只读直连。时间口径一律真实时间（钱是现实世界的，模拟时钟无关）。
 */

export interface UsageRecord {
  /** 真实时间（unix 毫秒）。 */
  at: number;
  worldId: string | null;
  providerId: string;
  model: string;
  role: string;
  inputTokens: number;
  outputTokens: number;
}

/** 真实本地自然日（YYYY-MM-DD）；聚合与每日预算都按它。 */
export function localDay(atMs: number): string {
  const d = new Date(atMs);
  const p = (n: number): string => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

/** 按模型聚合的 token 量。 */
export interface ModelTokens {
  model: string;
  inputTokens: number;
  outputTokens: number;
}

export class UsageStore {
  private db: Database.Database | null = null;
  private insertStmt: Database.Statement | null = null;

  constructor(private dataDir: string) {}

  private open(): Database.Database | null {
    if (this.db) return this.db;
    try {
      mkdirSync(this.dataDir, { recursive: true });
      const db = new Database(path.join(this.dataDir, 'llm-usage.db'));
      db.pragma('journal_mode = WAL');
      db.exec(`
        CREATE TABLE IF NOT EXISTS usage_call (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          at INTEGER NOT NULL,
          day TEXT NOT NULL,
          world_id TEXT,
          provider_id TEXT NOT NULL,
          model TEXT NOT NULL,
          role TEXT NOT NULL,
          input_tokens INTEGER NOT NULL,
          output_tokens INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_usage_day ON usage_call (day);
        CREATE INDEX IF NOT EXISTS idx_usage_provider_at ON usage_call (provider_id, at);
      `);
      if ((db.pragma('user_version', { simple: true }) as number) < 1) {
        db.pragma('user_version = 1'); // v1=usage_call
      }
      this.insertStmt = db.prepare(`
        INSERT INTO usage_call (at, day, world_id, provider_id, model, role, input_tokens, output_tokens)
        VALUES (@at, @day, @worldId, @providerId, @model, @role, @inputTokens, @outputTokens)
      `);
      this.db = db;
      logger.info(`LLM 用量账本就绪：${path.join(this.dataDir, 'llm-usage.db')}`);
      return db;
    } catch (err) {
      logger.error('LLM 用量账本打开失败（本次运行不记账）:', err);
      return null;
    }
  }

  /** 记一笔调用（失败静默——记账绝不阻塞调用链）。 */
  record(row: UsageRecord): void {
    if (!this.open() || !this.insertStmt) return;
    try {
      this.insertStmt.run({ ...row, day: localDay(row.at) });
    } catch (err) {
      logger.error('LLM 用量记账失败:', err);
    }
  }

  /** 某供应商某自然日的按模型 token 聚合（每日预算判断用）。 */
  tokensByModelOnDay(providerId: string, day: string): ModelTokens[] {
    const db = this.open();
    if (!db) return [];
    try {
      return db.prepare(
        `SELECT model, SUM(input_tokens) AS inputTokens, SUM(output_tokens) AS outputTokens
         FROM usage_call WHERE provider_id = ? AND day = ? GROUP BY model`,
      ).all(providerId, day) as ModelTokens[];
    } catch {
      return [];
    }
  }

  /** 某供应商自某时刻起的按模型 token 聚合（总额预算判断用）。 */
  tokensByModelSince(providerId: string, sinceMs: number): ModelTokens[] {
    const db = this.open();
    if (!db) return [];
    try {
      return db.prepare(
        `SELECT model, SUM(input_tokens) AS inputTokens, SUM(output_tokens) AS outputTokens
         FROM usage_call WHERE provider_id = ? AND at >= ? GROUP BY model`,
      ).all(providerId, sinceMs) as ModelTokens[];
    } catch {
      return [];
    }
  }

  close(): void {
    this.db?.close();
    this.db = null;
    this.insertStmt = null;
  }
}
