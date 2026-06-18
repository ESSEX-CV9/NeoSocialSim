import { useMemo } from 'react';
import { useEngine } from './useEngine';
import { Feed } from './components/Feed';
import { NpcCard } from './components/NpcCard';
import { hourOfDay } from '../engine/util';

/** 状态机沙盒主界面：顶栏控制 + 左时间线 + 中 NPC 内态卡 + 右事件日志。 */
export function App() {
  const { snap, log, running, setRunning, speed, setSpeed, step, inject, reset } = useEngine();

  const nameOf = useMemo(() => {
    const m = new Map(snap.npcs.map((n) => [n.profile.userId, n.displayName]));
    return (id: number) => m.get(id) ?? `#${id}`;
  }, [snap.npcs]);

  const hh = hourOfDay(snap.simTime);

  return (
    <div className="app">
      <div className="topbar">
        <h1>🧪 状态机沙盒</h1>
        <span className="clock">
          tick {snap.tick} · 模拟 {String(hh).padStart(2, '0')}:00 · 帖 {snap.posts.length}
        </span>
        <div className="spacer" />
        <button className="primary" onClick={() => setRunning((r) => !r)}>
          {running ? '⏸ 暂停' : '▶ 播放'}
        </button>
        <button onClick={step} disabled={running}>
          ⏭ 单步
        </button>
        <div className="speed">
          速度
          <input
            type="range"
            min={1}
            max={30}
            value={speed}
            onChange={(e) => setSpeed(Number(e.target.value))}
          />
          {speed}/s
        </div>
        <button onClick={inject}>💣 扔炸弹</button>
        <button className="danger" onClick={reset}>
          ↺ 重置
        </button>
      </div>

      <div className="main">
        <div className="col col-feed">
          <div className="col-head">时间线</div>
          <Feed posts={snap.posts} nameOf={nameOf} />
        </div>

        <div className="col col-npcs">
          {snap.npcs.map((n) => (
            <NpcCard key={n.profile.userId} npc={n} nameOf={nameOf} />
          ))}
        </div>

        <div className="col col-log">
          <div className="col-head" style={{ borderBottom: 'none', padding: '0 0 8px' }}>
            事件日志
          </div>
          {log.length === 0 && <div className="empty">事件会在这里滚动</div>}
          {log.map((line, i) => (
            <div className="logline" key={i}>
              {line}
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
