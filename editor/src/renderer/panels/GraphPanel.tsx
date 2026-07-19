import { useCallback, useEffect, useRef, useState } from 'react';
import { Button, Checkbox, useI18n } from '@socialsim/ui';
import type { PanelProps } from './types.js';
import { infoOn } from '../state/info-store.js';
import { setFocusNpc } from '../state/focus-store.js';
import { useActiveWorld } from '../hooks/useActiveWorld.js';

/**
 * 社交图谱面板（docs/editor-current-state.md 缺口清单，动线②建角色）：账号为节点、关注关系为边的
 * 力导向图——一眼看清谁围着谁转、哪些号是孤岛。节点大小随粉丝数；点节点设跨面板焦点
 * （切到「建角色」即编辑该角色）；拖节点摆位、拖空白平移、滚轮缩放。布局为手写力模拟（无依赖，
 * 世界人口量级为几十到几百节点，O(n²) 完全够用）。
 * 已按重构重建表现层：设计系统组件（Button/Checkbox）+ 令牌 + 全 i18n；力布局与画布逻辑复用。
 */

interface GNode {
  id: number; handle: string; displayName: string; isBot: boolean;
  followers: number; following: number; posts: number;
  x: number; y: number; vx: number; vy: number; fixed: boolean;
}
interface GEdge { from: number; to: number }
interface GInteraction { a: number; b: number; w: number }

const SIM_TICKS = 300; // 加载后跑的布局迭代数（之后静止，拖动时局部再热）

/** 无向对键：两个账号 id 排序后拼接，A↔B 与 B↔A 同键。 */
const pairKey = (a: number, b: number): string => (a < b ? `${a}-${b}` : `${b}-${a}`);

export function GraphPanel(_props: PanelProps) {
  const { t } = useI18n();
  const backend = window.editor.backendUrl;
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const wrapRef = useRef<HTMLDivElement>(null);
  const nodesRef = useRef<GNode[]>([]);
  const edgesRef = useRef<GEdge[]>([]);
  const byIdRef = useRef<Map<number, GNode>>(new Map());
  const pairWRef = useRef<Map<string, number>>(new Map()); // 对键 → 互动权重
  const followPairsRef = useRef<Set<string>>(new Set()); // 有任一向关注的对键
  const interactionsRef = useRef<GInteraction[]>([]);
  const maxWRef = useRef(1); // 权重归一分母
  const viewRef = useRef({ x: 0, y: 0, k: 1 }); // 平移 + 缩放
  const hotRef = useRef(0); // 剩余模拟迭代数
  const hoverRef = useRef<GNode | null>(null);
  const dragRef = useRef<{ node: GNode | null; panning: boolean; sx: number; sy: number } | null>(null);
  const [count, setCount] = useState<{ nodes: number; edges: number } | null>(null);
  const [showLongTailIsolates, setShowLongTailIsolates] = useState(false);
  const [showInteractionEdges, setShowInteractionEdges] = useState(true); // 默认显示纯互动边（#5）
  const [err, setErr] = useState<string | null>(null);
  const [, bump] = useState(0);

  const reload = useCallback(async () => {
    try {
      const r = await fetch(`${backend}/api/graph`);
      if (!r.ok) throw new Error(`backend ${r.status}`);
      const d = (await r.json()) as { nodes: Array<Omit<GNode, 'x' | 'y' | 'vx' | 'vy' | 'fixed'>>; edges: GEdge[]; interactions?: GInteraction[] };
      // 初始化：按圆周撒点（稳定起始，力模拟很快收敛）。
      const n = d.nodes.length || 1;
      const R = 60 + n * 6;
      nodesRef.current = d.nodes.map((raw, i) => ({
        ...raw,
        x: R * Math.cos((2 * Math.PI * i) / n),
        y: R * Math.sin((2 * Math.PI * i) / n),
        vx: 0, vy: 0, fixed: false,
      }));
      edgesRef.current = d.edges;
      byIdRef.current = new Map(nodesRef.current.map((x) => [x.id, x]));
      // 互动密度：建对键→权重映射、有向关注对键集合、归一分母。
      const inter = d.interactions ?? [];
      interactionsRef.current = inter;
      const pairW = new Map<string, number>();
      let maxW = 1;
      for (const it of inter) { pairW.set(pairKey(it.a, it.b), it.w); if (it.w > maxW) maxW = it.w; }
      pairWRef.current = pairW;
      maxWRef.current = maxW;
      followPairsRef.current = new Set(d.edges.map((e) => pairKey(e.from, e.to)));
      hotRef.current = SIM_TICKS;
      setCount({ nodes: d.nodes.length, edges: d.edges.length });
      setErr(null);
      // 初始视图：居中。
      const el = wrapRef.current;
      if (el) viewRef.current = { x: el.clientWidth / 2, y: el.clientHeight / 2, k: 1 };
    } catch (e) {
      setErr(String(e instanceof Error ? e.message : e));
    }
  }, [backend]);

  // 跟随活动世界：切到新/导入世界（外壳未必重挂本面板）时重拉，否则一直画上个世界的节点。
  const worldId = useActiveWorld().id;
  useEffect(() => { void reload(); }, [reload, worldId]);

  /** 一步力模拟：全对斥力 + 边弹簧 + 向心。 */
  const simStep = useCallback((): void => {
    const nodes = nodesRef.current;
    const byId = byIdRef.current;
    const REPULSE = 2600;
    const SPRING = 0.02;
    const SPRING_LEN = 110;
    const CENTER = 0.012;
    const DAMP = 0.85;
    for (let i = 0; i < nodes.length; i++) {
      const a = nodes[i]!;
      for (let j = i + 1; j < nodes.length; j++) {
        const b = nodes[j]!;
        let dx = a.x - b.x, dy = a.y - b.y;
        let d2 = dx * dx + dy * dy;
        if (d2 < 1) { dx = Math.random() - 0.5; dy = Math.random() - 0.5; d2 = 1; }
        const f = REPULSE / d2;
        const d = Math.sqrt(d2);
        const fx = (dx / d) * f, fy = (dy / d) * f;
        a.vx += fx; a.vy += fy; b.vx -= fx; b.vy -= fy;
      }
    }
    for (const e of edgesRef.current) {
      const a = byId.get(e.from), b = byId.get(e.to);
      if (!a || !b) continue;
      const dx = b.x - a.x, dy = b.y - a.y;
      const d = Math.max(1, Math.sqrt(dx * dx + dy * dy));
      const f = SPRING * (d - SPRING_LEN);
      const fx = (dx / d) * f, fy = (dy / d) * f;
      a.vx += fx; a.vy += fy; b.vx -= fx; b.vy -= fy;
    }
    for (const p of nodes) {
      if (p.fixed) { p.vx = 0; p.vy = 0; continue; }
      p.vx = (p.vx - p.x * CENTER) * DAMP;
      p.vy = (p.vy - p.y * CENTER) * DAMP;
      p.x += p.vx; p.y += p.vy;
    }
  }, []);

  const radius = (n: GNode): number => 6 + Math.min(14, Math.sqrt(n.followers) * 1.4);

  /** 对键互动权重 → 线宽（图坐标，未除缩放）：零互动保持最细基线，越常来往越粗（sqrt 压缩）。 */
  const edgeWidth = (a: number, b: number): number => {
    const w = pairWRef.current.get(pairKey(a, b)) ?? 0;
    return 0.8 + 3.6 * Math.sqrt(w / maxWRef.current);
  };

  /** 长尾孤岛过滤（可选）：无任何边且零帖的节点默认隐藏，防几十个路人皮把图挤成星云。 */
  const visibleNodes = useCallback((): GNode[] => {
    if (showLongTailIsolates) return nodesRef.current;
    const linked = new Set<number>();
    for (const e of edgesRef.current) { linked.add(e.from); linked.add(e.to); }
    return nodesRef.current.filter((n) => linked.has(n.id) || n.posts > 0);
  }, [showLongTailIsolates]);

  // 渲染循环：模拟还热就步进；每帧重画 canvas。
  useEffect(() => {
    let alive = true;
    const draw = (): void => {
      if (!alive) return;
      const canvas = canvasRef.current;
      const wrap = wrapRef.current;
      if (canvas && wrap) {
        const dpr = window.devicePixelRatio || 1;
        const w = wrap.clientWidth, h = wrap.clientHeight;
        if (canvas.width !== w * dpr || canvas.height !== h * dpr) {
          canvas.width = w * dpr; canvas.height = h * dpr;
          canvas.style.width = `${w}px`; canvas.style.height = `${h}px`;
        }
        if (hotRef.current > 0) { simStep(); hotRef.current--; }
        const ctx = canvas.getContext('2d')!;
        // 节点填色读设计令牌（与图例保持一致，换主题即联动）；缺省回落到早前的固定色。
        const cs = getComputedStyle(canvas);
        const colBot = cs.getPropertyValue('--accent').trim() || '#2f6db8';
        const colHuman = cs.getPropertyValue('--good').trim() || '#3ba36f';
        const colHover = cs.getPropertyValue('--warn').trim() || '#e0a53a'; // 悬停节点换暖色，区别于冷色的号/人（#5）
        const { x: ox, y: oy, k } = viewRef.current;
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        ctx.clearRect(0, 0, w, h);
        ctx.save();
        ctx.translate(ox, oy);
        ctx.scale(k, k);

        const vis = visibleNodes();
        const visSet = new Set(vis.map((n) => n.id));
        const byId = byIdRef.current;

        // 纯互动边（有互动但双向都没关注）：淡虚线打底，开关控制、默认关。
        if (showInteractionEdges) {
          ctx.setLineDash([4 / k, 4 / k]);
          for (const it of interactionsRef.current) {
            if (followPairsRef.current.has(pairKey(it.a, it.b))) continue; // 有关注边的对交给下方实线
            if (!visSet.has(it.a) || !visSet.has(it.b)) continue;
            const a = byId.get(it.a)!, b = byId.get(it.b)!;
            const hovered = hoverRef.current && (hoverRef.current.id === it.a || hoverRef.current.id === it.b);
            ctx.lineWidth = edgeWidth(it.a, it.b) / k;
            ctx.strokeStyle = hovered ? 'rgba(200,150,90,0.8)' : 'rgba(190,150,110,0.32)';
            ctx.beginPath();
            ctx.moveTo(a.x, a.y);
            ctx.lineTo(b.x, b.y);
            ctx.stroke();
          }
          ctx.setLineDash([]);
        }

        // 关注边（实线，粗细＝该对账号互动密度；指向箭头短线段在靠近被关注者一端）。
        for (const e of edgesRef.current) {
          if (!visSet.has(e.from) || !visSet.has(e.to)) continue;
          const a = byId.get(e.from)!, b = byId.get(e.to)!;
          const hovered = hoverRef.current && (hoverRef.current.id === e.from || hoverRef.current.id === e.to);
          ctx.lineWidth = edgeWidth(e.from, e.to) / k;
          ctx.strokeStyle = hovered ? 'rgba(90,160,255,0.85)' : 'rgba(120,130,145,0.28)';
          ctx.beginPath();
          ctx.moveTo(a.x, a.y);
          ctx.lineTo(b.x, b.y);
          ctx.stroke();
          // 箭头：边上 75% 处一枚小三角指向 b（被关注者）。
          const tt = 0.72;
          const mx = a.x + (b.x - a.x) * tt, my = a.y + (b.y - a.y) * tt;
          const ang = Math.atan2(b.y - a.y, b.x - a.x);
          const s = 4.5 / k;
          ctx.fillStyle = hovered ? 'rgba(90,160,255,0.9)' : 'rgba(120,130,145,0.4)';
          ctx.beginPath();
          ctx.moveTo(mx + Math.cos(ang) * s, my + Math.sin(ang) * s);
          ctx.lineTo(mx + Math.cos(ang + 2.5) * s, my + Math.sin(ang + 2.5) * s);
          ctx.lineTo(mx + Math.cos(ang - 2.5) * s, my + Math.sin(ang - 2.5) * s);
          ctx.fill();
        }

        // 节点 + 标签。
        for (const p of vis) {
          const isHover = hoverRef.current?.id === p.id;
          const r = radius(p) * (isHover ? 1.35 : 1); // 悬停放大一点更显眼（#5）
          ctx.beginPath();
          ctx.arc(p.x, p.y, r, 0, Math.PI * 2);
          ctx.fillStyle = isHover ? colHover : p.isBot ? colBot : colHuman; // 悬停换暖色，不只描边
          ctx.fill();
          if (isHover) { ctx.lineWidth = 2 / k; ctx.strokeStyle = '#fff'; ctx.stroke(); }
          if (k > 0.45 || isHover) {
            ctx.fillStyle = isHover ? '#fff' : 'rgba(200,208,216,0.85)';
            ctx.font = `${11 / k}px sans-serif`;
            ctx.textAlign = 'center';
            ctx.fillText(p.displayName, p.x, p.y + r + 12 / k);
          }
        }
        ctx.restore();
      }
      requestAnimationFrame(draw);
    };
    const raf = requestAnimationFrame(draw);
    return () => { alive = false; cancelAnimationFrame(raf); };
  }, [simStep, visibleNodes, showInteractionEdges]);

  /** 屏幕坐标 → 图坐标。 */
  const toGraph = (cx: number, cy: number): { x: number; y: number } => {
    const rect = wrapRef.current!.getBoundingClientRect();
    const { x: ox, y: oy, k } = viewRef.current;
    return { x: (cx - rect.left - ox) / k, y: (cy - rect.top - oy) / k };
  };
  const nodeAt = (gx: number, gy: number): GNode | null => {
    for (const p of visibleNodes()) {
      const r = radius(p) + 3;
      if ((p.x - gx) ** 2 + (p.y - gy) ** 2 <= r * r) return p;
    }
    return null;
  };

  const onMouseDown = (e: React.MouseEvent): void => {
    const g = toGraph(e.clientX, e.clientY);
    const hit = nodeAt(g.x, g.y);
    dragRef.current = { node: hit, panning: !hit, sx: e.clientX, sy: e.clientY };
    if (hit) hit.fixed = true;
  };
  const onMouseMove = (e: React.MouseEvent): void => {
    const d = dragRef.current;
    if (d?.node) {
      const g = toGraph(e.clientX, e.clientY);
      d.node.x = g.x; d.node.y = g.y;
      hotRef.current = Math.max(hotRef.current, 30); // 拖动时局部再热
      return;
    }
    if (d?.panning) {
      viewRef.current.x += e.clientX - d.sx;
      viewRef.current.y += e.clientY - d.sy;
      d.sx = e.clientX; d.sy = e.clientY;
      return;
    }
    const g = toGraph(e.clientX, e.clientY);
    const hit = nodeAt(g.x, g.y);
    if (hit !== hoverRef.current) { hoverRef.current = hit; bump((x) => x + 1); }
  };
  const onMouseUp = (e: React.MouseEvent): void => {
    const d = dragRef.current;
    dragRef.current = null;
    if (d?.node) {
      d.node.fixed = false;
      // 几乎没动 = 点击：设跨面板焦点（建角色工作区即编辑该角色）。
      if (Math.abs(e.clientX - d.sx) < 4 && Math.abs(e.clientY - d.sy) < 4) setFocusNpc(d.node.handle);
    }
  };
  // 滚轮缩放：非 passive 原生监听才能 preventDefault（React onWheel 拦不住外层滚动，同 TimelinePanel 范式）。
  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent): void => {
      e.preventDefault();
      const rect = el.getBoundingClientRect();
      const px = e.clientX - rect.left, py = e.clientY - rect.top;
      const v = viewRef.current;
      const k2 = Math.min(4, Math.max(0.15, v.k * (e.deltaY < 0 ? 1.12 : 1 / 1.12)));
      // 缩放锚定光标：光标处图坐标缩放前后不动。
      v.x = px - ((px - v.x) / v.k) * k2;
      v.y = py - ((py - v.y) / v.k) * k2;
      v.k = k2;
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, []);

  const hover = hoverRef.current;
  // 悬停节点的互动总量（该账号参与的所有对权重之和），给 tooltip 用。
  const hoverInteraction = hover
    ? interactionsRef.current.reduce((s, it) => (it.a === hover.id || it.b === hover.id ? s + it.w : s), 0)
    : 0;

  return (
    <div className="flex flex-col h-full text-(--text)">
      <div className="flex flex-wrap items-center gap-2 px-3 py-2 border-b border-(--border) text-xs">
        <i className="ri-share-line text-(--accent)" />
        <span className="font-semibold">{t('graph.title')}</span>
        {count && <span className="text-(--text-dim)">{t('graph.count', { nodes: count.nodes, edges: count.edges })}</span>}
        <span className="flex items-center gap-1 text-(--text-dim)"><span className="w-2.5 h-2.5 rounded-full inline-block bg-(--accent)" /> {t('graph.legend.bot')}</span>
        <span className="flex items-center gap-1 text-(--text-dim)"><span className="w-2.5 h-2.5 rounded-full inline-block bg-(--good)" /> {t('graph.legend.human')}</span>
        <span
          className="flex items-center gap-1 text-(--text-dim)"
          {...infoOn(t('graph.legend.thickness.info'))}
        >
          <span className="inline-block w-4 h-0.75 rounded bg-(--text-faint)" /> {t('graph.legend.thickness')}
        </span>
        <span {...infoOn(t('graph.pureInteraction.info'))}>
          <Checkbox checked={showInteractionEdges} onChange={setShowInteractionEdges}>
            <span className="text-(--text-dim)">{t('graph.pureInteraction')}</span>
          </Checkbox>
        </span>
        <span {...infoOn(t('graph.isolates.info'))}>
          <Checkbox checked={showLongTailIsolates} onChange={setShowLongTailIsolates}>
            <span className="text-(--text-dim)">{t('graph.isolates')}</span>
          </Checkbox>
        </span>
        <Button size="sm" icon="ri-magic-line" className="ml-auto" onClick={() => { hotRef.current = SIM_TICKS; }} {...infoOn(t('graph.rearrange.info'))}>
          {t('graph.rearrange')}
        </Button>
        <Button size="sm" icon="ri-refresh-line" onClick={() => void reload()}>
          {t('graph.refresh')}
        </Button>
      </div>

      {err && <p className="px-3 py-1.5 text-(--crit) text-xs">{t('graph.backendDown', { err })}</p>}
      {count && count.nodes === 0 && (
        <p className="px-3 py-3 text-(--text-dim) text-xs">{t('graph.empty')}</p>
      )}

      <div
        ref={wrapRef}
        className="flex-1 min-h-0 relative cursor-grab active:cursor-grabbing"
        onMouseDown={onMouseDown}
        onMouseMove={onMouseMove}
        onMouseUp={onMouseUp}
        onMouseLeave={() => { dragRef.current = null; hoverRef.current = null; }}
      >
        <canvas ref={canvasRef} className="absolute inset-0" />
        {hover && (
          <div className="absolute left-2 bottom-2 rounded-lg border border-(--border) bg-(--glass-2) backdrop-blur-md px-2.5 py-1.5 text-[11px] pointer-events-none shadow-lg">
            <div className="font-semibold">{hover.displayName} <span className="text-(--text-dim)">@{hover.handle}</span></div>
            <div className="text-(--text-dim)">{t('graph.tooltip.stats', { followers: hover.followers, following: hover.following, posts: hover.posts, weight: hoverInteraction })}</div>
          </div>
        )}
      </div>
    </div>
  );
}
