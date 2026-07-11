import path from 'node:path';
import { rmSync, mkdirSync, writeFileSync } from 'node:fs';
import type { NpcParamSetResponse, NpcParamsResponse, NpcProfile, PromptPreviewResponse, PromptRunResponse, PoolPreviewResponse } from '@socialsim/shared';
import { loadConfig } from '../config.js';
import { TuningService } from '../tuning/tuning-service.js';
import { EntityRegistry } from '../ecs/entity-registry.js';
import { describePersonaDims } from './persona-prompt.js';
import { startControlServer, type ControlDeps } from '../control/control-server.js';

/**
 * 提示词预览模块冒烟（纯本地，无需 key）：
 *  describePersonaDims——列出可拨维度，带范围/分档，且命中档随当前值变；
 *  控制接口路由——/preview-prompt 与 /preview-prompt/run 各自委托对、且不被 /preview（内容池）抢路由；
 *  /npc-params 与 /npc-params/set 各自委托对（set 路径更长优先）。
 * 跑：npm run smoke:preview -w @socialsim/simulator
 */

let passed = 0, failed = 0;
function ok(cond: boolean, msg: string): void {
  if (cond) { passed++; console.log(`  PASS ${msg}`); }
  else { failed++; console.error(`  FAIL ${msg}`); }
}

const cfg = loadConfig();
const dataDir = cfg.dataDir;
const WORLD = 'prompt-preview-smoke';
const HANDLE = 'aeri_pv';
const PORT = 5188;
const worldDir = path.join(dataDir, 'worlds', WORLD);
const npcDir = path.join(worldDir, 'npcs', HANDLE);

async function waitReady(): Promise<void> {
  for (let i = 0; i < 40; i++) {
    try {
      const r = await fetch(`http://127.0.0.1:${PORT}/health`);
      if (r.ok) return;
    } catch { /* 还没起，重试 */ }
    await new Promise((res) => setTimeout(res, 25));
  }
  throw new Error('control server 未就绪');
}

async function run(): Promise<void> {
  rmSync(worldDir, { recursive: true, force: true });
  mkdirSync(npcDir, { recursive: true });
  writeFileSync(path.join(npcDir, 'character.yaml'), '人格特质:\n  - 顶流 coser，毒舌营业\n', 'utf-8');
  // 自定义参数（清单 #32）：注册表里加一项、不给下行桥档位——预览应仍给它出滑块。
  writeFileSync(
    path.join(worldDir, 'params.json'),
    JSON.stringify({ params: { qfyl: { displayName: '恰饭压力', range: [0, 100], kind: 'cumulative', baseline: 0, decay: { mode: 'none' }, llmAdjustable: false } } }),
    'utf-8',
  );

  const tuning = new TuningService(dataDir);
  tuning.load(WORLD);
  const profile: NpcProfile = {
    userId: 8001, handle: HANDLE, drivingMode: 'pure_llm', degradePolicy: 'silent',
    alignment: { lawfulness: -60, morality: -20 }, interests: ['cos'], factions: ['coser'],
    chronotype: 'night', postingArchetype: 'kol',
  };
  const reg = new EntityRegistry();
  const e = reg.register({ userId: '8001', displayName: 'Aeri', profile }, tuning);

  // ---- describePersonaDims：可拨维度 + 范围 + 命中档随值变 ----
  e.mood.valence = 70;
  const dimsHigh = describePersonaDims(dataDir, WORLD, e, tuning.params());
  const valence = dimsHigh.find((d) => d.name === 'valence');
  ok(!!valence, 'dims 含运行时心情维度 valence');
  ok(valence?.group === 'mood' && Array.isArray(valence?.range) && valence!.range.length === 2, 'valence 带组别与滑块范围');
  ok(dimsHigh.some((d) => d.group === 'alignment' && d.name === 'lawfulness'), 'dims 含 alignment 维度 lawfulness（范围 ±100）');
  ok((valence?.bands.length ?? 0) > 0 && valence!.bands.some((b) => b.hit), 'valence 有分档且恰命中一档');
  const hitHigh = valence!.bands.findIndex((b) => b.hit);

  // #32：未配下行桥档位的自定义参数也出维度（band 为空、范围取注册表）
  const custom = dimsHigh.find((d) => d.name === 'qfyl');
  ok(!!custom && custom.group === 'mood' && custom.zh === '恰饭压力', 'dims 含未配档的自定义参数 qfyl（清单 #32）');
  ok(custom?.bands.length === 0, '未配下行桥档位的自定义参数 bands 为空');
  ok(custom?.range[0] === 0 && custom?.range[1] === 100, '自定义参数滑块范围取注册表 range');

  e.mood.valence = -70;
  const dimsLow = describePersonaDims(dataDir, WORLD, e, tuning.params());
  const hitLow = dimsLow.find((d) => d.name === 'valence')!.bands.findIndex((b) => b.hit);
  ok(hitHigh !== hitLow, `命中档随当前值变（valence 70→-70：档 ${hitHigh}→${hitLow}）`);

  const align = dimsHigh.find((d) => d.group === 'alignment')!;
  ok(align.range[0] === -100 && align.range[1] === 100, 'alignment 维度滑块范围为 ±100');

  // ---- 控制接口路由：preview-prompt / preview-prompt/run 各自委托；/preview 不被抢 ----
  let previewSeen: string | null = null;
  let runSeen: string | null = null;
  const deps: ControlDeps = {
    boundWorldId: () => WORLD,
    getPools: () => null, // 内容池预览无库 → 空样例（验证 /preview 仍走内容池分支）
    exprVarDefault: () => 0.5,
    optionalProb: () => 0.5,
    previewPrompt: (req) => { previewSeen = req.handle; return Promise.resolve({ system: 'SYS', sections: [{ title: '任务', source: '本次动作', text: req.task ?? '' }], dims: [] }); },
    runPrompt: (req) => { runSeen = req.handle; return Promise.resolve({ text: `RUN:${req.handle}` }); },
    getNpcParams: (req) => ({
      handle: req.handle,
      params: [{ name: 'valence', displayName: '心情', value: 12, range: [-100, 100], kind: 'cumulative', llmAdjustable: true }],
      traits: [{ key: 'socialNeed', base: 40, effective: 55 }],
    }),
    setNpcParam: (req) => (req.name === 'valence' ? { ok: true, value: req.value } : { ok: false, error: `未知参数「${req.name}」` }),
  };
  const server = startControlServer(PORT, deps);
  try {
    await waitReady();
    const base = `http://127.0.0.1:${PORT}`;
    const post = (p: string, body: unknown) => fetch(`${base}${p}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

    const pv = (await (await post('/preview-prompt', { handle: HANDLE, task: '发一条顶层帖' })).json()) as PromptPreviewResponse;
    ok(pv.system === 'SYS' && previewSeen === HANDLE, '/preview-prompt 委托 previewPrompt 并回传');

    const rn = (await (await post('/preview-prompt/run', { handle: HANDLE })).json()) as PromptRunResponse;
    ok(rn.text === `RUN:${HANDLE}` && runSeen === HANDLE, '/preview-prompt/run 委托 runPrompt 并回传');

    const pool = (await (await post('/preview', { pool: { id: 'x', dimensions: {}, grammars: [] } })).json()) as PoolPreviewResponse;
    ok(Array.isArray(pool.samples) && pool.samples.length === 0, '/preview 仍走内容池分支（未被 /preview-prompt 抢路由）');

    // ---- NPC 参数路由：/npc-params 读、/npc-params/set 写（set 不被 /npc-params 抢） ----
    const np = (await (await post('/npc-params', { handle: HANDLE })).json()) as NpcParamsResponse;
    ok(np.handle === HANDLE && np.params[0]?.name === 'valence' && np.traits[0]?.effective === 55, '/npc-params 委托 getNpcParams 并回传参数与细项');
    const setOk = await post('/npc-params/set', { handle: HANDLE, name: 'valence', value: 33 });
    const setBody = (await setOk.json()) as NpcParamSetResponse;
    ok(setOk.status === 200 && setBody.ok === true && setBody.value === 33, '/npc-params/set 委托 setNpcParam（未被 /npc-params 抢路由）');
    const setBad = await post('/npc-params/set', { handle: HANDLE, name: 'nope', value: 1 });
    ok(setBad.status === 400 && ((await setBad.json()) as NpcParamSetResponse).ok === false, '/npc-params/set 未知参数返回 400');
  } finally {
    server.close();
  }
}

run()
  .catch((err) => { console.error(err); failed++; })
  .finally(() => {
    rmSync(worldDir, { recursive: true, force: true });
    console.log(`\n${failed === 0 ? 'OK' : 'FAILED'} — ${passed} passed, ${failed} failed`);
    process.exit(failed === 0 ? 0 : 1);
  });
