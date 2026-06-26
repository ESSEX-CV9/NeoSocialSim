/**
 * LLM 成品帖补水：在 tick 之外异步跑，把低水位的缓冲键用 LLM 调用补满。
 * 候选键 = 演员们实际会用到的场景（factions）对应的 standalone 场景池（有 作品 维度；无场景的水贴留给模板）。
 * 与发帖完全解耦——发帖永远同步、零延迟从缓冲池取（取不到落确定性兜底），本系统在后台按水位慢慢填。
 * 移植自 sim-lab/src/engine/systems/refill-system.ts（generatePosts 由 SandboxLlm 提供）。
 */
import { get } from '../tuning.js';
import { poolShape } from '../../content-pool/assembler.js';
import { bufferKey } from '../content-buffer.js';
import type { World } from '../backend.js';
import type { SandboxLlm } from '../llm-service.js';

interface RefillKey {
  scene: string;
  mode: string;
  key: string;
}

/** 候选补水键：演员 factions 覆盖到的场景的 standalone 池（按 场景|模式 去重）。 */
export function candidateKeys(world: World): RefillKey[] {
  const activeScenes = new Set(world.npcs.flatMap((n) => n.profile.factions));
  const seen = new Set<string>();
  const out: RefillKey[] = [];
  for (const p of world.pools.pools) {
    if (poolShape(p) !== 'standalone') continue;
    const scene = p.dimensions['作品'];
    if (!scene || !activeScenes.has(scene)) continue; // 无场景=水贴(留模板)；没人用的场景不生成
    const mode = p.dimensions['模式'] ?? '正常讨论';
    const key = bufferKey(scene, mode);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ scene, mode, key });
  }
  return out;
}

/** 跑一轮补水：给水位≤lowThreshold 的键补 batchSize 条；一轮最多补 maxKeysPerPass 个键（控速）。返回新填条数。 */
/** 主开关（master）由 runner 经 llmActive() 把门；本函数只做防御性就绪检查。 */
export async function refillTick(world: World, llm: SandboxLlm, log?: (m: string) => void): Promise<number> {
  if (!llm.configured) return 0;
  const buf = get<{ lowThreshold: number; batchSize: number; maxPerKey: number }>('llm.buffer');
  const maxKeys = get<number>('llm.maxKeysPerPass');
  let filled = 0;
  let usedKeys = 0;
  for (const k of candidateKeys(world)) {
    if (usedKeys >= maxKeys) break;
    if (world.buffer.level(k.key) > buf.lowThreshold) continue;
    usedKeys++;
    const posts = await llm.generatePosts({ scene: k.scene, mode: k.mode, count: buf.batchSize });
    if (posts.length) {
      world.buffer.fill(k.key, posts, buf.maxPerKey);
      filled += posts.length;
      log?.(`🤖 补水 ${k.scene}/${k.mode}：+${posts.length} 条（余 ${world.buffer.level(k.key)}）`);
    }
  }
  return filled;
}
