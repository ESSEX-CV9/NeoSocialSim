import { useState } from 'react';
import type { IDockviewPanelProps } from 'dockview';
import type { SandboxAgentRunDto, SandboxAgentStepDto } from '@socialsim/shared';
import { useSandbox } from '../state/sandbox-bus.js';

/**
 * 沙盒 Agent 面板（Cursor 式）：展示 pure_llm 核心号最近若干次 agentic 回合——
 * 每一步的思考（assistant 文本）与工具调用按类型可视化（不贴裸 JSON）。
 * 数据来自沙盒快照的 agentRuns（模拟器跑 agent 时记录）；只读观测，不在此触发。
 */
export function SandboxAgentPanel(_props: IDockviewPanelProps) {
  const { snap, error } = useSandbox();
  const runs = snap?.agentRuns ?? [];

  return (
    <div className="flex flex-col h-full text-(--text)">
      <div className="flex items-center gap-2 px-3 py-2 border-b border-(--border) text-xs text-(--dim)">
        <i className="ri-robot-2-line" />
        <span className="text-(--text)">Agent 回合</span>
        {snap?.loaded && (
          <span className="ml-auto">
            {snap.llmConfigured ? (snap.llmEnabled ? `LLM 开 · ${runs.length} 回合` : 'LLM 关') : 'LLM 未配置'}
          </span>
        )}
      </div>
      <div className="flex-1 overflow-y-auto p-2.5 space-y-2.5">
        {error && <p className="text-(--pink) text-sm">{error}</p>}
        {!error && !runs.length && (
          <p className="text-(--dim) text-sm">
            还没有 agent 回合。给世界配 pure_llm 核心号、在信息流面板开 LLM 并播放，核心号自主行动的每一步会显示在这里。
          </p>
        )}
        {runs.map((run, i) => (
          <RunCard key={`${run.handle}-${run.at}-${i}`} run={run} defaultOpen={i === 0} />
        ))}
      </div>
    </div>
  );
}

function RunCard({ run, defaultOpen }: { run: SandboxAgentRunDto; defaultOpen: boolean }) {
  const [open, setOpen] = useState(defaultOpen);
  const tools = run.steps.filter((s) => s.role === 'tool').length;
  return (
    <div className="rounded-lg border border-(--border) bg-(--panel)">
      <button
        className="w-full flex items-center gap-2 px-3 py-2 text-xs cursor-pointer hover:bg-[#2a2e33]"
        onClick={() => setOpen((o) => !o)}
      >
        <i className={open ? 'ri-arrow-down-s-line' : 'ri-arrow-right-s-line'} />
        <span className="font-semibold text-(--text)">{run.displayName}</span>
        <span className="px-1 py-0.5 rounded bg-(--chip) border border-(--border) text-[10px] text-(--dim)">
          {run.source === 'live' ? '实时' : '沙盒'}
        </span>
        <span style={{ color: run.ok ? 'var(--green)' : 'var(--pink)' }}>{run.ok ? '成功' : '失败'}</span>
        <span className="text-(--dim)">{run.steps.length} 步 · 写 {run.actionsApplied} · {tools} 工具</span>
        {run.tokens && <span className="text-(--dim) ml-auto">{run.tokens.input}+{run.tokens.output} tok</span>}
      </button>
      {open && (
        <div className="px-3 pb-2.5 space-y-1.5">
          {run.error && <div className="text-(--pink) text-xs">✕ {run.error}</div>}
          {run.steps.map((s, i) => (
            <AgentStepView key={i} step={s} />
          ))}
        </div>
      )}
    </div>
  );
}

/** 把一步 agent 动作渲染成 GUI（按工具类型分流），而不是贴裸 JSON。移植自 sim-lab AgentStep，改用编辑器 token。 */
function AgentStepView({ step }: { step: SandboxAgentStepDto }) {
  if (step.role === 'assistant') {
    return <div className="text-sm text-(--text) whitespace-pre-wrap">💭 {step.content}</div>;
  }
  const data = safeJson(step.content);
  const input = step.toolInput ?? {};

  switch (step.toolName) {
    case 'read_self':
    case 'read_npc_profile':
      return <ProfileCard label={step.toolName === 'read_self' ? '看了看自己' : '看了看某人'} data={data} />;
    case 'browse_timeline':
    case 'get_thread':
      return (
        <Card head={`🔧 ${step.toolName === 'browse_timeline' ? '浏览时间线' : '看讨论串'}`}>
          <PostList data={data} />
        </Card>
      );
    case 'create_post':
      return (
        <Act>
          ✏️ 发帖{input.scene ? `（${String(input.scene)}）` : ''}：<Quote>{String(input.content ?? '')}</Quote>
        </Act>
      );
    case 'reply_to_post':
      return (
        <Act>
          ↩️ 回复 {String(input.postId ?? '')}：<Quote>{String(input.content ?? '')}</Quote>
        </Act>
      );
    case 'like_post':
      return <Act>👍 赞了 {String(input.postId ?? '')}</Act>;
    case 'search_media':
      return <Act>🔍 搜图：{String(input.query ?? '')}（沙盒未接入）</Act>;
    default:
      return (
        <Card head={`🔧 ${step.toolName}`}>
          <div className="text-[11px] text-(--dim) break-all">{step.content}</div>
        </Card>
      );
  }
}

function Card({ head, children }: { head: string; children: React.ReactNode }) {
  return (
    <div className="rounded border border-(--border) bg-(--chip)/40 px-2 py-1.5">
      <div className="text-[11px] text-(--dim) mb-1">{head}</div>
      {children}
    </div>
  );
}
function Act({ children }: { children: React.ReactNode }) {
  return <div className="text-sm text-(--text) pl-1 border-l-2 border-l-(--blue)">{children}</div>;
}
function Quote({ children }: { children: React.ReactNode }) {
  return <span className="text-(--text)">「{children}」</span>;
}

function ProfileCard({ label, data }: { label: string; data: unknown }) {
  const d = (data ?? {}) as Record<string, unknown>;
  if (d.error) return <Act>🔧 {label}：{String(d.error)}</Act>;
  const factions = Array.isArray(d.factions) ? (d.factions as string[]) : [];
  return (
    <Card head={`🔧 ${label}`}>
      <div className="text-sm font-semibold text-(--text)">{String(d.name ?? '?')}</div>
      <div className="flex flex-wrap gap-1 my-1">
        {factions.map((f) => (
          <span key={f} className="px-1.5 py-0.5 rounded bg-(--chip) border border-(--border) text-[10px] text-(--dim)">{f}</span>
        ))}
      </div>
      {d.persona ? <div className="text-xs text-(--dim)"><b className="text-(--text)">性格：</b>{String(d.persona)}</div> : null}
      {d.mood ? <div className="text-xs text-(--dim)"><b className="text-(--text)">状态：</b>{String(d.mood)}</div> : null}
    </Card>
  );
}

function PostList({ data }: { data: unknown }) {
  const list = Array.isArray(data) ? (data as Array<Record<string, unknown>>) : [];
  if (!list.length) return <div className="text-[11px] text-(--dim)">（没有内容）</div>;
  return (
    <div className="space-y-1">
      {list.slice(0, 8).map((p, i) => (
        <div key={i} className="text-xs">
          <span className="font-medium text-(--text)">{String(p.author ?? p.authorId ?? '?')}</span>
          <span className="text-(--dim) ml-1">{String(p.id ?? '')}</span>
          {p.scene ? <span className="ml-1 px-1 rounded bg-(--chip) text-[10px] text-(--dim)">{String(p.scene)}</span> : null}
          <div className="text-(--text) opacity-90">{String(p.text ?? '')}</div>
        </div>
      ))}
      {list.length > 8 && <div className="text-[10px] text-(--dim)">…共 {list.length} 条</div>}
    </div>
  );
}

function safeJson(s: string): unknown {
  try {
    return JSON.parse(s);
  } catch {
    return null;
  }
}
