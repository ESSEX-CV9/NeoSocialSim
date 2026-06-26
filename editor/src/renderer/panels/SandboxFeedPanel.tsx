import { useState } from 'react';
import type { IDockviewPanelProps } from 'dockview';
import type { SandboxPostDto } from '@socialsim/shared';
import { useSandbox, sandbox, activeWorldId, setSelectedNpc } from '../state/sandbox-bus.js';

/**
 * 沙盒信息流面板：在编辑器里跑一段世界、看 NPC 活起来——帖子流 + 播放/暂停/调速/单步/注入/重置。
 * 内存内干跑，可弃、不写真实社交站。点作者名在右侧检视器看其内态。
 * LLM 开关控制三路（half_llm 现场生成 / pure_llm agent / 盲补水）启用与否；关时全 degrade 到确定性兜底。
 */

const INTENT_ZH: Record<string, string> = { attack: '挑衅', mock: '阴阳', support: '夸夸', earnest: '正常' };
const SPEEDS = [1, 4, 10, 30];

function fmtCount(n: number): string {
  if (n >= 10000) return `${(n / 10000).toFixed(1)}w`;
  if (n >= 1000) return `${(n / 1000).toFixed(1)}k`;
  return String(Math.round(n));
}

export function SandboxFeedPanel(_props: IDockviewPanelProps) {
  const { snap, error } = useSandbox();
  const [confirmReset, setConfirmReset] = useState(false);
  const [busy, setBusy] = useState(false);

  const btn = 'px-2 py-1 text-xs rounded-lg bg-(--chip) border border-(--border) text-(--text) hover:bg-[#2a2e33] cursor-pointer disabled:opacity-50';
  const btnActive = 'px-2 py-1 text-xs rounded-lg bg-(--blue) border border-(--blue) text-white cursor-pointer';

  async function withBusy(fn: () => Promise<void>): Promise<void> {
    setBusy(true);
    try { await fn(); } finally { setBusy(false); }
  }

  async function onLoad(): Promise<void> {
    const id = await activeWorldId();
    if (!id) return;
    await withBusy(() => sandbox.loadWorld(id, 'fresh'));
  }

  const loaded = snap?.loaded ?? false;
  const running = snap?.running ?? false;
  const hours = snap ? Math.round(snap.simTime / 3_600_000) : 0;
  const tops = (snap?.posts ?? []).filter((p) => p.shape === 'standalone');
  const replies = (snap?.posts ?? []).filter((p) => p.shape === 'reply');

  return (
    <div className="flex flex-col h-full text-(--text)">
      {/* 传输控件 */}
      <div className="flex flex-wrap items-center gap-2 p-2.5 border-b border-(--border)">
        {!loaded ? (
          <button className={btn} disabled={busy} onClick={() => void onLoad()}>
            <i className="ri-play-circle-line" /> 加载当前世界
          </button>
        ) : (
          <>
            <button className={running ? btnActive : btn} disabled={busy} onClick={() => void withBusy(running ? sandbox.pause : sandbox.run)}>
              <i className={running ? 'ri-pause-line' : 'ri-play-line'} /> {running ? '暂停' : '播放'}
            </button>
            <button className={btn} disabled={busy} onClick={() => void withBusy(() => sandbox.step(1))}><i className="ri-skip-forward-line" /> 单步</button>
            <button className={btn} disabled={busy} onClick={() => void withBusy(() => sandbox.step(50))}>+50</button>
            <span className="text-(--dim) text-xs ml-1">速度</span>
            {SPEEDS.map((s) => (
              <button key={s} className={snap?.speed === s ? btnActive : btn} disabled={busy} onClick={() => void withBusy(() => sandbox.setSpeed(s))}>×{s}</button>
            ))}
            <button className={btn} disabled={busy} onClick={() => void withBusy(sandbox.inject)} title="让最好战的在线号发一条挑衅帖搅动撕逼">
              <i className="ri-fire-line" /> 注入
            </button>
            {confirmReset ? (
              <span className="flex items-center gap-1">
                <span className="text-(--dim) text-xs">清空世界重跑？</span>
                <button className="px-2 py-1 text-xs rounded-lg bg-(--pink) border border-(--pink) text-white cursor-pointer"
                  onClick={() => { setConfirmReset(false); void withBusy(sandbox.reset); }}>确认</button>
                <button className={btn} onClick={() => setConfirmReset(false)}>取消</button>
              </span>
            ) : (
              <button className={btn} disabled={busy} onClick={() => setConfirmReset(true)}><i className="ri-restart-line" /> 重置</button>
            )}
          </>
        )}
      </div>

      {/* 状态条 */}
      {loaded && snap && (
        <div className="flex flex-wrap items-center gap-3 px-3 py-1.5 text-[11px] text-(--dim) border-b border-[#15171b]">
          <span>世界 <span className="text-(--text)">{snap.worldId}</span></span>
          <span>第 {hours} 模拟时</span>
          <span>tick {snap.tick}</span>
          <span>{snap.npcs.length} 人</span>
          <span>{tops.length} 帖 / {replies.length} 回复</span>
          <span style={{ color: running ? 'var(--green)' : 'var(--amber)' }}>{running ? `播放中 ×${snap.speed}` : '已暂停'}</span>
          <LlmControls
            configured={snap.llmConfigured}
            enabled={snap.llmEnabled}
            bufferTotal={Object.values(snap.bufferLevels).reduce((a, b) => a + b, 0)}
            busy={busy}
            onToggle={(on) => void withBusy(() => sandbox.setLlm(on))}
          />
        </div>
      )}

      {/* 帖子流 */}
      <div className="flex-1 overflow-y-auto p-2.5">
        {error && <p className="text-(--pink) text-sm">{error}</p>}
        {!error && !loaded && <p className="text-(--dim) text-sm">点「加载当前世界」把作者正在建的世界装进沙盒，再播放看 NPC 活起来。</p>}
        {loaded && !tops.length && <p className="text-(--dim) text-sm">还没有帖子。点「播放」或「单步」让世界跑起来。</p>}
        {loaded && <Feed posts={snap!.posts} />}
      </div>
    </div>
  );
}

/** 顶层帖 + 其下回复（按时间），新帖在上。 */
function Feed({ posts }: { posts: SandboxPostDto[] }) {
  const tops = posts.filter((p) => p.shape === 'standalone').slice().reverse();
  const byRoot = new Map<string, SandboxPostDto[]>();
  for (const p of posts) {
    if (p.shape !== 'reply') continue;
    const arr = byRoot.get(p.rootId);
    if (arr) arr.push(p);
    else byRoot.set(p.rootId, [p]);
  }
  return (
    <div className="space-y-2.5">
      {tops.map((top) => (
        <div key={top.id}>
          <PostView post={top} />
          {(byRoot.get(top.id) ?? [])
            .slice()
            .sort((a, b) => a.createdAt - b.createdAt)
            .map((r) => <PostView key={r.id} post={r} reply />)}
        </div>
      ))}
    </div>
  );
}

function PostView({ post, reply }: { post: SandboxPostDto; reply?: boolean }) {
  const intent = post.trace?.intent;
  const c = post.counts;
  return (
    <div
      className={`rounded-lg border border-(--border) bg-(--panel) px-3 py-2 ${reply ? 'ml-5 border-l-2 border-l-[#2a2e33]' : ''}`}
    >
      <div className="flex items-center gap-2 text-xs mb-1">
        <button className="font-semibold text-(--text) hover:text-(--blue) cursor-pointer" onClick={() => setSelectedNpc(post.authorId)}>
          {post.authorName}
        </button>
        {reply && <span className="text-(--dim)">回复</span>}
      </div>
      <div className="text-sm whitespace-pre-wrap">{post.text}</div>
      <div className="flex flex-wrap items-center gap-2 mt-1.5 text-[11px] text-(--dim)">
        {intent && <Tag>{INTENT_ZH[intent] ?? intent}</Tag>}
        {post.scene && <Tag>{post.scene}</Tag>}
        {post.mode && !intent && <Tag>{post.mode}</Tag>}
        {post.trace?.source === 'llm' && <Tag>LLM</Tag>}
        {c.views > 0 && <span>👁 {fmtCount(c.views)}</span>}
        {c.likes > 0 && <span>👍 {fmtCount(c.likes)}</span>}
        {c.reposts > 0 && <span>🔁 {fmtCount(c.reposts)}</span>}
        {post.replyCount > 0 && <span>💬 {post.replyCount}</span>}
        {post.trace && <span className="text-[10px] opacity-70" title="池 · 语法">{post.trace.poolId} · {post.trace.grammar}</span>}
      </div>
    </div>
  );
}

function Tag({ children }: { children: React.ReactNode }) {
  return <span className="px-1.5 py-0.5 rounded bg-(--chip) border border-(--border) text-(--dim)">{children}</span>;
}

/** LLM master 开关 + 状态：未配置时禁用并提示；启用后显示补水缓冲余量。 */
function LlmControls({
  configured,
  enabled,
  bufferTotal,
  busy,
  onToggle,
}: {
  configured: boolean;
  enabled: boolean;
  bufferTotal: number;
  busy: boolean;
  onToggle: (on: boolean) => void;
}) {
  if (!configured) {
    return <span className="text-(--amber)" title="缺 data/llm-config.json 的 key">LLM 未配置</span>;
  }
  return (
    <span className="flex items-center gap-2 ml-auto">
      <button
        className={`px-2 py-0.5 rounded-lg text-[11px] border cursor-pointer disabled:opacity-50 ${
          enabled ? 'bg-(--blue) border-(--blue) text-white' : 'bg-(--chip) border-(--border) text-(--text)'
        }`}
        disabled={busy}
        onClick={() => onToggle(!enabled)}
        title="开关 LLM 三路（half_llm 现场生成 / pure_llm agent / 盲补水）；关时全走确定性兜底"
      >
        <i className="ri-sparkling-2-line" /> LLM {enabled ? '开' : '关'}
      </button>
      {enabled && bufferTotal > 0 && <span title="盲补水成品帖缓冲余量">缓冲 {bufferTotal}</span>}
    </span>
  );
}
