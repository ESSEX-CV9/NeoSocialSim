import { useEffect, useState } from 'react';
import type { Fragment } from '@socialsim/shared';

/**
 * 可复用片段编辑器：编辑一组候选片段（用词/句子），每条 = 文本 + 可选高级标签。
 * 用于「组件编辑」与「池的片段覆盖」（对象池的 主体/卖点/黑点、回复池的主干句等）。
 *
 * 标签里**只有 preferredAlignment（腔调偏好）当前真生效**（组装按说话人 alignment 加权选片段）；
 * 说话人/对象派系、话题、语域、精力档已在 schema、但确定性引擎暂未消费——面板标注「待状态机层」，
 * 作者可预先标注、数据不丢，待状态机层接上即生效。
 */

const inputCls = 'bg-(--chip) border border-(--border) rounded px-2 py-1 text-xs text-(--text) outline-none focus:border-(--blue)';
const btnCls = 'px-2 py-1 text-xs rounded-lg bg-(--chip) border border-(--border) text-(--text) hover:bg-[#2a2e33] cursor-pointer';

/** 编辑态片段：派系/话题/alignment 用原始字符串存，避免受控输入的「边打边拆」抖动。 */
interface EditFrag {
  text: string;
  law: string; mor: string; tol: string; // preferredAlignment 三项（空 = 不设）
  speaker: string; target: string; topics: string; // 逗号分隔
  register: string; energy: string;
  open: boolean;
}

function splitChips(s: string): string[] {
  return s.split(/[,，]/).map((x) => x.trim()).filter(Boolean);
}

/** 文本里引用了哪些占位符 {key}（去掉 :变体）但在 known 里找不到来源。 */
function unknownPlaceholders(text: string, known: Set<string>): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(/\{([^{}:]+)(?::[^{}]+)?\}/g)) {
    const key = (m[1] ?? '').trim();
    if (key && !known.has(key) && !out.includes(key)) out.push(key);
  }
  return out;
}
function numOrEmpty(v: number | undefined): string {
  return typeof v === 'number' ? String(v) : '';
}

function toEdit(frags: Fragment[]): EditFrag[] {
  return frags.map((f) => ({
    text: f.text,
    law: numOrEmpty(f.preferredAlignment?.lawfulness),
    mor: numOrEmpty(f.preferredAlignment?.morality),
    tol: numOrEmpty(f.preferredAlignment?.tolerance),
    speaker: (f.speakerFaction ?? []).join(', '),
    target: (f.targetFaction ?? []).join(', '),
    topics: (f.topics ?? []).join(', '),
    register: f.register ?? '',
    energy: f.energyLevel ?? '',
    open: false,
  }));
}

function build(items: EditFrag[]): Fragment[] {
  const out: Fragment[] = [];
  for (const ef of items) {
    if (!ef.text.trim()) continue;
    const f: Fragment = { text: ef.text };
    const pa: { lawfulness?: number; morality?: number; tolerance?: number } = {};
    if (ef.law !== '') pa.lawfulness = Number(ef.law);
    if (ef.mor !== '') pa.morality = Number(ef.mor);
    if (ef.tol !== '') pa.tolerance = Number(ef.tol);
    if (Object.keys(pa).length) f.preferredAlignment = pa;
    const sp = splitChips(ef.speaker); if (sp.length) f.speakerFaction = sp;
    const tg = splitChips(ef.target); if (tg.length) f.targetFaction = tg;
    const tp = splitChips(ef.topics); if (tp.length) f.topics = tp;
    if (ef.register === 'slang' || ef.register === 'casual' || ef.register === 'formal') f.register = ef.register;
    if (ef.energy === 'low' || ef.energy === 'mid' || ef.energy === 'high') f.energyLevel = ef.energy;
    out.push(f);
  }
  return out;
}

/** 该条片段设了几个高级标签（给折叠态显示）。 */
function tagCount(ef: EditFrag): number {
  let n = 0;
  if (ef.law || ef.mor || ef.tol) n++;
  if (splitChips(ef.speaker).length) n++;
  if (splitChips(ef.target).length) n++;
  if (splitChips(ef.topics).length) n++;
  if (ef.register) n++;
  if (ef.energy) n++;
  return n;
}

export function FragmentListEditor({ initial, resetKey, onChange, knownKeys }: {
  initial: Fragment[];
  /** 切换被编辑条目时变化 → 重新从 initial 初始化。 */
  resetKey: string;
  onChange: (frags: Fragment[]) => void;
  /** 占位符 {key} 的已知来源（组件名 ∪ 本池片段覆盖名 ∪ 通用/绑定占位符）；提供则对无来源占位符告警。 */
  knownKeys?: Set<string>;
}) {
  const [items, setItems] = useState<EditFrag[]>(() => toEdit(initial));
  const [bulk, setBulk] = useState('');
  const [showBulk, setShowBulk] = useState(false);

  // 切换条目时重置并回吐一次初始值。
  useEffect(() => {
    const e = toEdit(initial);
    setItems(e);
    onChange(build(e));
    setBulk('');
  }, [resetKey]); // eslint-disable-line react-hooks/exhaustive-deps

  function commit(next: EditFrag[]): void { setItems(next); onChange(build(next)); }
  function patch(i: number, p: Partial<EditFrag>): void { commit(items.map((x, j) => (j === i ? { ...x, ...p } : x))); }
  function addOne(): void { commit([...items, { text: '', law: '', mor: '', tol: '', speaker: '', target: '', topics: '', register: '', energy: '', open: true }]); }
  function appendBulk(): void {
    const added = bulk.split('\n').map((l) => l.trim()).filter(Boolean)
      .map((text) => ({ text, law: '', mor: '', tol: '', speaker: '', target: '', topics: '', register: '', energy: '', open: false }));
    if (added.length) { commit([...items, ...added]); setBulk(''); setShowBulk(false); }
  }

  return (
    <div className="space-y-1.5">
      {items.map((ef, i) => {
        const tc = tagCount(ef);
        const warn = knownKeys ? unknownPlaceholders(ef.text, knownKeys) : [];
        return (
          <div key={i} className="rounded-lg border border-(--border) bg-(--panel)">
            <div className="flex items-center gap-1.5 p-1.5">
              <input
                className={`${inputCls} flex-1`}
                value={ef.text}
                onChange={(e) => patch(i, { text: e.target.value })}
                placeholder="片段文本（可含 {组件名} 占位符）"
              />
              <button
                className={`px-1.5 py-1 text-[11px] rounded-lg border cursor-pointer ${ef.open ? 'bg-(--blue) border-(--blue) text-white' : tc ? 'bg-(--chip) border-(--blue) text-(--blue)' : 'bg-(--chip) border-(--border) text-(--dim)'}`}
                onClick={() => patch(i, { open: !ef.open })}
                title="高级标签"
              >
                <i className="ri-price-tag-3-line" />{tc > 0 && ` ${tc}`}
              </button>
              <button className="px-1.5 py-1 text-(--pink) cursor-pointer" title="删除" onClick={() => commit(items.filter((_, j) => j !== i))}>
                <i className="ri-close-line" />
              </button>
            </div>
            {warn.length > 0 && (
              <div className="px-2 pb-1.5 text-[11px] text-(--amber)">
                <i className="ri-error-warning-line" /> 占位符 {warn.map((k) => `{${k}}`).join(' ')} 无来源——既不是组件、也不是本池片段覆盖，组装时含它的片段会被丢弃。
              </div>
            )}
            {ef.open && (
              <div className="px-2 pb-2 space-y-2 border-t border-[#15171b] pt-2">
                {/* 生效：腔调偏好（alignment 加权） */}
                <div>
                  <div className="text-[11px] text-(--green) mb-1"><i className="ri-checkbox-circle-line" /> 腔调偏好 preferredAlignment（已生效：按说话人 alignment 加权选此片段）</div>
                  <div className="flex items-center gap-2 flex-wrap text-[11px] text-(--dim)">
                    <label className="flex items-center gap-1">守序<input className={`${inputCls} w-16`} type="number" value={ef.law} placeholder="-100~100" onChange={(e) => patch(i, { law: e.target.value })} /></label>
                    <label className="flex items-center gap-1">善恶<input className={`${inputCls} w-16`} type="number" value={ef.mor} placeholder="-100~100" onChange={(e) => patch(i, { mor: e.target.value })} /></label>
                    <label className="flex items-center gap-1">容差<input className={`${inputCls} w-14`} type="number" value={ef.tol} placeholder="可选" onChange={(e) => patch(i, { tol: e.target.value })} /></label>
                  </div>
                </div>
                {/* 待状态机层消费 */}
                <div>
                  <div className="text-[11px] text-(--amber) mb-1"><i className="ri-time-line" /> 以下标签待状态机层消费（现在可预先标注、暂不影响组装）</div>
                  <div className="grid grid-cols-2 gap-1.5 text-[11px] text-(--dim)">
                    <label className="flex items-center gap-1">说话人派系<input className={`${inputCls} flex-1`} value={ef.speaker} placeholder="逗号分隔" onChange={(e) => patch(i, { speaker: e.target.value })} /></label>
                    <label className="flex items-center gap-1">对象派系<input className={`${inputCls} flex-1`} value={ef.target} placeholder="逗号分隔" onChange={(e) => patch(i, { target: e.target.value })} /></label>
                    <label className="flex items-center gap-1">话题<input className={`${inputCls} flex-1`} value={ef.topics} placeholder="逗号分隔" onChange={(e) => patch(i, { topics: e.target.value })} /></label>
                    <span className="flex items-center gap-1.5">
                      <label className="flex items-center gap-1">语域
                        <select className={inputCls} value={ef.register} onChange={(e) => patch(i, { register: e.target.value })}>
                          <option value="">任意</option><option value="slang">黑话</option><option value="casual">口语</option><option value="formal">正式</option>
                        </select>
                      </label>
                      <label className="flex items-center gap-1">精力
                        <select className={inputCls} value={ef.energy} onChange={(e) => patch(i, { energy: e.target.value })}>
                          <option value="">任意</option><option value="low">低</option><option value="mid">中</option><option value="high">高</option>
                        </select>
                      </label>
                    </span>
                  </div>
                </div>
              </div>
            )}
          </div>
        );
      })}

      <div className="flex items-center gap-2 pt-0.5">
        <button className={btnCls} onClick={addOne}><i className="ri-add-line" /> 加一条</button>
        <button className={btnCls} onClick={() => setShowBulk((v) => !v)}><i className="ri-clipboard-line" /> 批量粘贴</button>
        {!items.length && <span className="text-(--dim) text-[11px]">还没有片段。</span>}
      </div>
      {showBulk && (
        <div className="space-y-1.5">
          <textarea className={`${inputCls} w-full h-24 font-mono`} value={bulk} onChange={(e) => setBulk(e.target.value)} placeholder="每行一条纯文本片段，点「追加」批量加入（适合 主体/用词 这类词库）" />
          <button className={btnCls} onClick={appendBulk}><i className="ri-add-line" /> 追加 {bulk.split('\n').map((l) => l.trim()).filter(Boolean).length} 条</button>
        </div>
      )}
    </div>
  );
}
