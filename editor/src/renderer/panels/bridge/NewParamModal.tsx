import { useState } from 'react';
import { api } from '../npc/ui.js';
import { btn, btnPrimary, input } from '../../ui.js';

/** 定义新参数弹窗：最小三项（名字/ID/范围/类型），细节创建后在「运作设置」卡里平铺配置。
 *  从 BridgePanel 抽出，供「参数定义」独立面板（搭世界）与下行桥共用。 */
export function NewParamModal({ onCreated, onClose }: { onCreated: (key: string) => void; onClose: () => void }) {
  const [name, setName] = useState('');
  const [key, setKey] = useState('');
  const [keyTouched, setKeyTouched] = useState(false);
  const [min, setMin] = useState(0);
  const [max, setMax] = useState(100);
  const [kind, setKind] = useState<'cumulative' | 'derived'>('cumulative');
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function create(): Promise<void> {
    setBusy(true);
    setErr(null);
    const entry: Record<string, unknown> = kind === 'cumulative'
      ? { displayName: name.trim(), range: [min, max], kind, baseline: min, decay: { mode: 'none' }, llmAdjustable: false }
      : { displayName: name.trim(), range: [min, max], kind };
    try {
      const res = await api(`/api/params/${encodeURIComponent(key.trim())}`, 'PUT', entry);
      if (res.ok) onCreated(key.trim());
      else {
        const data = (await res.json().catch(() => ({}))) as { error?: string };
        setErr(data.error ?? `HTTP ${res.status}`);
      }
    } catch (e) {
      setErr(String(e));
    } finally {
      setBusy(false);
    }
  }

  const row = 'flex items-center gap-2';
  const lab = 'w-20 shrink-0 text-[11px] text-(--dim)';
  return (
    <div className="fixed inset-0 z-50 bg-black/60 flex items-center justify-center" onClick={onClose}>
      <div className="w-105 bg-(--panel) border border-(--border) rounded-xl p-4 flex flex-col gap-2.5" onClick={(e) => e.stopPropagation()}>
        <div className="font-semibold text-sm">定义新参数</div>
        <div className={row}>
          <span className={lab}>名字</span>
          <input className={`${input} flex-1`} autoFocus placeholder="如：恰饭压力" value={name}
            onChange={(e) => { setName(e.target.value); if (!keyTouched) setKey(e.target.value.replace(/[^A-Za-z0-9_一-龥]/g, '')); }} />
        </div>
        <div className={row}>
          <span className={lab}>ID（稳定键）</span>
          <input className={`${input} flex-1 font-mono`} placeholder="随名字自动带出，可改成英文" value={key}
            onChange={(e) => { setKey(e.target.value); setKeyTouched(true); }} />
        </div>
        <div className="text-[11px] text-(--dim) ml-22">ID 会写进文件和公式、创建后不可改；名字随时可改，公式和面板自动跟着显示新名字。</div>
        <div className={row}>
          <span className={lab}>取值范围</span>
          <input className={`${input} w-20`} type="number" value={min} onChange={(e) => setMin(Number(e.target.value))} /> ~
          <input className={`${input} w-20`} type="number" value={max} onChange={(e) => setMax(Number(e.target.value))} />
        </div>
        <div className={row}>
          <span className={lab}>类型</span>
          <label className="text-xs flex items-center gap-1">
            <input type="radio" className="accent-(--blue)" checked={kind === 'cumulative'} onChange={() => setKind('cumulative')} /> 累积型
          </label>
          <label className="text-xs flex items-center gap-1">
            <input type="radio" className="accent-(--blue)" checked={kind === 'derived'} onChange={() => setKind('derived')} /> 派生型
          </label>
        </div>
        <div className="text-[11px] text-(--dim) ml-22">创建后在「运作设置」里配起始值、公式、大模型刻度，再切分档写提示词材料。</div>
        {err && <div className="text-[11px]" style={{ color: 'var(--pink)' }}>{err}</div>}
        <div className="flex justify-end gap-2">
          <button className={btn} onClick={onClose}>取消</button>
          <button className={btnPrimary} disabled={busy || !name.trim() || !key.trim()} onClick={() => void create()}>创建参数</button>
        </div>
      </div>
    </div>
  );
}
