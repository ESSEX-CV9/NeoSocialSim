/**
 * 内容池 ECS 三层模型（顶层帖内容池，见 docs/m5-x-re-plan.md「内容池模型」、
 * docs/m5-npc-state-machine.md「内容池架构」）。
 *
 * 不存整句，存可组装片段，组织方式与模拟器 ECS 同构：
 *   组件类型（Component，自带候选片段） → 语法（Archetype，有序引用一批组件类型） → 池（维度 + 引用哪几套语法）。
 * 生成一条内容 = 按池选一套语法 → 逐组件各取一个片段填充 → 解析内联占位符。
 * 组件类型库与语法库均为可跨池复用的注册表，按「全局共享 / 世界级」两层存放（全局层入 git）。
 *
 * 本文件只定义结构与加载结果形态；按池组装（选语法 / 加权抽片段 / 解占位符）属 1.2 组装引擎。
 */

/** 内容形态（全局固定维度的取值）。standalone=顶层帖，reply=回复，quote=引用。 */
export type PoolShape = 'standalone' | 'reply' | 'quote';

/** 篇幅（独立维度的取值）。确定性池只产这两档（生成方式不同）。 */
export type PoolLength = 'short' | 'long';

/** 约定维度键：形态为全局固定维度、篇幅为独立维度；其余维度键由各世界自定义（如 作品 / 领域 / 模式）。 */
export const POOL_DIM_SHAPE = '形态';
export const POOL_DIM_LENGTH = '篇幅';

/**
 * 片段：某组件类型候选库里的一条。text 可含占位符 `{key}` / `{key:variant}`（内联组件引用）。
 * 其余字段为可选过滤 / 加权标签（缺省 = 任意），供组装的选择算法用（1.2 起消费）。
 */
export interface Fragment {
  text: string;
  /** 仅当说话人 factions 命中其一时可选。 */
  speakerFaction?: string[];
  /** 仅当互动目标 factions 命中其一时可选（Beefing 必对上）。 */
  targetFaction?: string[];
  /** 软权重：与说话人 alignment 的偏好匹配。 */
  preferredAlignment?: { lawfulness?: number; morality?: number; tolerance?: number };
  /** 仅在这些话题语境触发。 */
  topics?: string[];
  register?: 'slang' | 'casual' | 'formal';
  energyLevel?: 'low' | 'mid' | 'high';
}

/** 组件类型库：组件类型名 → 候选片段列表。可跨池复用。 */
export type ComponentRegistry = Record<string, Fragment[]>;

/**
 * 语法的一个槽（canonical 形态，组装引擎消费）。槽位平等——无 opener / body / tail 特权，
 * 顺序只决定文本左右位置。组合表达力：
 *   - `components` 1 个 = 固定出现该组件；多个 = **槽内多选一**（随机挑一个，可带 weights）。
 *   - `optional` + `prob` = 该槽可省（独立判定是否出现）。
 *   - `group` = **跨槽位互斥组**：同组槽位（可不相邻）只渲染一个，其余跳过。
 * 盘上旧写法 `{ component: "X" }` 由各加载器归一化为 `{ components: ["X"] }`，canonical 不含 `component`。
 */
export interface GrammarSlot {
  /** 候选组件类型名：1 个=固定，多个=槽内多选一。 */
  components: string[];
  /** 与 components 等长的多选一权重，缺省等权。 */
  weights?: number[];
  /** 标可选：独立判定是否出现（入互斥组的槽由组决定出现，忽略此项）。 */
  optional?: boolean;
  /** 出现概率；数字直用，字符串为 tuning 表达式（如 "slangDensity"，高级）。 */
  prob?: number | string;
  /** 互斥组 id：同组槽位只渲染一个（跨槽位互斥，可不相邻）。默认恰好出一个。 */
  group?: string;
}

/** 语法（句式骨架）：有序引用一批组件类型。可跨池复用。 */
export interface Grammar {
  slots: GrammarSlot[];
}

/** 语法库：语法名 → 语法。可跨池复用。 */
export type GrammarRegistry = Record<string, Grammar>;

/** 池引用的一套语法及其抽选权重。 */
export interface PoolGrammarRef {
  /** 语法名（指向语法库）。 */
  ref: string;
  /** 加权抽选权重，缺省 1。 */
  weight?: number;
}

/**
 * 池维度：键为维度名、值为取值。约定键 形态（POOL_DIM_SHAPE）/ 篇幅（POOL_DIM_LENGTH），
 * 其余世界自定义（作品 / 领域 / 模式 等）。
 */
export type PoolDimensions = Record<string, string>;

/** 池：由维度定义，声明用哪几套语法及权重。 */
export interface Pool {
  id: string;
  dimensions: PoolDimensions;
  grammars: PoolGrammarRef[];
  /**
   * 准用门槛：哪几种账号**驱动模式**可从本池取内容，由作者显式列举（值取 DrivingMode）。
   * **缺省 / 空数组 = 谁都不能用**（必须勾选才生效，绝不靠规则推断池子归属）。
   * 1.7 起由旧 `tiers`（core / ambient）切到驱动模式；确定性阶段实际只会列 pure_sim / ambient。
   * 与 poolAffinities 两层分工：本字段是粗粒度"准不准用"开关；poolAffinities 是准用池内的
   * 偏好权重——同模式两个号准用同一批池，靠各自权重表（如对家池权重 0）决定实际只发哪个。
   */
  allowedModes?: string[];
  /**
   * 池级片段覆盖（混合式）：组件类型名 → 仅本池生效的候选片段。
   * 组装某槽取片段时：本池写了该组件 → 用本池的；没写 → 退回共享组件库。
   * 使通用片段（黑话/情绪词）在组件库写一次跨池复用，同时各池可就地定制自己的槽位内容，
   * 无需为每种语境另造一个组件类型。
   */
  fragments?: ComponentRegistry;
}

/**
 * 内容池预览请求（编辑器后端 → 模拟器本地控制接口）。
 * 携带待预览的池（可含编辑器里尚未保存的草稿），模拟器用其活引擎 + 当前世界已加载的组件/语法库组装。
 * `components` / `grammars` 为未保存草稿覆盖（合并在已加载库之上），使预览反映未存改动。
 */
export interface PoolPreviewRequest {
  pool: Pool;
  /** 生成几条样例，缺省由模拟器侧定。 */
  count?: number;
  /** 复现种子；缺省每条用不同随机种子。 */
  seed?: number;
  /** prob 表达式变量（如 slangDensity）。 */
  vars?: Record<string, number>;
  /** 未保存的组件草稿覆盖。 */
  components?: ComponentRegistry;
  /** 未保存的语法草稿覆盖。 */
  grammars?: GrammarRegistry;
}

/**
 * 预览拆解的一个槽（覆盖语法的全部槽位，按顺序，供预览器可视化）：
 * - `shown`：该槽出现了，`component` 为所选组件、`text` 为解析后文本。
 * - `prob`：概率落选（掷出现概率没中）。
 * - `excluded`：被互斥（同互斥组里更靠前的成员已中，本槽因互斥未出）。
 * `components` 为该槽的候选组件（标签用，跳过时也能看出是哪个槽）。
 */
export interface PreviewSegment {
  status: 'shown' | 'prob' | 'excluded';
  components: string[];
  component?: string;
  text?: string;
}

/** 预览的一条样例：成文 + 所用语法 + 所选片段（追溯）+ 按槽位拆解（含未出现的槽及原因）。 */
export interface PoolPreviewSample {
  text: string;
  grammar: string;
  fragments: string[];
  segments: PreviewSegment[];
}

/** 内容池预览响应。`failed` = 组装失败（无可用语法/必填槽填不上）的次数。 */
export interface PoolPreviewResponse {
  samples: PoolPreviewSample[];
  failed: number;
}

/** 加载并合并三类来源（全局原子 + 世界场景 + 临时话题）后的内容池总集。 */
export interface LoadedPools {
  /** 组件类型库（全局 + 世界级合并）。 */
  components: ComponentRegistry;
  /** 语法库（全局 + 世界级合并）。 */
  grammars: GrammarRegistry;
  /** 池列表（全局原子池 + 世界场景池 + 话题池合并，按 id 去重，后来源覆盖先来源）。 */
  pools: Pool[];
}
