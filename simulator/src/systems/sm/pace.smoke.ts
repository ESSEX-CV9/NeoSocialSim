import path from 'node:path';
import { rmSync, mkdirSync, writeFileSync } from 'node:fs';
import { loadConfig } from '../../config.js';
import { TuningService } from '../../tuning/tuning-service.js';
import { WorldRuntime } from './world-runtime.js';

/**
 * 内容节奏护栏冒烟（设计 m5-llm-usage-budget.md §5；自带 fixture 现写现清）：
 *  A 令牌桶——起始满桶（burstMinutes 的量）、耗尽即拦、按真实时间回填、封顶不超容量；
 *  B 两桶独立——顶层帖桶空不影响回复桶；
 *  C LLM 透支——borrow 记账不拦、欠账由后续便宜内容偿还（长程总速率有界）；
 *  D 档位——unlimited 关护栏；世界 tuning 微调档位速率生效；
 *  E 核心承诺——时钟开多少倍与产量无关：护栏只看真实时间（模拟时间在本测试中根本不进护栏）；
 *  F 桶内优先级（清单 #14）——免费模板内容（lowPriority）只吃保留线以上的余量，桶紧张时让位。
 * 跑：npm run smoke:pace -w @socialsim/simulator
 */

let passed = 0, failed = 0;
function ok(cond: boolean, msg: string): void {
  if (cond) { passed++; console.log(`  PASS ${msg}`); }
  else { failed++; console.error(`  FAIL ${msg}`); }
}

const dataDir = loadConfig().dataDir;
const WORLD = 'pace-smoke';
const worldDir = path.join(dataDir, 'worlds', WORLD);
rmSync(worldDir, { recursive: true, force: true });
mkdirSync(worldDir, { recursive: true });
// 世界覆盖：daily 档改成 顶层帖 60/小时（每分钟回填 1 个）、回复 120/小时；桶容量 = 5 分钟的量。
writeFileSync(path.join(worldDir, 'tuning.json'), JSON.stringify({
  pace: {
    preset: 'daily',
    presets: { daily: { postsPerRealHour: 60, repliesPerRealHour: 120 } },
    burstMinutes: 5,
  },
}), 'utf-8');

const tuning = new TuningService(dataDir);
tuning.load(WORLD);

function makeRuntime(startMs: number): { rt: WorldRuntime; clock: { now: number } } {
  const rt = new WorldRuntime();
  const clock = { now: startMs };
  rt.paceNow = () => clock.now;
  return { rt, clock };
}

const T0 = 1_700_000_000_000;

console.log('A. 令牌桶基本行为');
{
  const { rt, clock } = makeRuntime(T0);
  // 容量 = 60/h × 5min = 5 个。
  let granted = 0;
  for (let i = 0; i < 10; i++) if (rt.paceAllow('post', tuning, false)) granted++;
  ok(granted === 5, `A1 起始满桶 = burstMinutes 的量（放行 ${granted}/10）`);
  ok(!rt.paceAllow('post', tuning, false), 'A2 桶空即拦');
  clock.now += 60_000; // 1 真实分钟 → 回填 1 个
  ok(rt.paceAllow('post', tuning, false), 'A3 按真实时间回填（1 分钟回 1 个）');
  ok(!rt.paceAllow('post', tuning, false), 'A4 回填的用掉后又拦');
  clock.now += 3_600_000; // 1 小时 → 回填封顶到容量 5
  let refilled = 0;
  for (let i = 0; i < 10; i++) if (rt.paceAllow('post', tuning, false)) refilled++;
  ok(refilled === 5, `A5 回填封顶不超容量（放行 ${refilled}/10）`);
}

console.log('B. 两桶独立');
{
  const { rt } = makeRuntime(T0);
  for (let i = 0; i < 5; i++) rt.paceAllow('post', tuning, false); // 掏空顶层帖桶
  ok(!rt.paceAllow('post', tuning, false), 'B1 顶层帖桶已空');
  ok(rt.paceAllow('reply', tuning, false), 'B2 回复桶不受影响');
}

console.log('C. LLM 透支（记账不拦）');
{
  const { rt, clock } = makeRuntime(T0);
  for (let i = 0; i < 5; i++) rt.paceAllow('post', tuning, false); // 掏空
  ok(rt.paceAllow('post', tuning, true), 'C1 桶空时 LLM 内容照发（borrow）');
  ok(rt.paceAllow('post', tuning, true), 'C2 可连续透支');
  clock.now += 60_000; // 回填 1 个，但欠 2 个 → 便宜内容仍拿不到
  ok(!rt.paceAllow('post', tuning, false), 'C3 欠账未还清，便宜内容仍拦（透支由后续偿还）');
  clock.now += 3 * 60_000; // 再回填 3 个 → 净余 2 个
  ok(rt.paceAllow('post', tuning, false), 'C4 还清后便宜内容恢复');
}

console.log('D. 档位');
{
  // unlimited：写第二个世界覆盖。
  const W2 = 'pace-smoke-unlimited';
  const dir2 = path.join(dataDir, 'worlds', W2);
  rmSync(dir2, { recursive: true, force: true });
  mkdirSync(dir2, { recursive: true });
  writeFileSync(path.join(dir2, 'tuning.json'), JSON.stringify({ pace: { preset: 'unlimited' } }), 'utf-8');
  const t2 = new TuningService(dataDir);
  t2.load(W2);
  const { rt } = makeRuntime(T0);
  let granted = 0;
  for (let i = 0; i < 500; i++) if (rt.paceAllow('post', t2, false)) granted++;
  ok(granted === 500, `D1 unlimited 档关护栏（放行 ${granted}/500）`);
  rmSync(dir2, { recursive: true, force: true });
}

console.log('E. 核心承诺：时钟倍率与产量无关');
{
  // 护栏只吃真实时间——同样的真实 10 分钟窗口，无论世界里过了 10 分钟还是 200 分钟（20 倍速），
  // 放行的条数一样：容量 5 + 回填 10 = 15。
  const grantIn10RealMinutes = (): number => {
    const { rt, clock } = makeRuntime(T0);
    let granted = 0;
    for (let m = 0; m < 10; m++) {
      clock.now += 60_000; // 真实 1 分钟
      // 模拟时间在这一分钟里过多少（1 倍 or 20 倍）根本不进护栏——没有参数可传，结构上就无关
      for (let i = 0; i < 50; i++) if (rt.paceAllow('post', tuning, false)) granted++;
    }
    return granted;
  };
  const atScale1 = grantIn10RealMinutes();
  const atScale20 = grantIn10RealMinutes();
  // 14 = 首分钟满桶 5（桶在首次调用时才建、锚定当刻）+ 其后 9 分钟各回填 1。
  ok(atScale1 === atScale20 && atScale1 === 14, `E1 真实 10 分钟放行恒定 ${atScale1} 条，与时钟倍率结构性无关`);
}

console.log('F. 桶内优先级：免费模板让位（pace.poolReserveFrac）');
{
  const { rt, clock } = makeRuntime(T0);
  // 容量 5、保留线 = 0.25×5 = 1.25 → 模板内容要求余量 ≥ 2.25，只能吃掉保留线以上的 3 个。
  let poolGranted = 0;
  for (let i = 0; i < 10; i++) if (rt.paceAllow('post', tuning, false, true)) poolGranted++;
  ok(poolGranted === 3, `F1 满桶时模板只放行到保留线为止（${poolGranted}/10）`);
  ok(rt.paceAllow('post', tuning, false), 'F2 保留区名额留给正常内容（库存/现写）');
  ok(rt.paceAllow('post', tuning, false), 'F3 正常内容可掏到桶空');
  ok(!rt.paceAllow('post', tuning, false), 'F4 桶空后正常内容也拦');
  clock.now += 60_000; // 回填 1 个 → 余量 1：低于模板保留线、但够正常内容
  ok(!rt.paceAllow('post', tuning, false, true), 'F5 回填未过保留线，模板仍让位');
  ok(rt.paceAllow('post', tuning, false), 'F6 同一余量下正常内容照发');
}

console.log(`\n${passed} passed, ${failed} failed`);
rmSync(worldDir, { recursive: true, force: true });
if (failed > 0) process.exit(1);
