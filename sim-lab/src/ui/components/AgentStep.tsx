import type { AgentStep } from '../../agent-protocol';

/** 把一步 agent 动作渲染成 GUI（按工具类型分流），而不是贴裸 JSON。 */
export function AgentStepView({ step }: { step: AgentStep }) {
  if (step.role === 'assistant') {
    return <div className="astep-think">💭 {step.content}</div>;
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
        <div className="astep-card">
          <div className="astep-head">🔧 {step.toolName === 'browse_timeline' ? '浏览时间线' : '看讨论串'}</div>
          <PostList data={data} />
        </div>
      );

    case 'create_post':
      return (
        <div className="astep-act">
          ✏️ 发帖{input.scene ? `（${String(input.scene)}）` : ''}：<span className="astep-quote">「{String(input.content ?? '')}」</span>
        </div>
      );

    case 'reply_to_post':
      return (
        <div className="astep-act">
          ↩️ 回复 {String(input.postId ?? '')}：<span className="astep-quote">「{String(input.content ?? '')}」</span>
        </div>
      );

    case 'like_post':
      return <div className="astep-act">👍 赞了 {String(input.postId ?? '')}</div>;

    case 'search_media':
      return <div className="astep-act">🔍 搜图：{String(input.query ?? '')}（沙盒未接入）</div>;

    default:
      return (
        <div className="astep-card">
          <div className="astep-head">🔧 {step.toolName}</div>
          <div className="astep-raw">{step.content}</div>
        </div>
      );
  }
}

function ProfileCard({ label, data }: { label: string; data: unknown }) {
  const d = (data ?? {}) as Record<string, unknown>;
  if (d.error) return <div className="astep-act">🔧 {label}：{String(d.error)}</div>;
  const factions = Array.isArray(d.factions) ? (d.factions as string[]) : [];
  return (
    <div className="astep-card">
      <div className="astep-head">🔧 {label}</div>
      <div className="astep-profile">
        <div className="astep-name">{String(d.name ?? '?')}</div>
        <div className="astep-chips">
          {factions.map((f) => (
            <span className="astep-chip" key={f}>{f}</span>
          ))}
        </div>
        {d.persona ? <div className="astep-line"><b>性格：</b>{String(d.persona)}</div> : null}
        {d.mood ? <div className="astep-line"><b>状态：</b>{String(d.mood)}</div> : null}
      </div>
    </div>
  );
}

function PostList({ data }: { data: unknown }) {
  const list = Array.isArray(data) ? (data as Array<Record<string, unknown>>) : [];
  if (!list.length) return <div className="astep-empty">（没有内容）</div>;
  return (
    <div className="astep-posts">
      {list.map((p, i) => (
        <div className="astep-post" key={i}>
          <span className="astep-post-author">{String(p.author ?? p.authorId ?? '?')}</span>
          <span className="astep-post-id">{String(p.id ?? '')}</span>
          {p.scene ? <span className="astep-chip sm">{String(p.scene)}</span> : null}
          <div className="astep-post-text">{String(p.text ?? '')}</div>
          <div className="astep-post-meta">👍{Number(p.likes ?? 0)} 💬{Number(p.replies ?? 0)}</div>
        </div>
      ))}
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
