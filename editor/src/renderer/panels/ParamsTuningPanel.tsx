import type { PanelProps } from './types.js';
import { TuningPanel } from './TuningPanel.js';

/**
 * 确定性调参面板：世界级旋钮（衰减率/系数/阈值/概率的世界覆盖）。
 * 变量面板重构后，原「参数定义」页签迁入「变量」面板，本面板只留调参（面板 id/动线沿用，只换内容）。
 */
export function ParamsTuningPanel(props: PanelProps) {
  return <TuningPanel {...props} />;
}
