import { useEffect, useState } from 'react';
import type { NpcRuntime } from '../../engine/types';
import type { AgentConfig, AgentStep, LlmStatus } from '../../agent-protocol';
import { fetchAgentConfig, fetchLlmStatus, saveAgentConfig } from '../agent-client';
import { AgentStepView } from './AgentStep';
import { PersonaEditor } from './PersonaEditor';

/**
 * Agent 面板（Cursor 式）：上=LLM 状态 + 旋钮/人设话术设置；中=选 NPC 触发；下=本次运行的步骤（按工具 GUI 可视化）。
 * LLM 真正在 node 端跑（见 src/server），本面板只调 /lab-api。
 */
export function AgentPanel({
  npcs,
  runAgent,
  agentRunning,
  agentNpcId,
  agentSteps,
  agentError,
}: {
  npcs: NpcRuntime[];
  runAgent: (npcId: number) => void;
  agentRunning: boolean;
  agentNpcId: number | null;
  agentSteps: AgentStep[];
  agentError: string | null;
}) {
  const [status, setStatus] = useState<LlmStatus | null>(null);
  const [cfg, setCfg] = useState<AgentConfig | null>(null);
  const [saved, setSaved] = useState(false);
  const [pickId, setPickId] = useState<number | null>(null);
  const [showSettings, setShowSettings] = useState(false);

  useEffect(() => {
    void fetchLlmStatus().then(setStatus);
    void fetchAgentConfig().then(setCfg);
  }, []);

  const onSave = async () => {
    if (!cfg) return;
    setCfg(await saveAgentConfig(cfg));
    setSaved(true);
    setTimeout(() => setSaved(false), 1500);
  };

  const target = pickId ?? npcs[0]?.profile.userId ?? null;

  return (
    <div className="col col-agent">
      <div className="col-head">🤖 Agent（LLM）</div>

      <div className="agent-status">
        {status == null
          ? '检测 LLM…'
          : status.configured
            ? `LLM 就绪：${status.provider} / ${status.model}`
            : '⚠ 未配置 LLM（data/llm-config.json 缺 key）'}
        <button className="link" onClick={() => setShowSettings((s) => !s)}>
          {showSettings ? '收起设置' : '设置'}
        </button>
      </div>

      {showSettings && cfg && (
        <div className="agent-settings">
          <div className="agent-row">
            <label>provider</label>
            <select value={cfg.provider || 'deepseek'} onChange={(e) => setCfg({ ...cfg, provider: e.target.value })}>
              <option value="deepseek">deepseek</option>
              <option value="claude">claude</option>
              <option value="gemini">gemini</option>
            </select>
          </div>
          <div className="agent-row">
            <label>Base URL（选填）</label>
            <input value={cfg.baseUrl} onChange={(e) => setCfg({ ...cfg, baseUrl: e.target.value })} />
          </div>
          <div className="agent-row">
            <label>模型（留空=默认）</label>
            <input value={cfg.model} onChange={(e) => setCfg({ ...cfg, model: e.target.value })} />
          </div>
          <div className="agent-row">
            <label>最大步数</label>
            <input type="number" value={cfg.maxSteps} onChange={(e) => setCfg({ ...cfg, maxSteps: Number(e.target.value) })} />
          </div>
          <label>系统提示词（默认注入身份，占位符 {'{name}/{persona}/{mood}/{factions}'}）</label>
          <textarea rows={9} value={cfg.systemPrompt} onChange={(e) => setCfg({ ...cfg, systemPrompt: e.target.value })} />
          <div className="agent-note">key 不在这设——仍从 data/llm-config.json 读（那文件现在只用来存 key）。</div>
          <button onClick={onSave}>{saved ? '已保存 ✓' : '保存设置'}</button>

          <PersonaEditor npcs={npcs} />
        </div>
      )}

      <div className="agent-run">
        <select value={target ?? ''} onChange={(e) => setPickId(Number(e.target.value))} disabled={agentRunning}>
          {npcs.map((n) => (
            <option key={n.profile.userId} value={n.profile.userId}>
              {n.displayName}（{n.profile.drivingMode}）
            </option>
          ))}
        </select>
        <button
          className="primary"
          disabled={agentRunning || target == null || !status?.configured}
          onClick={() => target != null && runAgent(target)}
        >
          {agentRunning ? '运行中…' : '让它以 agent 行动'}
        </button>
      </div>

      {agentError && <div className="agent-error">✕ {agentError}</div>}

      <div className="agent-steps">
        {agentSteps.length === 0 && !agentRunning && (
          <div className="empty">触发某 NPC，或核心号自动行动时，它的每一步工具调用会显示在这里</div>
        )}
        {agentRunning && agentNpcId != null && <div className="empty">agent 跑动中（在 node 端调 LLM）…</div>}
        {agentSteps.length > 0 && agentNpcId != null && (
          <div className="agent-steps-head">
            最近回合：{npcs.find((n) => n.profile.userId === agentNpcId)?.displayName ?? `#${agentNpcId}`}
          </div>
        )}
        {agentSteps.map((s, i) => (
          <AgentStepView step={s} key={i} />
        ))}
      </div>
    </div>
  );
}
