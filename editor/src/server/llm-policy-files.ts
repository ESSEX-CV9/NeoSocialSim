import path from 'node:path';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { normalizeLlmPolicy, type LlmWorldPolicy } from '@socialsim/shared';

/**
 * 世界级 LLM 策略文件（data/worlds/<id>/llm-policy.json，设计 m5-llm-provider-config §1.5）：
 * 编辑器后端直读写（配置范式，社交站不经手）；模拟器 fs watch 同一文件即热载。
 * 读写都过 shared 的规范化单点。
 */

function policyFile(dataDir: string, worldId: string): string {
  return path.join(dataDir, 'worlds', worldId, 'llm-policy.json');
}

/** 读某世界的策略覆盖（容忍 BOM；无文件/解析失败 = 空对象，全跟随全局）。 */
export async function readLlmPolicy(dataDir: string, worldId: string): Promise<LlmWorldPolicy> {
  try {
    const raw = (await readFile(policyFile(dataDir, worldId), 'utf-8')).replace(/^﻿/, '');
    return normalizeLlmPolicy(JSON.parse(raw));
  } catch {
    return {};
  }
}

/** 写某世界的策略覆盖（整文件替换，规范化落盘、临时文件+rename、无 BOM）。返回落盘后的规范形态。 */
export async function writeLlmPolicy(dataDir: string, worldId: string, raw: unknown): Promise<LlmWorldPolicy> {
  const policy = normalizeLlmPolicy(raw);
  const file = policyFile(dataDir, worldId);
  await mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  await writeFile(tmp, JSON.stringify(policy, null, 2), 'utf-8'); // 无 BOM（给 Node 读的 JSON）
  await rename(tmp, file);
  return policy;
}
