/**
 * 受限算式语言（设计 docs/m5-llm-statemachine-bridge.md §4.5）。
 *
 * 作者写的参数公式（累积型的变化速率、派生型的取值）用这套算式表达。它**受限、可审计**：
 * 只解析数字、标识符（从 ctx 取参数/persona 值）、四则运算、括号、一元负号，以及白名单函数
 * min / max / abs / clamp / floor / ceil / round，和「条件 ? 真值 : 假值」三元（比较算子 < > <= >= == !=）。
 * **绝不** eval 任意代码、无变量赋值、无函数定义、无属性访问、无副作用——求值是纯函数。
 *
 * 与既有 `TuningService.evalDerive` 的分工：evalDerive 处理「base + Σ系数×输入」的对象式规则
 * （alignment→性格细项、性格→行为参数、参数 baseline），那是线性派生、形态固定；本模块处理作者写的
 * 自由字符串公式（含乘法/取最值/条件），是 evalDerive 表达不了的部分。二者并存、各用其所。
 *
 * 标识符在 ctx 中缺失 → 取 0（公式容错，不抛）。除零 → 0（不产生 Infinity/NaN 污染参数池）。
 */

type Ctx = Record<string, number>;

interface Tok {
  kind: 'num' | 'id' | 'op' | 'lparen' | 'rparen' | 'comma';
  value: string;
}

const OPS = new Set(['+', '-', '*', '/', '%', '<', '>', '<=', '>=', '==', '!=', '?', ':']);
const FUNCS = new Set(['min', 'max', 'abs', 'clamp', 'floor', 'ceil', 'round']);

function tokenize(src: string): Tok[] {
  const toks: Tok[] = [];
  let i = 0;
  const n = src.length;
  while (i < n) {
    const c = src[i]!;
    if (c === ' ' || c === '\t' || c === '\n' || c === '\r') { i++; continue; }
    // 数字（含小数、科学计数）
    if (c >= '0' && c <= '9') {
      let j = i + 1;
      while (j < n && /[0-9.eE+\-]/.test(src[j]!)) {
        // 仅在 e/E 后才允许 +/-，否则停（避免吞掉减号运算符）
        const ch = src[j]!;
        if ((ch === '+' || ch === '-') && !(src[j - 1] === 'e' || src[j - 1] === 'E')) break;
        j++;
      }
      toks.push({ kind: 'num', value: src.slice(i, j) });
      i = j;
      continue;
    }
    // {引用}：花括号内为参数/信号的稳定键或显示名（作者写 {名字} 或 {id}，编辑器落盘规范化为 {id}）。
    if (c === '{') {
      const j = src.indexOf('}', i + 1);
      if (j < 0) throw new Error(`'{' 未闭合 @${i}`);
      const inner = src.slice(i + 1, j).trim();
      if (!inner) throw new Error(`空引用 '{}' @${i}`);
      toks.push({ kind: 'id', value: inner });
      i = j + 1;
      continue;
    }
    // 标识符 / 函数名（允许中文，作者参数名可中文；裸标识符仍可求值，书写规范为花括号引用）
    if (/[A-Za-z_一-龥]/.test(c)) {
      let j = i + 1;
      while (j < n && /[A-Za-z0-9_一-龥]/.test(src[j]!)) j++;
      toks.push({ kind: 'id', value: src.slice(i, j) });
      i = j;
      continue;
    }
    if (c === '(') { toks.push({ kind: 'lparen', value: c }); i++; continue; }
    if (c === ')') { toks.push({ kind: 'rparen', value: c }); i++; continue; }
    if (c === ',') { toks.push({ kind: 'comma', value: c }); i++; continue; }
    // 双字符算子
    const two = src.slice(i, i + 2);
    if (two === '<=' || two === '>=' || two === '==' || two === '!=') {
      toks.push({ kind: 'op', value: two }); i += 2; continue;
    }
    if (OPS.has(c)) { toks.push({ kind: 'op', value: c }); i++; continue; }
    throw new Error(`非法字符 '${c}' @${i}`);
  }
  return toks;
}

/**
 * 递归下降解析 + 求值（边解析边求值，单遍）。优先级（低→高）：
 * 三元 ? : → 比较 → 加减 → 乘除模 → 一元负 → 原子（数字/标识符/括号/函数调用）。
 */
class Parser {
  private pos = 0;
  constructor(private toks: Tok[], private ctx: Ctx) {}

  parse(): number {
    const v = this.ternary();
    if (this.pos < this.toks.length) throw new Error(`多余 token '${this.peek()?.value}'`);
    return v;
  }

  private peek(): Tok | undefined { return this.toks[this.pos]; }
  private next(): Tok { const t = this.toks[this.pos++]; if (!t) throw new Error('表达式意外结束'); return t; }
  private eatOp(op: string): boolean {
    const t = this.peek();
    if (t && t.kind === 'op' && t.value === op) { this.pos++; return true; }
    return false;
  }

  private ternary(): number {
    const cond = this.comparison();
    if (this.eatOp('?')) {
      const a = this.ternary();
      if (!this.eatOp(':')) throw new Error("三元缺少 ':'");
      const b = this.ternary();
      return cond !== 0 ? a : b;
    }
    return cond;
  }

  private comparison(): number {
    let left = this.addsub();
    for (;;) {
      const t = this.peek();
      if (!t || t.kind !== 'op' || !['<', '>', '<=', '>=', '==', '!='].includes(t.value)) break;
      this.pos++;
      const right = this.addsub();
      switch (t.value) {
        case '<': left = left < right ? 1 : 0; break;
        case '>': left = left > right ? 1 : 0; break;
        case '<=': left = left <= right ? 1 : 0; break;
        case '>=': left = left >= right ? 1 : 0; break;
        case '==': left = left === right ? 1 : 0; break;
        case '!=': left = left !== right ? 1 : 0; break;
      }
    }
    return left;
  }

  private addsub(): number {
    let left = this.muldiv();
    for (;;) {
      const t = this.peek();
      if (!t || t.kind !== 'op' || (t.value !== '+' && t.value !== '-')) break;
      this.pos++;
      const right = this.muldiv();
      left = t.value === '+' ? left + right : left - right;
    }
    return left;
  }

  private muldiv(): number {
    let left = this.unary();
    for (;;) {
      const t = this.peek();
      if (!t || t.kind !== 'op' || !['*', '/', '%'].includes(t.value)) break;
      this.pos++;
      const right = this.unary();
      if (t.value === '*') left = left * right;
      else if (t.value === '/') left = right === 0 ? 0 : left / right;
      else left = right === 0 ? 0 : left % right;
    }
    return left;
  }

  private unary(): number {
    if (this.eatOp('-')) return -this.unary();
    if (this.eatOp('+')) return this.unary();
    return this.atom();
  }

  private atom(): number {
    const t = this.next();
    if (t.kind === 'num') {
      const v = Number(t.value);
      if (!Number.isFinite(v)) throw new Error(`非法数字 '${t.value}'`);
      return v;
    }
    if (t.kind === 'lparen') {
      const v = this.ternary();
      const close = this.next();
      if (close.kind !== 'rparen') throw new Error("缺少 ')'");
      return v;
    }
    if (t.kind === 'id') {
      // 函数调用？
      if (this.peek()?.kind === 'lparen' && FUNCS.has(t.value)) {
        this.pos++; // eat (
        const args: number[] = [];
        if (this.peek()?.kind !== 'rparen') {
          args.push(this.ternary());
          while (this.peek()?.kind === 'comma') { this.pos++; args.push(this.ternary()); }
        }
        const close = this.next();
        if (close.kind !== 'rparen') throw new Error("函数调用缺少 ')'");
        return applyFunc(t.value, args);
      }
      // 标识符 → ctx 取值，缺失为 0
      const v = this.ctx[t.value];
      return typeof v === 'number' && Number.isFinite(v) ? v : 0;
    }
    throw new Error(`意外 token '${t.value}'`);
  }
}

function applyFunc(name: string, args: number[]): number {
  switch (name) {
    case 'min': return args.length ? Math.min(...args) : 0;
    case 'max': return args.length ? Math.max(...args) : 0;
    case 'abs': return Math.abs(args[0] ?? 0);
    case 'floor': return Math.floor(args[0] ?? 0);
    case 'ceil': return Math.ceil(args[0] ?? 0);
    case 'round': return Math.round(args[0] ?? 0);
    case 'clamp': {
      const [x = 0, lo = 0, hi = 0] = args;
      return x < lo ? lo : x > hi ? hi : x;
    }
    default: throw new Error(`未知函数 '${name}'`);
  }
}

/** 编译期缓存：同一公式字符串只 tokenize 一次。 */
const tokenCache = new Map<string, Tok[]>();

/**
 * 求值一条受限算式。失败（语法错/非有限结果）返回 fallback（默认 0）并不抛——
 * 作者公式出错不应崩引擎，但应可被发现（调用方可选择记录）。
 */
export function evalExpr(expr: string, ctx: Ctx, fallback = 0): number {
  try {
    let toks = tokenCache.get(expr);
    if (!toks) { toks = tokenize(expr); tokenCache.set(expr, toks); }
    const v = new Parser(toks, ctx).parse();
    return Number.isFinite(v) ? v : fallback;
  } catch {
    return fallback;
  }
}

/** 严格求值：语法错抛异常（供编辑器校验作者公式用）。 */
export function evalExprStrict(expr: string, ctx: Ctx): number {
  const v = new Parser(tokenize(expr), ctx).parse();
  if (!Number.isFinite(v)) throw new Error('结果非有限数');
  return v;
}

/**
 * 抽取一条公式里的引用（供编辑器/后端做「未知引用拒存」校验）：
 * braced = 花括号引用 {x} 的内容；bare = 花括号外的裸标识符（函数名除外，书写规范应为花括号）。
 */
export function extractRefs(expr: string): { braced: string[]; bare: string[] } {
  const braced = [...new Set([...expr.matchAll(/\{([^}]*)\}/g)].map((m) => m[1]!.trim()).filter(Boolean))];
  const stripped = expr.replace(/\{[^}]*\}/g, ' ');
  const bare = [...new Set((stripped.match(/[A-Za-z_一-龥][A-Za-z0-9_一-龥]*/g) ?? []).filter((t) => !FUNCS.has(t)))];
  return { braced, bare };
}
