import type { LoadedPools, Pool } from '@socialsim/shared';
import { assembleDetailed, seededRng, type AssembleContext } from './assembler.js';
import { WorldRuntime } from '../systems/sm/world-runtime.js';

/**
 * 组装器片段选择冒烟（清单 #15a；纯函数零 fixture）：
 *  A 话题过滤——声明了 `topics` 的片段只在 ctx.topic 命中时可选；无话题语境时一律不可选；
 *    必填槽只剩话题锁定片段且话题不符 → 整条组装失败（宁缺毋滥）；
 *  B novelty 降权——recentlyUsed 命中的片段按 noveltyPenalty 降权（0 = 绝不复读）；
 *  C WorldRuntime 片段账本——noteFragmentsUsed / fragmentUsedWithin 的模拟时间窗口语义。
 * 跑：npm run smoke:assembler -w @socialsim/simulator
 */

let passed = 0, failed = 0;
function ok(cond: boolean, msg: string): void {
  if (cond) { passed++; console.log(`  PASS ${msg}`); }
  else { failed++; console.error(`  FAIL ${msg}`); }
}

const POOLS: LoadedPools = {
  components: {
    表态: [
      { text: '手办真香', topics: ['手办'] },
      { text: '随便聊聊' },
    ],
    仅话题: [{ text: '限定话题句', topics: ['手办'] }],
  },
  grammars: {
    单句: { slots: [{ components: ['表态'] }] },
    锁定: { slots: [{ components: ['仅话题'] }] },
  },
  pools: [],
};
const P_FREE: Pool = { id: 'p-free', dimensions: { 形态: 'standalone' }, grammars: [{ ref: '单句' }] };
const P_LOCKED: Pool = { id: 'p-locked', dimensions: { 形态: 'standalone' }, grammars: [{ ref: '锁定' }] };

function ctxWith(seed: number, extra?: Partial<AssembleContext>): AssembleContext {
  return { pools: POOLS, rng: seededRng(seed), ...extra };
}

/** 多种子跑 N 次收集产出文本。 */
function textsOver(n: number, pool: Pool, extra?: Partial<AssembleContext>): string[] {
  const out: string[] = [];
  for (let s = 1; s <= n; s++) {
    const r = assembleDetailed(pool, ctxWith(s, extra));
    if (r) out.push(r.text);
  }
  return out;
}

console.log('A. 话题过滤（Fragment.topics）');
{
  const noTopic = textsOver(30, P_FREE);
  ok(noTopic.length === 30 && noTopic.every((t) => t === '随便聊聊'), 'A1 无话题语境：话题锁定片段一律不可选');
  const withTopic = textsOver(30, P_FREE, { topic: '手办' });
  ok(withTopic.includes('手办真香') && withTopic.includes('随便聊聊'), 'A2 话题命中：锁定片段进入候选与通用片段同抽');
  const wrongTopic = textsOver(30, P_FREE, { topic: '通勤' });
  ok(wrongTopic.every((t) => t === '随便聊聊'), 'A3 话题不符：锁定片段仍不可选');
  ok(assembleDetailed(P_LOCKED, ctxWith(1)) === null, 'A4 必填槽只剩话题锁定片段且无话题 → 整条组装失败');
  ok(assembleDetailed(P_LOCKED, ctxWith(1, { topic: '手办' }))?.text === '限定话题句', 'A5 话题命中后同一池组装成功');
}

console.log('B. novelty 降权');
{
  const fresh = textsOver(20, P_FREE, {
    topic: '手办',
    recentlyUsed: (t) => t === '手办真香',
    noveltyPenalty: 0,
  });
  ok(fresh.length === 20 && fresh.every((t) => t === '随便聊聊'), 'B1 penalty=0：窗口内用过的片段绝不复读');
  const noPenalty = textsOver(20, P_FREE, { topic: '手办', recentlyUsed: (t) => t === '手办真香' });
  ok(noPenalty.includes('手办真香'), 'B2 未提供 noveltyPenalty：recentlyUsed 不生效（向后兼容）');
}

console.log('C. WorldRuntime 片段账本');
{
  const rt = new WorldRuntime();
  const T = 1_000_000;
  const W = 1_800_000; // 30 模拟分钟
  rt.noteFragmentsUsed(['手办真香'], T, W);
  ok(rt.fragmentUsedWithin('手办真香', T + W - 1, W), 'C1 窗口内 → 近期用过');
  ok(!rt.fragmentUsedWithin('手办真香', T + W + 1, W), 'C2 出窗口 → 不再降权');
  ok(!rt.fragmentUsedWithin('没用过的', T, W), 'C3 没用过的片段不受影响');
}

console.log(`\n${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
