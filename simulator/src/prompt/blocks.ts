import type { AgentPromptOverride } from '@socialsim/shared';
import type { ToolDefinition } from '../llm/types.js';

/**
 * 提示词块模型（设计 docs/llm-layer/m5-agent-prompt-authoring.md §2）：每一类 agent 的提示词面由
 * system 块流 + user 块流 + 工具集组成，每块带稳定键。组装函数产出带键块流，经 applyPromptOverrides
 * 施加作者覆盖（override/前后插入/重排）后 renderStream 成字符串；工具集经 applyToolOverrides 覆盖说明。
 *
 * 静态块（static）：正文来自代码写死的指令，作者可整块覆盖 + 前后插入。
 * 动态块（dynamic）：正文由运行时数据组装，只允许前后插入、不允许覆盖（覆盖会让功能失效）。
 *
 * 渲染两式：raw=各块正文原样以 sep 连接（用户消息 parts、写死系统串按行拆的块）；
 * headed=【label】\n 正文，块间 \n\n（RP 系统提示词的分块沿用旧 sections 渲染）。空正文且无插入的块跳过
 * （默认空的 sys.preamble/sys.tools 在无覆盖时不进渲染，保证零回归）。
 */

export type BlockKind = 'static' | 'dynamic';

export interface PromptBlock {
  /** 稳定键（跨版本不变；覆盖配置按此定位）。 */
  key: string;
  /** 中文显示名（headed 渲染的标题、编辑器逐块显示）。 */
  label: string;
  kind: BlockKind;
  /** 渲染时的正文。 */
  text: string;
  /** XML 标签名（英文，renderXml 用 `<group>…</group>` 包裹；连续同组合并进一个标签；缺省=裸文本不包）。 */
  group?: string;
  /** 预览溯源（RP sections 用；其余可省）。 */
  source?: string;
  /** 作者前/后插入（applyPromptOverrides 写入，render 消费）。 */
  before?: string;
  after?: string;
}

/** 造一个块（source/group 有值才带）。 */
export function blk(key: string, label: string, kind: BlockKind, text: string, group?: string, source?: string): PromptBlock {
  return { key, label, kind, text, ...(group ? { group } : {}), ...(source ? { source } : {}) };
}

/**
 * 施加某 agent 的块覆盖：静态块 override 整替、任意块前后插入、按 order 重排。
 * ov 为该 agent 已合并好的覆盖（两层合并在读取侧完成）；无 ov 原样返回。
 */
export function applyPromptOverrides(
  stream: 'system' | 'user',
  blocks: PromptBlock[],
  ov?: AgentPromptOverride,
): PromptBlock[] {
  if (!ov) return blocks;
  const bmap = ov.blocks ?? {};
  let out = blocks.map((b) => {
    const o = bmap[b.key];
    if (!o) return b;
    const text = b.kind === 'static' && o.override != null ? o.override : b.text;
    return {
      ...b, text,
      ...(o.before ? { before: o.before } : {}),
      ...(o.after ? { after: o.after } : {}),
    };
  });
  const order = ov.order?.[stream];
  if (order?.length) {
    const rank = new Map(order.map((k, i) => [k, i]));
    // 稳定排序：列出的键按 order 排在前，未列出的保持相对次序接末尾
    out = out
      .map((b, i) => ({ b, i }))
      .sort((x, y) => {
        const rx = rank.has(x.b.key) ? rank.get(x.b.key)! : Number.MAX_SAFE_INTEGER;
        const ry = rank.has(y.b.key) ? rank.get(y.b.key)! : Number.MAX_SAFE_INTEGER;
        return rx === ry ? x.i - y.i : rx - ry;
      })
      .map((e) => e.b);
  }
  return out;
}

/** 施加工具说明覆盖（只改 description，schema 不动）。 */
export function applyToolOverrides(tools: ToolDefinition[], ov?: AgentPromptOverride): ToolDefinition[] {
  if (!ov?.tools) return tools;
  const tmap = ov.tools;
  // 先剔掉被作者关掉的工具（enabled === false；核心工具的禁用已在 resolveAgentOverride 解析层剥除），再套说明覆盖。
  return tools
    .filter((t) => tmap[t.name]?.enabled !== false)
    .map((t) => {
      const o = tmap[t.name];
      return o?.description != null ? { ...t, description: o.description } : t;
    });
}

/**
 * 占位符回填（设计 docs/llm-layer/m5-agent-prompt-defaults.md §10）：块文（含作者覆盖与前后插入）里的
 * `{{key}}`（英文键）用参数表回填。在 applyPromptOverrides 之后调用——作者覆盖文里写占位符同样生效。
 * 键限英文标识符，不碰人设宏（{{中文键}} 由 persona 层的 macros.json 展开）。缺参的占位符原样保留（便于发现漏配）。
 */
export function fillPlaceholders(blocks: PromptBlock[], params: Record<string, string | number>): PromptBlock[] {
  const fill = (t: string): string =>
    t.replace(/\{\{\s*([A-Za-z][A-Za-z0-9_]*)\s*\}\}/g, (m, k: string) => (k in params ? String(params[k]) : m));
  return blocks.map((b) => ({
    ...b,
    text: fill(b.text),
    ...(b.before ? { before: fill(b.before) } : {}),
    ...(b.after ? { after: fill(b.after) } : {}),
  }));
}

/**
 * 渲染为 XML 分区（设计 §2，标杆范式：Claude 偏爱 XML 结构）：每块 `<group>\n正文\n</group>`，
 * 连续同 group 的块合并进一个标签（正文按 \n 相接）；无 group 的块裸文本输出（框架前言/收尾祈使）。
 * 空正文且无插入的块跳过。前/后插入夹在该块标签外。
 */
export function renderXml(blocks: PromptBlock[]): string {
  const pieces: string[] = [];
  let i = 0;
  while (i < blocks.length) {
    const b = blocks[i]!;
    // 收集连续同 group 的非空块（group 为空则单块成段）
    const run: PromptBlock[] = [b];
    if (b.group) {
      while (i + 1 < blocks.length && blocks[i + 1]!.group === b.group) {
        i++;
        run.push(blocks[i]!);
      }
    }
    i++;
    const parts: string[] = [];
    for (const rb of run) {
      if (rb.text.length === 0 && !rb.before && !rb.after) continue;
      let t = rb.text;
      if (rb.before) t = `${rb.before}\n${t}`;
      if (rb.after) t = `${t}\n${rb.after}`;
      parts.push(t);
    }
    if (!parts.length) continue;
    const inner = parts.join('\n');
    pieces.push(b.group ? `<${b.group}>\n${inner}\n</${b.group}>` : inner);
  }
  return pieces.join('\n');
}

/** 渲染一条块流为字符串。空正文且无插入的块跳过。 */
export function renderStream(blocks: PromptBlock[], opts: { headed?: boolean; sep?: string } = {}): string {
  const headed = opts.headed ?? false;
  const sep = opts.sep ?? '\n\n';
  const pieces: string[] = [];
  for (const b of blocks) {
    if (b.text.length === 0 && !b.before && !b.after) continue;
    let piece = headed ? `【${b.label}】\n${b.text}` : b.text;
    if (b.before) piece = `${b.before}\n\n${piece}`;
    if (b.after) piece = `${piece}\n\n${b.after}`;
    pieces.push(piece);
  }
  return pieces.join(sep);
}
