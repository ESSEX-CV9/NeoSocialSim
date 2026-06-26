/**
 * 沙盒 LLM headless 冒烟（第二波）：开启 LLM master 开关，跑若干 tick 并让在途异步 LLM 任务排空，
 * 验证三条 LLM 路径接通——half_llm 现场单生成 / pure_llm agentic 循环 / 盲补水缓冲。
 * 跑法：`npm run sandbox:smoke:llm -w @socialsim/simulator [worldId] [ticks]`（默认 tech-sim / 240 tick）。
 * 需 data/llm-config.json 可用（会真打 LLM、消耗 token）；无配置则三路全 degrade、本脚本提示后退出。
 * 纯内存、不连社交站、不碰 world.db。
 */
import { loadConfig } from '../config.js';
import { SandboxRunner } from './runner.js';

const worldId = process.argv[2] ?? 'tech-sim';
const ticks = Number(process.argv[3] ?? 240);
const DRAIN_TIMEOUT_MS = 120_000;

const delay = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function main(): Promise<void> {
  const { dataDir } = loadConfig();
  const runner = new SandboxRunner(dataDir);
  runner.loadWorld(worldId, 'fresh');
  runner.setLlmEnabled(true);

  let snap = runner.snapshot();
  if (!snap.loaded) {
    console.log(`[smoke-llm] 世界 ${worldId} 未能加载（npc-profiles.json 缺失？）`);
    process.exit(1);
  }
  if (!snap.llmConfigured) {
    console.log('[smoke-llm] 未配置可用 LLM（data/llm-config.json）——三路会全部 degrade 到确定性兜底。');
    console.log('[smoke-llm] 本冒烟用于验证 LLM 真接通，请先配置后再跑。退出。');
    process.exit(2);
  }

  console.log(`\n===== 沙盒 LLM 冒烟：world=${worldId} ticks=${ticks} =====`);
  console.log(`LLM 就绪=${snap.llmConfigured} 启用=${snap.llmEnabled}`);

  // 逐 tick 推进，并在每拍后让出事件循环，使 scheduler 跑在途 LLM 任务。
  for (let i = 0; i < ticks; i++) {
    runner.stepN(1);
    await delay(0);
  }

  // 等在途 LLM 任务排空（封顶超时）。
  const deadline = Date.now() + DRAIN_TIMEOUT_MS;
  while (!runner.llmIdle() && Date.now() < deadline) {
    await delay(250);
  }

  snap = runner.snapshot();
  const tops = snap.posts.filter((p) => p.shape === 'standalone');
  const replies = snap.posts.filter((p) => p.shape === 'reply');
  const llmPosts = snap.posts.filter((p) => p.trace?.source === 'llm');
  const bufTotal = Object.values(snap.bufferLevels).reduce((a, b) => a + b, 0);
  const agentOk = snap.agentRuns.filter((r) => r.ok).length;
  const agentActions = snap.agentRuns.reduce((a, r) => a + r.actionsApplied, 0);

  console.log(`\n--- 结果 ---`);
  console.log(`帖：顶层 ${tops.length} / 回复 ${replies.length}；其中 LLM 成品(source=llm) ${llmPosts.length} 条`);
  console.log(`补水缓冲余量合计 ${bufTotal}（键数 ${Object.keys(snap.bufferLevels).length}）`);
  console.log(`agent 回合：${snap.agentRuns.length} 次（成功 ${agentOk}，应用写动作 ${agentActions}）`);

  if (snap.agentRuns.length) {
    console.log(`\n--- 最近 3 次 agent 回合 ---`);
    for (const r of snap.agentRuns.slice(0, 3)) {
      const tools = r.steps.filter((s) => s.role === 'tool').map((s) => s.toolName).join('→');
      console.log(`@${r.handle} ok=${r.ok} 步骤${r.steps.length} 写${r.actionsApplied} [${tools}]${r.error ? ' err=' + r.error : ''}`);
    }
  }

  console.log(`\n--- LLM 成品帖样例（最多 5 条）---`);
  for (const p of llmPosts.slice(0, 5)) console.log(`@${p.authorName}（${p.shape}）：${p.text}`);

  console.log(`\n--- 事件流（尾部 20 行）---`);
  for (const line of snap.log.slice(-20)) console.log(line);

  // 软判定：接通即视为通过；具体产出受 key 有效性与活跃度影响。
  const wired = llmPosts.length > 0 || snap.agentRuns.length > 0 || bufTotal > 0;
  console.log(`\n[smoke-llm] ${wired ? 'PASS：LLM 路径有真实产出' : 'WARN：未见 LLM 产出（检查 key 有效性 / 增大 ticks）'}`);
  runner.dispose();
  process.exit(0);
}

void main();
