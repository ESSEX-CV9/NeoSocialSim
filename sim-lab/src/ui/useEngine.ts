import { useCallback, useEffect, useRef, useState } from 'react';
import { Engine } from '../engine/engine';
import { loadPools } from '../engine/pools';
import type { WorldSnapshot } from '../engine/types';
import type { AgentStep } from '../agent-protocol';
import { applyActions, applyAgentTurn, buildContentRequest, buildSnapshot } from '../engine/agent-bridge';
import { postAgentRun, postContentGen } from './agent-client';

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

  // agent 运行态：跑哪个号、步骤日志、错误。
  const [agentRunning, setAgentRunning] = useState(false);
  const [agentNpcId, setAgentNpcId] = useState<number | null>(null);
  const [agentSteps, setAgentSteps] = useState<AgentStep[]>([]);
  const [agentError, setAgentError] = useState<string | null>(null);

  const pushLog = useCallback((tick: number, lines: string[]) => {
    if (!lines.length) return;
    setLog((prev) => [...lines.map((l) => `t${tick} · ${l}`), ...prev].slice(0, LOG_CAP));
  }, []);

  // agent 回合泵：核心号入队后，在 tick 之外异步排空队列（出快照→node 跑 agent→应用动作），串行控速、不卡 tick。
  const pumpRef = useRef(false);
  const pumpAgentTurns = useCallback(async () => {
    if (pumpRef.current) return;
    const engine = engineRef.current!;
    if (engine.world.agentTurnQueue.length === 0) return;
    pumpRef.current = true;
    try {
      while (engine.world.agentTurnQueue.length > 0) {
        const npcId = engine.world.agentTurnQueue.shift()!;
        const who = engine.world.npcById(npcId)?.displayName ?? `#${npcId}`;
        const snapshot = buildSnapshot(engine.world, npcId);
        if (!snapshot) {
          const n = engine.world.npcById(npcId);
          if (n) n.agentBusy = false;
          continue;
        }
        try {
          const result = await postAgentRun(snapshot);
          if (result.ok) {
            const applied = applyAgentTurn(engine.world, npcId, result.actions);
            // 把自动回合的步骤也送进面板的步骤查看器（与手动触发共用），让"它怎么动手"可见。
            setAgentNpcId(npcId);
            setAgentSteps(result.steps);
            setAgentError(null);
            pushLog(engine.world.tick, [`🤖 ${who}(LLM) 自动回合：${result.actions.length} 动作（应用 ${applied}）`]);
          } else {
            const n = engine.world.npcById(npcId);
            if (n) n.agentBusy = false;
            pushLog(engine.world.tick, [`⚠ ${who}(LLM) 回合失败：${result.error ?? ''}`]);
          }
        } catch (err) {
          const n = engine.world.npcById(npcId);
          if (n) n.agentBusy = false;
          pushLog(engine.world.tick, [`⚠ ${who}(LLM) 回合异常：${(err as Error).message}`]);
        }
        setSnap(freeze(engine.snapshot()));
      }
    } finally {
      pumpRef.current = false;
    }
  }, [pushLog]);

  // 内容泵：half_llm 的帖建出来时带确定性兜底 + 待生成标记，这里异步用 LLM 按动作生成、替换文本。
  const contentPumpRef = useRef(false);
  const pumpContent = useCallback(async () => {
    if (contentPumpRef.current) return;
    const engine = engineRef.current!;
    if (engine.world.contentQueue.length === 0) return;
    contentPumpRef.current = true;
    try {
      while (engine.world.contentQueue.length > 0) {
        const item = engine.world.contentQueue.shift()!;
        const req = buildContentRequest(engine.world, item.npcId, item.spec);
        let text: string | null = null;
        if (req) {
          try {
            const r = await postContentGen(req);
            if (r.ok && r.text) text = r.text;
          } catch {
            /* 失败 → text 保持 null，commit 用确定性兜底（degrade） */
          }
        }
        item.commit(text); // 这一步才真正建帖 + 触发连锁
        setSnap(freeze(engine.snapshot()));
      }
    } finally {
      contentPumpRef.current = false;
    }
  }, []);

  const doTick = useCallback(() => {
    const s = engineRef.current!.tick();
    pushLog(s.tick, s.log);
    setSnap(freeze(s));
    void pumpAgentTurns(); // 纯 LLM 核心号：整回合交 agent
    void pumpContent(); // 半 LLM：按状态机决定的动作，异步生成内容文本
  }, [pushLog, pumpAgentTurns, pumpContent]);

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

  /** 让某 NPC 以 agent 方式行动一次：暂停 tick → 出快照 → node 跑循环 → 应用动作。 */
  const runAgent = useCallback(async (npcId: number) => {
    const engine = engineRef.current!;
    setRunning(false); // 跑 agent 期间暂停 tick，避免世界跑偏
    setAgentRunning(true);
    setAgentNpcId(npcId);
    setAgentSteps([]);
    setAgentError(null);
    try {
      const snapshot = buildSnapshot(engine.world, npcId);
      if (!snapshot) {
        setAgentError('找不到该 NPC');
        return;
      }
      const result = await postAgentRun(snapshot);
      setAgentSteps(result.steps);
      if (!result.ok) {
        setAgentError(result.error ?? '运行失败');
      } else {
        const applied = applyActions(engine.world, npcId, result.actions);
        const who = engine.world.npcById(npcId)?.displayName ?? `#${npcId}`;
        pushLog(engine.world.tick, [`🤖 ${who} 以 agent 行动：${result.actions.length} 个动作（应用 ${applied}）`]);
        setSnap(freeze(engine.snapshot()));
      }
    } catch (err) {
      setAgentError((err as Error).message);
    } finally {
      setAgentRunning(false);
    }
  }, [pushLog]);

  return {
    snap, log, running, setRunning, speed, setSpeed, step, inject, reset,
    runAgent, agentRunning, agentNpcId, agentSteps, agentError,
  };
}
