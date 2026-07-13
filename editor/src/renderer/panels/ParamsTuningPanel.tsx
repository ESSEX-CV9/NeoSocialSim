import { useState } from 'react';
import { Segmented, useI18n } from '@socialsim/ui';
import type { PanelProps } from './types.js';
import { ParamsPanel } from './ParamsPanel.js';
import { TuningPanel } from './TuningPanel.js';

/**
 * 参数与调参（合并面板，tmp-编辑器小改清单 #6）：把原「参数定义」与「确定性调参」两个面板合成一个，
 * 顶部标签切换（各带 icon）。从搭世界枢纽提出，作为独立注册面板。两子面板逻辑原样复用。
 */
export function ParamsTuningPanel(props: PanelProps) {
  const { t } = useI18n();
  const [tab, setTab] = useState<'params' | 'tuning'>('params');
  return (
    <div className="flex flex-col h-full min-h-0">
      <div className="flex items-center gap-2 px-3 py-1.5 border-b border-(--border) shrink-0">
        <Segmented
          options={[
            { value: 'params', label: <span className="flex items-center gap-1"><i className="ri-sliders-line" />{t('paramsTuning.tab.params')}</span> },
            { value: 'tuning', label: <span className="flex items-center gap-1"><i className="ri-equalizer-line" />{t('paramsTuning.tab.tuning')}</span> },
          ]}
          value={tab}
          onChange={setTab}
        />
      </div>
      <div className="flex-1 min-h-0">
        {tab === 'params' ? <ParamsPanel {...props} /> : <TuningPanel {...props} />}
      </div>
    </div>
  );
}
