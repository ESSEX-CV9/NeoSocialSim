import { useState } from 'react';
import { Button, useI18n } from '@socialsim/ui';
import type { VariableCard, VariableKind } from '@socialsim/shared';

/**
 * 新建变量面板弹窗：最小几项（名字 / 稳定键 / 类型 / 范围或候选值）；细节创建后在卡编辑器里一次填完。
 * 不自持久化——按类型拼一张最小卡交给调用方（世界卡走 PUT /api/variables/:key、私有卡进角色文件 cards 节）。
 */
export function NewVariableModal({ onCreate, onClose, titleKey, takenKeys }: {
  onCreate: (key: string, card: VariableCard) => void;
  onClose: () => void;
  /** 弹窗标题 i18n 键（世界卡 vs 私有卡文案不同）。 */
  titleKey: string;
  /** 已占用的稳定键：撞名则内联报错并禁用创建，避免静默覆盖同名卡。 */
  takenKeys?: string[];
}) {
  const { t } = useI18n();
  const [name, setName] = useState('');
  const [key, setKey] = useState('');
  const [keyTouched, setKeyTouched] = useState(false);
  const [min, setMin] = useState(0);
  const [max, setMax] = useState(100);
  const [kind, setKind] = useState<VariableKind>('cumulative');
  const [values, setValues] = useState<string[]>(['']);

  const enumValues = [...new Set(values.map((s) => s.trim()).filter(Boolean))];
  const taken = (takenKeys ?? []).includes(key.trim());

  function create(): void {
    const k = key.trim();
    if ((takenKeys ?? []).includes(k)) return;
    const displayName = name.trim();
    const card: VariableCard = kind === 'enum'
      ? { key: k, displayName, kind: 'enum', values: enumValues, ...(enumValues[0] ? { baseline: enumValues[0] } : { freeText: true }), llmAdjustable: true }
      : kind === 'cumulative'
        ? { key: k, displayName, kind: 'cumulative', range: [min, max], baseline: min, decay: { mode: 'none' }, llmAdjustable: false }
        : { key: k, displayName, kind: 'derived', range: [min, max] };
    onCreate(k, card);
  }

  const row = 'flex items-center gap-2';
  const lab = 'w-20 shrink-0 text-[11px] text-(--text-dim)';
  return (
    <div className="fixed inset-0 z-50 bg-black/60 flex items-center justify-center" onClick={onClose}>
      <div className="w-105 bg-(--surface) border border-(--border) rounded-xl shadow-xl p-4 flex flex-col gap-2.5" onClick={(e) => e.stopPropagation()}>
        <div className="font-semibold text-sm">{t(titleKey)}</div>
        <div className={row}>
          <span className={lab}>{t('variables.new.name')}</span>
          <input className="ui-input flex-1" autoFocus placeholder={t('variables.new.name.ph')} value={name}
            onChange={(e) => { setName(e.target.value); if (!keyTouched) setKey(e.target.value.replace(/[^A-Za-z0-9_一-龥]/g, '')); }} />
        </div>
        <div className={row}>
          <span className={lab}>{t('variables.new.id')}</span>
          <input className="ui-input flex-1 font-mono" placeholder={t('variables.new.id.ph')} value={key}
            onChange={(e) => { setKey(e.target.value); setKeyTouched(true); }} />
        </div>
        <div className="text-[11px] text-(--text-dim) ml-22">{t('variables.new.idNote')}</div>
        {taken && <div className="text-[11px] text-(--crit) ml-22">{t('variables.new.keyTaken')}</div>}
        <div className={row}>
          <span className={lab}>{t('variables.new.kind')}</span>
          <label className="text-xs flex items-center gap-1"><input type="radio" className="accent-(--accent)" checked={kind === 'cumulative'} onChange={() => setKind('cumulative')} /> {t('variables.kind.cumulative')}</label>
          <label className="text-xs flex items-center gap-1"><input type="radio" className="accent-(--accent)" checked={kind === 'derived'} onChange={() => setKind('derived')} /> {t('variables.kind.derived')}</label>
          <label className="text-xs flex items-center gap-1" title={t('variables.new.kind.enumTitle')}><input type="radio" className="accent-(--accent)" checked={kind === 'enum'} onChange={() => setKind('enum')} /> {t('variables.kind.enum')}</label>
        </div>
        {kind !== 'enum' ? (
          <div className={row}>
            <span className={lab}>{t('variables.new.range')}</span>
            <input className="ui-input w-20" type="number" value={min} onChange={(e) => setMin(Number(e.target.value))} /> ~
            <input className="ui-input w-20" type="number" value={max} onChange={(e) => setMax(Number(e.target.value))} />
          </div>
        ) : (
          <div className={`${row} items-start`}>
            <span className={`${lab} pt-1`}>{t('variables.new.values')}</span>
            <div className="space-y-1 flex-1">
              {values.map((v, i) => (
                <div key={i} className="flex items-center gap-1.5">
                  <input className="ui-input w-48" placeholder={t('variables.def.value.ph')} value={v}
                    onChange={(e) => setValues(values.map((x, j) => (j === i ? e.target.value : x)))} />
                  <button className="text-(--text-dim) hover:text-(--crit) cursor-pointer text-xs" onClick={() => setValues(values.filter((_, j) => j !== i))}>✕</button>
                </div>
              ))}
              <Button size="sm" onClick={() => setValues([...values, ''])}>{t('variables.def.values.add')}</Button>
              {!enumValues.length && <div className="text-[11px] text-(--text-dim)">{t('variables.def.values.empty')}</div>}
            </div>
          </div>
        )}
        <div className="text-[11px] text-(--text-dim) ml-22">{kind === 'enum' ? t('variables.new.enumNote') : t('variables.new.note')}</div>
        <div className="flex justify-end gap-2">
          <Button size="sm" onClick={onClose}>{t('bridge.cancel')}</Button>
          <Button variant="primary" size="sm" disabled={!name.trim() || !key.trim() || taken} onClick={create}>{t('variables.new.create')}</Button>
        </div>
      </div>
    </div>
  );
}
