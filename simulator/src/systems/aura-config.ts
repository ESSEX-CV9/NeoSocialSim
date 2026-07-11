import path from 'node:path';
import { readFileSync } from 'node:fs';
import type { AuraConfig, AuraTier } from '@socialsim/shared';
import { logger } from '../logger.js';

const VALID_TIERS: readonly AuraTier[] = ['realistic', 'gentle', 'protagonist'];

/**
 * 真人玩家册的世界级配置读取（data/worlds/<id>/aura.json，设计 design.md「拟真性防护·光环旋钮」）。
 * 文件即数据：编辑器写、这里每次观察时现读（改档位即生效，无需重启）；缺文件/坏文件 = 空册（谁都不管）。
 * 只保留合法档位的条目，handle 归一化为小写（与 entityMap / getUserPosts 对齐）。
 */
export function readAuraConfig(dataDir: string, worldId: string): AuraConfig {
  const file = path.join(dataDir, 'worlds', worldId, 'aura.json');
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf-8').replace(/^﻿/, '')) as Partial<AuraConfig>;
    const entries: Record<string, AuraTier> = {};
    for (const [handle, tier] of Object.entries(parsed.entries ?? {})) {
      const h = handle.trim().replace(/^@/, '').toLowerCase();
      if (h && VALID_TIERS.includes(tier as AuraTier)) entries[h] = tier as AuraTier;
    }
    return { entries };
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') logger.warn(`aura.json 读取失败（按空册处理）：${String(err)}`);
    return { entries: {} };
  }
}
