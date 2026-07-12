import { useEffect, useState } from 'react';
import type { Fragment } from '@socialsim/shared';
import { Button, useI18n } from '@socialsim/ui';

/**
 * 可复用片段编辑器：编辑一组候选片段（用词/句子），每条 = 文本 + 可选高级标签。
 * 用于「组件编辑」与「池的片段覆盖」（对象池的 主体/卖点/黑点、回复池的主干句等）。
 *
 * 标签里**只有 preferredAlignment（腔调偏好）当前真生效**（组装按说话人 alignment 加权选片段）；
 * 说话人/对象派系、话题、语域、精力档已在 schema、但确定性引擎暂未消费——面板标注「待状态机层」，
 * 作者可预先标注、数据不丢，待状态机层接上即生效。
 */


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
  const { t } = useI18n();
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

  const bulkCount = bulk.split('\n').map((l) => l.trim()).filter(Boolean).length;

  return (
    <div className="space-y-1.5">
      {items.map((ef, i) => {
        const tc = tagCount(ef);
        const warn = knownKeys ? unknownPlaceholders(ef.text, knownKeys) : [];
        return (
          <div key={i} className="rounded-lg border border-(--border) bg-(--surface)">
            <div className="flex items-center gap-1.5 p-1.5">
              <input
                className="ui-input flex-1"
                value={ef.text}
                onChange={(e) => patch(i, { text: e.target.value })}
                placeholder={t('pools.frag.text.ph')}
              />
              <button
                className={`px-1.5 py-1 text-[11px] rounded-lg border cursor-pointer ${ef.open ? 'bg-(--accent) border-(--accent) text-white' : tc ? 'bg-(--card) border-(--accent) text-(--accent)' : 'bg-(--card) border-(--border) text-(--text-dim)'}`}
                onClick={() => patch(i, { open: !ef.open })}
                title={t('pools.frag.advanced')}
              >
                <i className="ri-price-tag-3-line" />{tc > 0 && ` ${tc}`}
              </button>
              <button className="px-1.5 py-1 text-(--crit) cursor-pointer" title={t('pools.frag.delete')} onClick={() => commit(items.filter((_, j) => j !== i))}>
                <i className="ri-close-line" />
              </button>
            </div>
            {warn.length > 0 && (
              <div className="px-2 pb-1.5 text-[11px] text-(--warn)">
                <i className="ri-error-warning-line" /> {t('pools.frag.unknownPh', { ph: warn.map((k) => `{${k}}`).join(' ') })}
              </div>
            )}
            {ef.open && (
              <div className="px-2 pb-2 space-y-2 border-t border-(--border) pt-2">
                {/* 生效：腔调偏好（alignment 加权） */}
                <div>
                  <div className="text-[11px] text-(--good) mb-1"><i className="ri-checkbox-circle-line" /> {t('pools.frag.alignment')}</div>
                  <div className="flex items-center gap-2 flex-wrap text-[11px] text-(--text-dim)">
                    <label className="flex items-center gap-1">{t('pools.frag.law')}<input className="ui-input w-16" type="number" value={ef.law} placeholder={t('pools.frag.range.ph')} onChange={(e) => patch(i, { law: e.target.value })} /></label>
                    <label className="flex items-center gap-1">{t('pools.frag.mor')}<input className="ui-input w-16" type="number" value={ef.mor} placeholder={t('pools.frag.range.ph')} onChange={(e) => patch(i, { mor: e.target.value })} /></label>
                    <label className="flex items-center gap-1">{t('pools.frag.tol')}<input className="ui-input w-14" type="number" value={ef.tol} placeholder={t('pools.frag.optional.ph')} onChange={(e) => patch(i, { tol: e.target.value })} /></label>
                  </div>
                </div>
                {/* 待状态机层消费 */}
                <div>
                  <div className="text-[11px] text-(--warn) mb-1"><i className="ri-time-line" /> {t('pools.frag.pending')}</div>
                  <div className="grid grid-cols-2 gap-1.5 text-[11px] text-(--text-dim)">
                    <label className="flex items-center gap-1">{t('pools.frag.speakerFaction')}<input className="ui-input flex-1" value={ef.speaker} placeholder={t('pools.frag.commaSep.ph')} onChange={(e) => patch(i, { speaker: e.target.value })} /></label>
                    <label className="flex items-center gap-1">{t('pools.frag.targetFaction')}<input className="ui-input flex-1" value={ef.target} placeholder={t('pools.frag.commaSep.ph')} onChange={(e) => patch(i, { target: e.target.value })} /></label>
                    <label className="flex items-center gap-1">{t('pools.frag.topics')}<input className="ui-input flex-1" value={ef.topics} placeholder={t('pools.frag.commaSep.ph')} onChange={(e) => patch(i, { topics: e.target.value })} /></label>
                    <span className="flex items-center gap-1.5">
                      <label className="flex items-center gap-1">{t('pools.frag.register')}
                        <select className="ui-input" value={ef.register} onChange={(e) => patch(i, { register: e.target.value })}>
                          <option value="">{t('pools.frag.any')}</option><option value="slang">{t('pools.frag.register.slang')}</option><option value="casual">{t('pools.frag.register.casual')}</option><option value="formal">{t('pools.frag.register.formal')}</option>
                        </select>
                      </label>
                      <label className="flex items-center gap-1">{t('pools.frag.energy')}
                        <select className="ui-input" value={ef.energy} onChange={(e) => patch(i, { energy: e.target.value })}>
                          <option value="">{t('pools.frag.any')}</option><option value="low">{t('pools.frag.energy.low')}</option><option value="mid">{t('pools.frag.energy.mid')}</option><option value="high">{t('pools.frag.energy.high')}</option>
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
        <Button size="sm" icon="ri-add-line" onClick={addOne}>{t('pools.frag.addOne')}</Button>
        <Button size="sm" icon="ri-clipboard-line" onClick={() => setShowBulk((v) => !v)}>{t('pools.frag.bulk')}</Button>
        {!items.length && <span className="text-(--text-dim) text-[11px]">{t('pools.frag.empty')}</span>}
      </div>
      {showBulk && (
        <div className="space-y-1.5">
          <textarea className="ui-input w-full h-24 font-mono" value={bulk} onChange={(e) => setBulk(e.target.value)} placeholder={t('pools.frag.bulk.ph')} />
          <Button size="sm" icon="ri-add-line" onClick={appendBulk}>{t('pools.frag.append', { n: bulkCount })}</Button>
        </div>
      )}
    </div>
  );
}
