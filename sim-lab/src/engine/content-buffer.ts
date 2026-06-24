/**
 * 成品帖消费缓冲池（纯内存、无外部依赖，浏览器/headless 通用）：夹在「异步 LLM 补水」与「同步发帖」之间的水库。
 * 发帖时按 键 取走一条现成的 LLM 成品帖（消费即少一条）；取不到 → 调用方落回确定性组装（兜底）。
 * 补水（refill-system，node-only）异步往里填，与发帖解耦——发帖永不等 LLM、永不失败。
 * 键 = 形态|场景|模式（与 selectPool 选中的池维度一致，对齐「复用现有池子键」）。
 * 装回 simulator 时这是 npc-state 之外的世界级运行时态。
 */
export class ContentBuffer {
  private store = new Map<string, string[]>();

  /** 某键当前余量。 */
  level(key: string): number {
    return this.store.get(key)?.length ?? 0;
  }

  /** 取走一条（FIFO，先填先用）；空则 null。 */
  draw(key: string): string | null {
    const arr = this.store.get(key);
    if (!arr || arr.length === 0) return null;
    return arr.shift() ?? null;
  }

  /** 填入若干条，超过 max 丢弃最旧的（保留新生成的）。 */
  fill(key: string, texts: string[], max: number): void {
    const arr = this.store.get(key) ?? [];
    arr.push(...texts);
    if (arr.length > max) arr.splice(0, arr.length - max);
    this.store.set(key, arr);
  }

  /** 全部键当前余量（UI / 调试用）。 */
  levels(): Record<string, number> {
    const out: Record<string, number> = {};
    for (const [k, v] of this.store) out[k] = v.length;
    return out;
  }

  /** 缓冲池总余量。 */
  total(): number {
    let n = 0;
    for (const v of this.store.values()) n += v.length;
    return n;
  }
}

/** 缓冲键：形态|场景|模式。与 selectPool 选中池的维度对齐（复用现有池子键）。 */
export function bufferKey(scene: string, mode: string | undefined): string {
  return `standalone|${scene}|${mode ?? ''}`;
}
