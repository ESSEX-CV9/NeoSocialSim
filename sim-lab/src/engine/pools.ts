import {
  POOL_DIM_SHAPE,
  type ComponentRegistry,
  type Fragment,
  type GrammarRegistry,
  type GrammarSlot,
  type LoadedPools,
  type Pool,
  type PoolDimensions,
  type PoolGrammarRef,
} from '@socialsim/shared';

/**
 * 沙盒内容池加载器（浏览器版）：用 Vite import.meta.glob 吃下 fixtures 里复制来的池文件，
 * 合并语义对齐 simulator/src/content-pool/pool-loader.ts（组件追加 / 语法覆盖 / 池按 id 去重）。
 *
 * fixtures 是 data/global-pools + data/worlds/demo/scene-pools 的**原样拷贝**（见 memory：内容池直接复制复用）。
 *
 * 【lab 垫片】场景池在盘上全是 形态=standalone（顶层帖）。回复需要 形态=reply 的池——MVP 阶段
 * 不另写一套，而是把每个场景池克隆出一个 reply 形态孪生（id 加 ·reply 后缀）。真项目 Phase 3.1
 * 会正式写 reply 池，这里只为让回复系统有料可组装、验证状态机。孪生逻辑集中在 synthesizeReplyTwins。
 */

type RawFragment = string | Fragment;
interface RawSlot {
  component?: string;
  components?: string[];
  weights?: number[];
  optional?: boolean;
  prob?: number | string;
  group?: string;
}
interface RawPoolBody {
  dimensions: PoolDimensions;
  grammars: PoolGrammarRef[];
  allowedModes?: string[];
  fragments?: Record<string, RawFragment[]>;
}

function normalizeFragment(raw: RawFragment): Fragment {
  return typeof raw === 'string' ? { text: raw } : raw;
}

function normalizeSlot(raw: RawSlot): GrammarSlot {
  const components = raw.components ?? (raw.component !== undefined ? [raw.component] : []);
  const slot: GrammarSlot = { components };
  if (Array.isArray(raw.weights)) slot.weights = raw.weights;
  if (raw.optional) slot.optional = true;
  if (raw.prob !== undefined) slot.prob = raw.prob;
  if (raw.group !== undefined && raw.group !== '') slot.group = raw.group;
  return slot;
}

/** Vite 版加载：用 import.meta.glob 吃下 fixtures，再交给 buildLoadedPools。 */
export function loadPools(): LoadedPools {
  const modules = import.meta.glob('../fixtures/pools/**/*.json', { eager: true }) as Record<
    string,
    { default: unknown }
  >;
  return buildLoadedPools(Object.entries(modules).map(([path, mod]) => ({ path, data: mod.default })));
}

/**
 * 纯函数版加载（无 Vite 依赖，供 headless 冒烟用 fs 喂入）：把 {path, data} 列表合并为 LoadedPools。
 * path 用于分类（含 /components/、/grammars/ 否则按池）。
 */
export function buildLoadedPools(files: Array<{ path: string; data: unknown }>): LoadedPools {
  const components: ComponentRegistry = {};
  const grammars: GrammarRegistry = {};
  const poolMap = new Map<string, Pool>();

  for (const { path, data: dataRaw } of files) {
    const data = dataRaw as Record<string, unknown>;
    if (path.includes('/components/')) {
      for (const [name, frags] of Object.entries(data)) {
        if (!Array.isArray(frags)) continue;
        (components[name] ??= []).push(...(frags as RawFragment[]).map(normalizeFragment));
      }
    } else if (path.includes('/grammars/')) {
      for (const [name, g] of Object.entries(data)) {
        const slots = (g as { slots?: RawSlot[] }).slots;
        if (Array.isArray(slots)) {
          grammars[name] = { slots: slots.map(normalizeSlot).filter((s) => s.components.length > 0) };
        }
      }
    } else {
      // pools (global standalone) 与 scene-pools 都按池文件解析。
      for (const [id, bodyRaw] of Object.entries(data)) {
        const body = bodyRaw as RawPoolBody;
        if (!body || !body.dimensions || !Array.isArray(body.grammars)) continue;
        const pool: Pool = { id, dimensions: body.dimensions, grammars: body.grammars };
        if (Array.isArray(body.allowedModes)) pool.allowedModes = body.allowedModes;
        if (body.fragments) {
          const overrides: ComponentRegistry = {};
          for (const [name, frags] of Object.entries(body.fragments)) {
            if (Array.isArray(frags)) overrides[name] = frags.map(normalizeFragment);
          }
          pool.fragments = overrides;
        }
        poolMap.set(id, pool);
      }
    }
  }

  const pools = [...poolMap.values()];
  pools.push(...synthesizeReplyTwins(pools));
  return { components, grammars, pools };
}

/**
 * lab 垫片：把「有 作品 维度的 standalone 场景池」克隆成 reply 形态孪生，供回复系统组装。
 * 但**该 模式 已有手写的 reply 池时跳过**——科技讨论已有通用回复池（正常讨论/吹捧），
 * 顶层帖是成段模板不能当回复。仅旧 gacha 的 挑衅/贬低（无手写回复池）还靠孪生。
 */
function synthesizeReplyTwins(pools: Pool[]): Pool[] {
  const modesWithReply = new Set(
    pools.filter((p) => p.dimensions[POOL_DIM_SHAPE] === 'reply' && p.dimensions['模式']).map((p) => p.dimensions['模式']),
  );
  const twins: Pool[] = [];
  for (const p of pools) {
    if (p.dimensions[POOL_DIM_SHAPE] !== 'standalone') continue;
    if (!p.dimensions['作品']) continue; // 只孪生场景池（灌水水贴不作回复池）
    if (modesWithReply.has(p.dimensions['模式'])) continue; // 该模式已有手写回复池，跳过孪生
    const twin: Pool = {
      id: `${p.id}·reply`,
      dimensions: { ...p.dimensions, [POOL_DIM_SHAPE]: 'reply' },
      grammars: p.grammars,
    };
    if (p.allowedModes) twin.allowedModes = p.allowedModes;
    if (p.fragments) twin.fragments = p.fragments;
    twins.push(twin);
  }
  return twins;
}
