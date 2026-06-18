import { useCallback, useEffect, useRef, useState } from 'react';
import { Engine } from '../engine/engine';
import { loadPools } from '../engine/pools';
import type { WorldSnapshot } from '../engine/types';

/**
 * React 侧驱动引擎：持有一个 Engine，按 speed（tick/秒）跑时钟，把每 tick 的快照与日志推给 UI。
 * 引擎是真相源；这里只负责定时 tick + 把可变态包成新引用触发重渲染。
 */
const LOG_CAP = 300;

function freeze(s: WorldSnapshot): WorldSnapshot {
  // npcs/posts 是引擎里就地改的同一批对象；spread 出新数组引用让 React 重渲染。
  return { ...s, npcs: [...s.npcs], posts: [...s.posts] };
}

export function useEngine() {
  const engineRef = useRef<Engine | null>(null);
  if (!engineRef.current) engineRef.current = new Engine(loadPools());

  const [snap, setSnap] = useState<WorldSnapshot>(() => engineRef.current!.snapshot());
  const [log, setLog] = useState<string[]>([]);
  const [running, setRunning] = useState(false);
  const [speed, setSpeed] = useState(6);

  const pushLog = useCallback((tick: number, lines: string[]) => {
    if (!lines.length) return;
    setLog((prev) => [...lines.map((l) => `t${tick} · ${l}`), ...prev].slice(0, LOG_CAP));
  }, []);

  const doTick = useCallback(() => {
    const s = engineRef.current!.tick();
    pushLog(s.tick, s.log);
    setSnap(freeze(s));
  }, [pushLog]);

  useEffect(() => {
    if (!running) return;
    const id = window.setInterval(doTick, Math.max(30, Math.round(1000 / speed)));
    return () => window.clearInterval(id);
  }, [running, speed, doTick]);

  const step = useCallback(() => doTick(), [doTick]);

  const inject = useCallback(() => {
    const lines = engineRef.current!.injectProvocation();
    pushLog(engineRef.current!.world.tick, lines);
    setSnap(freeze(engineRef.current!.snapshot()));
  }, [pushLog]);

  const reset = useCallback(() => {
    setRunning(false);
    engineRef.current = new Engine(loadPools());
    setSnap(engineRef.current.snapshot());
    setLog([]);
  }, []);

  return { snap, log, running, setRunning, speed, setSpeed, step, inject, reset };
}
