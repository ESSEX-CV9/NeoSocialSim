import http from 'node:http';
import {
  type AgentPromptSchema,
  type AmbientEntryUpdateRequest,
  type AmbientPremintRequest,
  type AmbientPremintResponse,
  type AmbientRosterListResponse,
  type AmbientSyncAnchorsResponse,
  type GmStatusResponse,
  type HistoryCommitRequest,
  type HistoryCommitResponse,
  type HistoryDraftRequest,
  type HistoryDraftResponse,
  type InventoryListRequest,
  type InventoryListResponse,
  type LifelineEditRequest,
  type LifelineRunRequest,
  type LifelineRunResponse,
  type LoadedPools,
  type NpcVariableLogResponse,
  type NpcVariableSetRequest,
  type NpcVariableSetResponse,
  type NpcVariablesResponse,
  type PoolPreviewRequest,
  type PoolPreviewResponse,
  type PoolPreviewSample,
  type PromptPreviewRequest,
  type PromptPreviewResponse,
  type PromptRunResponse,
  type StatusPreviewRequest,
  type StatusPreviewResponse,
  type StoryRunRequest,
  type StoryRunResponse,
} from '@socialsim/shared';
import { assembleDetailed, seededRng } from '../content-pool/assembler.js';
import { logger } from '../logger.js';

/**
 * 模拟器本地控制接口（1.6，见 docs/m5-x-re-plan.md「编辑器↔模拟器控制通道」）。
 *
 * 仅绑 127.0.0.1，供编辑器后端代理"需要模拟器活引擎/活状态算结果"的请求。首个能力是内容池预览：
 * 编辑器发来待预览的池（可含未保存草稿），模拟器用当前世界已加载的组件/语法库 + 真组装引擎产几条返回，
 * 保证预览与真实发帖一致。引擎留在模拟器、不抽公共包——为内容生成必然演进到依赖 NPC 活状态/LLM 预留。
 */
export interface ControlDeps {
  boundWorldId(): string | null;
  getPools(): LoadedPools | null;
  exprVarDefault(): number;
  optionalProb(): number;
  /** 提示词预览（编辑器预览面板）：搭临时假想状态 + 装配近期窗口 → 下行桥拼提示词 + 列可拨维度。缺世界/角色返回 { error }。 */
  previewPrompt?(req: PromptPreviewRequest): Promise<PromptPreviewResponse | { error: string }>;
  /** 真跑一次：就当前提示词让 RP 生成一条内容（不跑 CA，使产出对应所见提示词）。 */
  runPrompt?(req: PromptPreviewRequest): Promise<PromptRunResponse>;
  /** 反向预览：贴一段“发生的事”，跑 Status agent 看参数怎么动。 */
  previewStatus?(req: StatusPreviewRequest): Promise<StatusPreviewResponse>;
  /** 手动触发一次生活线推演（验收/调试）。 */
  runLifeline?(req: LifelineRunRequest): Promise<LifelineRunResponse>;
  /** 手动触发一次剧情推演（编辑器「排一段剧情」按钮，可带引导语）。 */
  runStory?(req: StoryRunRequest): Promise<StoryRunResponse>;
  /** 铺历史（清单 #30）：给选中话题生成一批历史帖草稿（不入库，供编辑器审核）。 */
  draftHistory?(req: HistoryDraftRequest): Promise<HistoryDraftResponse>;
  /** 铺历史：把作者审核后的草稿以回溯时间戳发出（建号 + 发帖，单写者原则经模拟器落）。 */
  commitHistory?(req: HistoryCommitRequest): Promise<HistoryCommitResponse>;
  /** 自动导演状态（编辑器「自动导演」区状态行：开关/今日次数/上次自动运行/下次节律预计）。 */
  gmStatus?(): GmStatusResponse | { error: string };
  /** 手改一条生活线运行态（单写者原则：编辑器不直接写 npc-state.db，经模拟器落）。 */
  editLifeline?(req: LifelineEditRequest): Promise<{ ok: boolean; error?: string }>;
  /** 库存查询（L5-2 库存观察面板；只读，单写者原则同上）。 */
  listInventory?(req: InventoryListRequest): InventoryListResponse;
  /** 手动复活一条退役库存（编辑器「强制再次使用」）：退役→在役、重置复用闸、删发布进度（打包串可重发）。 */
  reviveInventory?(req: { id: number }): { ok: boolean; error?: string };
  /** 读某 NPC 的运行时变量现值（带来源标签与卡归属）+ 性格细项派生/生效值，供 NPC 设计器变量页。 */
  getNpcVars?(req: { handle: string }): NpcVariablesResponse | { error: string };
  /** 写某 NPC 的一个运行时变量值（单写者原则：编辑器经此改，值夹取到卡范围、记流水）。 */
  setNpcVar?(req: NpcVariableSetRequest): NpcVariableSetResponse;
  /** 某 NPC 的值变化流水（只读，新在前；docs/m5-variable-cards.md §六）。 */
  getVarLog?(req: { handle: string; key?: string; limit?: number }): NpcVariableLogResponse | { error: string };
  /** 六个 agent 上下文的块结构 + 内置默认正文（作者提示词覆盖面板列「默认」列）。静态、与世界态无关。 */
  agentPromptsSchema?(): AgentPromptSchema;
  /** 人口册全量（编辑器人口册面板；名册文件模拟器单写，读也走这里拿活数据）。 */
  listAmbient?(): AmbientRosterListResponse;
  /** 改一条人口册条目（sketch/activity；单写者原则）。 */
  updateAmbient?(req: AmbientEntryUpdateRequest): { ok: boolean; error?: string };
  /** 按 ambient-anchors.json 同步锚点层（编辑器存盘后点「同步」立即实体化）。 */
  syncAmbientAnchors?(): Promise<AmbientSyncAnchorsResponse>;
  /** 从氛围号名单预铸若干号（docs/m5-ambient-name-lists.md §4.3；建号+登录+头像+入册，名字不够造到抽干为止）。 */
  premintAmbient?(req: AmbientPremintRequest): Promise<AmbientPremintResponse>;
}

export function startControlServer(port: number, deps: ControlDeps): http.Server {
  const server = http.createServer((req, res) => {
    void handle(req, res, deps).catch((err) => {
      logger.error('控制接口处理出错:', err);
      sendJson(res, 500, { error: String(err) });
    });
  });
  server.on('error', (err) => logger.error(`控制接口监听失败（端口 ${port}）:`, err));
  server.listen(port, '127.0.0.1', () => logger.info(`Control endpoint on http://127.0.0.1:${port}`));
  return server;
}

async function handle(req: http.IncomingMessage, res: http.ServerResponse, deps: ControlDeps): Promise<void> {
  const url = req.url ?? '/';
  if (req.method === 'GET' && url.startsWith('/health')) {
    sendJson(res, 200, { ok: true, boundWorldId: deps.boundWorldId() });
    return;
  }
  // Status 反向预览：须在 /preview-prompt 之前判（路径更长优先）。
  if (req.method === 'POST' && url.startsWith('/preview-status')) {
    const body = (await readJson(req)) as StatusPreviewRequest;
    const r = deps.previewStatus ? await deps.previewStatus(body) : { error: '不支持' };
    sendJson(res, 'error' in r ? 400 : 200, r);
    return;
  }
  // 提示词预览：须在 /preview（内容池）之前判，否则 startsWith('/preview') 会先吞掉 /preview-prompt*。
  if (req.method === 'POST' && url.startsWith('/preview-prompt/run')) {
    const body = (await readJson(req)) as PromptPreviewRequest;
    const r = deps.runPrompt ? await deps.runPrompt(body) : { text: null, message: '不支持' };
    sendJson(res, 200, r);
    return;
  }
  if (req.method === 'POST' && url.startsWith('/preview-prompt')) {
    const body = (await readJson(req)) as PromptPreviewRequest;
    const r = deps.previewPrompt ? await deps.previewPrompt(body) : { error: '不支持' };
    sendJson(res, 'error' in r ? 400 : 200, r);
    return;
  }
  if (req.method === 'POST' && url.startsWith('/preview')) {
    const body = (await readJson(req)) as PoolPreviewRequest;
    sendJson(res, 200, preview(body, deps));
    return;
  }
  if (req.method === 'POST' && url.startsWith('/lifeline/run')) {
    const body = (await readJson(req)) as LifelineRunRequest;
    const r = deps.runLifeline ? await deps.runLifeline(body) : { ok: false, error: '不支持' };
    sendJson(res, r.ok ? 200 : 400, r);
    return;
  }
  if (req.method === 'POST' && url.startsWith('/story/run')) {
    const body = (await readJson(req)) as StoryRunRequest;
    const r: StoryRunResponse = deps.runStory ? await deps.runStory(body) : { ok: false, error: '不支持' };
    sendJson(res, r.ok ? 200 : 400, r);
    return;
  }
  if (req.method === 'GET' && url.startsWith('/gm/status')) {
    const r = deps.gmStatus ? deps.gmStatus() : { error: '不支持' };
    sendJson(res, 'error' in r ? 400 : 200, r);
    return;
  }
  // 铺历史：/history/commit 与 /history/draft 各自独立前缀，无吞并。
  if (req.method === 'POST' && url.startsWith('/history/draft')) {
    const body = (await readJson(req)) as HistoryDraftRequest;
    const r: HistoryDraftResponse = deps.draftHistory
      ? await deps.draftHistory(body)
      : { ok: false, posts: [], threads: [], error: '不支持' };
    sendJson(res, r.ok ? 200 : 400, r);
    return;
  }
  if (req.method === 'POST' && url.startsWith('/history/commit')) {
    const body = (await readJson(req)) as HistoryCommitRequest;
    const r: HistoryCommitResponse = deps.commitHistory
      ? await deps.commitHistory(body)
      : { ok: false, postsCreated: 0, repliesCreated: 0, minted: 0, error: '不支持' };
    sendJson(res, r.ok ? 200 : 400, r);
    return;
  }
  if (req.method === 'POST' && url.startsWith('/inventory/revive')) {
    const body = (await readJson(req)) as { id: number };
    const r = deps.reviveInventory ? deps.reviveInventory(body) : { ok: false, error: '不支持' };
    sendJson(res, r.ok ? 200 : 400, r);
    return;
  }
  if (req.method === 'POST' && url.startsWith('/inventory/list')) {
    const body = (await readJson(req)) as InventoryListRequest;
    sendJson(res, 200, deps.listInventory ? deps.listInventory(body) : { items: [], counts: {} });
    return;
  }
  if (req.method === 'POST' && url.startsWith('/lifeline/edit')) {
    const body = (await readJson(req)) as LifelineEditRequest;
    const r = deps.editLifeline ? await deps.editLifeline(body) : { ok: false, error: '不支持' };
    sendJson(res, r.ok ? 200 : 400, r);
    return;
  }
  // NPC 变量：/npc-vars/set 须在 /npc-vars 之前判（路径更长优先）。
  if (req.method === 'POST' && url.startsWith('/npc-vars/set')) {
    const body = (await readJson(req)) as NpcVariableSetRequest;
    const r = deps.setNpcVar ? deps.setNpcVar(body) : { ok: false, error: '不支持' };
    sendJson(res, r.ok ? 200 : 400, r);
    return;
  }
  if (req.method === 'POST' && url.startsWith('/npc-vars')) {
    const body = (await readJson(req)) as { handle: string };
    const r = deps.getNpcVars ? deps.getNpcVars(body) : { error: '不支持' };
    sendJson(res, 'error' in r ? 400 : 200, r);
    return;
  }
  // 值变化流水（只读）。
  if (req.method === 'POST' && url.startsWith('/var-log')) {
    const body = (await readJson(req)) as { handle: string; key?: string; limit?: number };
    const r = deps.getVarLog ? deps.getVarLog(body) : { error: '不支持' };
    sendJson(res, 'error' in r ? 400 : 200, r);
    return;
  }
  if (req.method === 'POST' && url.startsWith('/agent-prompts/schema')) {
    sendJson(res, 200, deps.agentPromptsSchema ? deps.agentPromptsSchema() : { agents: [] });
    return;
  }
  // 人口册：/ambient/* 各自独立前缀，无吞并。
  if (req.method === 'POST' && url.startsWith('/ambient/premint')) {
    const body = (await readJson(req)) as AmbientPremintRequest;
    const r: AmbientPremintResponse = deps.premintAmbient
      ? await deps.premintAmbient(body)
      : { ok: false, created: 0, remaining: 0, error: '不支持' };
    sendJson(res, r.ok ? 200 : 400, r);
    return;
  }
  if (req.method === 'POST' && url.startsWith('/ambient/sync-anchors')) {
    const r: AmbientSyncAnchorsResponse = deps.syncAmbientAnchors
      ? await deps.syncAmbientAnchors()
      : { ok: false, created: 0, updated: 0, error: '不支持' };
    sendJson(res, r.ok ? 200 : 400, r);
    return;
  }
  if (req.method === 'POST' && url.startsWith('/ambient/update')) {
    const body = (await readJson(req)) as AmbientEntryUpdateRequest;
    const r = deps.updateAmbient ? deps.updateAmbient(body) : { ok: false, error: '不支持' };
    sendJson(res, r.ok ? 200 : 400, r);
    return;
  }
  if (req.method === 'POST' && url.startsWith('/ambient/list')) {
    sendJson(res, 200, deps.listAmbient ? deps.listAmbient() : { entries: [] });
    return;
  }
  sendJson(res, 404, { error: 'not found' });
}

function preview(req: PoolPreviewRequest, deps: ControlDeps): PoolPreviewResponse {
  const loaded = deps.getPools();
  if (!loaded || !req?.pool) return { samples: [], failed: 0 };

  // 未保存的组件/语法草稿覆盖在已加载库之上，使预览反映未存改动。
  const effective: LoadedPools = {
    components: { ...loaded.components, ...(req.components ?? {}) },
    grammars: { ...loaded.grammars, ...(req.grammars ?? {}) },
    pools: loaded.pools,
  };
  const count = Math.min(Math.max(req.count ?? 8, 1), 50);
  // 给了 seed 则可复现；否则每次随机以便多看几种样子（预览非业务时间，用 Math.random 无碍）。
  const baseSeed = req.seed ?? Math.floor(Math.random() * 0xffffffff);
  const exprVarDefault = deps.exprVarDefault();
  const optionalProb = deps.optionalProb();

  const samples: PoolPreviewSample[] = [];
  let failed = 0;
  for (let i = 0; i < count; i++) {
    const rng = seededRng((baseSeed + i * 0x9e3779b1) >>> 0);
    const r = assembleDetailed(req.pool, { pools: effective, rng, vars: req.vars, exprVarDefault, optionalProb });
    if (r) samples.push(r);
    else failed++;
  }
  return { samples, failed };
}

function readJson(req: http.IncomingMessage): Promise<unknown> {
  return new Promise((resolve, reject) => {
    let data = '';
    req.on('data', (c) => {
      data += c;
      if (data.length > 5_000_000) req.destroy();
    });
    req.on('end', () => {
      try {
        resolve(data ? JSON.parse(data) : {});
      } catch (e) {
        reject(e);
      }
    });
    req.on('error', reject);
  });
}

function sendJson(res: http.ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(body));
}
