import path from 'node:path';
import { readFileSync } from 'node:fs';
import type { GmConfig } from '@socialsim/shared';
import { logger } from '../logger.js';

/**
 * 自动导演的世界级配置读取（data/worlds/<id>/gm.json，设计 docs/llm-layer/m5-gm-director.md §6）。
 * 文件即数据：编辑器写、这里每次唤醒检查时现读（改配置即生效，无需重启）；缺文件/坏文件 = 关。
 */
export function readGmConfig(dataDir: string, worldId: string): GmConfig {
  const file = path.join(dataDir, 'worlds', worldId, 'gm.json');
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf-8').replace(/^﻿/, '')) as Partial<GmConfig>;
    return {
      enabled: parsed.enabled === true,
      ...(typeof parsed.standingGuidance === 'string' && parsed.standingGuidance.trim()
        ? { standingGuidance: parsed.standingGuidance.trim() }
        : {}),
    };
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') logger.warn(`gm.json 读取失败（按关处理）：${String(err)}`);
    return { enabled: false };
  }
}
