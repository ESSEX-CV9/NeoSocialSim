import { useState } from 'react';
import { Button, useI18n } from '@socialsim/ui';
import { api } from '../npc/ui.js';

/** 定义新参数弹窗：最小三项（名字/ID/范围/类型），细节创建后在「运作设置」卡里平铺配置。
 *  从 BridgePanel 抽出，供「参数定义」独立面板（搭世界）与下行桥共用。
 *  已按重构重建表现层：设计系统组件 + 令牌 + 全 i18n；创建逻辑复用。 */
export function NewParamModal({ onCreated, onClose }: { onCreated: (key: string) => void; onClose: () => void }) {
  const { t } = useI18n();
  const [name, setName] = useState('');
  const [key, setKey] = useState('');
  const [keyTouched, setKeyTouched] = useState(false);
  const [min, setMin] = useState(0);
  const [max, setMax] = useState(100);
  const [kind, setKind] = useState<'cumulative' | 'derived' | 'enum'>('cumulative');
  const [valuesText, setValuesText] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const enumValues = valuesText.split(/[,，、]/).map((s) => s.trim()).filter(Boolean);

  async function create(): Promise<void> {
    setBusy(true);
    setErr(null);
    const entry: Record<string, unknown> = kind === 'enum'
      ? { displayName: name.trim(), kind, values: enumValues, baseline: enumValues[0], llmAdjustable: true }
      : kind === 'cumulative'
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
  const lab = 'w-20 shrink-0 text-[11px] text-(--text-dim)';
  return (
    <div className="fixed inset-0 z-50 bg-black/60 flex items-center justify-center" onClick={onClose}>
      <div className="w-105 bg-(--surface) border border-(--border) rounded-xl shadow-xl p-4 flex flex-col gap-2.5" onClick={(e) => e.stopPropagation()}>
        <div className="font-semibold text-sm">{t('bridge.newParam.title')}</div>
        <div className={row}>
          <span className={lab}>{t('bridge.newParam.name')}</span>
          <input className="ui-input flex-1" autoFocus placeholder={t('bridge.newParam.name.ph')} value={name}
            onChange={(e) => { setName(e.target.value); if (!keyTouched) setKey(e.target.value.replace(/[^A-Za-z0-9_一-龥]/g, '')); }} />
        </div>
        <div className={row}>
          <span className={lab}>{t('bridge.newParam.id')}</span>
          <input className="ui-input flex-1 font-mono" placeholder={t('bridge.newParam.id.ph')} value={key}
            onChange={(e) => { setKey(e.target.value); setKeyTouched(true); }} />
        </div>
        <div className="text-[11px] text-(--text-dim) ml-22">{t('bridge.newParam.idNote')}</div>
        <div className={row}>
          <span className={lab}>{t('bridge.newParam.kind')}</span>
          <label className="text-xs flex items-center gap-1">
            <input type="radio" className="accent-(--accent)" checked={kind === 'cumulative'} onChange={() => setKind('cumulative')} /> {t('bridge.newParam.kind.cumulative')}
          </label>
          <label className="text-xs flex items-center gap-1">
            <input type="radio" className="accent-(--accent)" checked={kind === 'derived'} onChange={() => setKind('derived')} /> {t('bridge.newParam.kind.derived')}
          </label>
          <label className="text-xs flex items-center gap-1" title={t('bridge.newParam.kind.enumTitle')}>
            <input type="radio" className="accent-(--accent)" checked={kind === 'enum'} onChange={() => setKind('enum')} /> {t('bridge.newParam.kind.enum')}
          </label>
        </div>
        {kind !== 'enum' && (
          <div className={row}>
            <span className={lab}>{t('bridge.newParam.range')}</span>
            <input className="ui-input w-20" type="number" value={min} onChange={(e) => setMin(Number(e.target.value))} /> ~
            <input className="ui-input w-20" type="number" value={max} onChange={(e) => setMax(Number(e.target.value))} />
          </div>
        )}
        {kind === 'enum' && (
          <div className={row}>
            <span className={lab}>{t('bridge.newParam.values')}</span>
            <input className="ui-input flex-1" placeholder={t('bridge.newParam.values.ph')} value={valuesText} onChange={(e) => setValuesText(e.target.value)} />
          </div>
        )}
        <div className="text-[11px] text-(--text-dim) ml-22">{kind === 'enum' ? t('bridge.newParam.enumNote') : t('bridge.newParam.note')}</div>
        {err && <div className="text-[11px]" style={{ color: 'var(--crit)' }}>{err}</div>}
        <div className="flex justify-end gap-2">
          <Button size="sm" onClick={onClose}>{t('bridge.cancel')}</Button>
          <Button variant="primary" size="sm" disabled={busy || !name.trim() || !key.trim() || (kind === 'enum' && !enumValues.length)} onClick={() => void create()}>{t('bridge.newParam.create')}</Button>
        </div>
      </div>
    </div>
  );
}
