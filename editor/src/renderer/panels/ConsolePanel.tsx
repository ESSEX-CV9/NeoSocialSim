import { useEffect, useRef, useState } from 'react';
import { Button, Card, useI18n } from '@socialsim/ui';
import type { PanelProps } from './types.js';
import type { SimulatorStatus } from '@socialsim/shared';
import { infoOn } from '../state/info-store.js';

/** 活动世界时钟锚点：轮询拾取，本地按流速推算当前世界时间。 */
interface Anchor {
  id: string;
  name: string;
  locale: string;
  contentRating: string;
  scale: number;
  paused: boolean;
  simAnchorMs: number;
  realAnchorMs: number;
}

const POLL_INTERVAL_MS = 3000;
const TICK_INTERVAL_MS = 250;
const SCALES = [1, 2, 5, 20, 60];

function formatSimTime(ms: number): string {
  const d = new Date(ms);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

/**
 * 控制台：卡片栅格。「当前世界」卡实时展示世界 + 时钟并提供时钟控制；「模拟器」卡显示运行态。
 * 已按重构重建表现层：设计系统组件（Card/Button）+ 令牌 + 全 i18n；轮询/时钟逻辑复用。
 */
export function ConsolePanel(_props: PanelProps) {
  const { t } = useI18n();
  const anchorRef = useRef<Anchor | null>(null);
  const simRef = useRef<SimulatorStatus | null>(null);
  const [, rerender] = useState(0);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    async function poll(): Promise<void> {
      try {
        const res = await fetch(`${window.editor.backendUrl}/api/worlds/active`);
        if (!res.ok) throw new Error(`backend ${res.status}`);
        const w = (await res.json()) as {
          meta: { id: string; name: string; locale: string; contentRating: string; clock: { scale: number; paused: boolean } };
          simTimeMs: number;
        };
        if (!alive) return;
        anchorRef.current = {
          id: w.meta.id,
          name: w.meta.name,
          locale: w.meta.locale,
          contentRating: w.meta.contentRating,
          scale: w.meta.clock.scale,
          paused: w.meta.clock.paused,
          simAnchorMs: w.simTimeMs,
          realAnchorMs: Date.now(),
        };
        setError(null);
      } catch (e) {
        if (alive) setError(String(e));
      }
      try {
        const sres = await fetch(`${window.editor.backendUrl}/api/simulator/status`);
        if (sres.ok && alive) simRef.current = (await sres.json()) as SimulatorStatus;
      } catch {
        /* 模拟器状态尽力而为 */
      }
    }
    void poll();
    const pollId = setInterval(() => void poll(), POLL_INTERVAL_MS);
    const tickId = setInterval(() => rerender((n) => n + 1), TICK_INTERVAL_MS);
    return () => {
      alive = false;
      clearInterval(pollId);
      clearInterval(tickId);
    };
  }, []);

  function simNow(): number {
    const a = anchorRef.current;
    if (!a) return 0;
    return a.paused ? a.simAnchorMs : a.simAnchorMs + (Date.now() - a.realAnchorMs) * a.scale;
  }

  async function sendClock(body: Record<string, unknown>): Promise<void> {
    try {
      const res = await fetch(`${window.editor.backendUrl}/api/worlds/clock`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      if (!res.ok) throw new Error(`clock ${res.status}`);
      const { clock } = (await res.json()) as { clock: { simTimeMs: number; scale: number; paused: boolean } };
      const prev = anchorRef.current;
      if (prev) {
        anchorRef.current = { ...prev, simAnchorMs: clock.simTimeMs, realAnchorMs: Date.now(), scale: clock.scale, paused: clock.paused };
      }
      setError(null);
    } catch (e) {
      setError(String(e));
    }
  }

  const a = anchorRef.current;
  const sim = simRef.current;
  const currentSim = simNow();
  return (
    <div className="p-3.5 @container">
      {error && <p className="text-(--crit) text-sm mb-3">{t('console.backendDown', { error })}</p>}
      {!a && !error && <p className="text-(--text-dim) text-sm">{t('console.connecting')}</p>}
      {a && (
        // 窄栏（容器 <560px）时两卡改上下堆叠，不再左右挤压。
        <div className="grid grid-cols-1 @[560px]:grid-cols-2 gap-3">
          <Card className="px-3.5 py-3">
            <h4 className="flex items-center gap-1.5 text-[13px] font-semibold mb-2">
              <i className="ri-global-line text-(--accent)" /> {t('console.world')}
              <span className="ml-auto font-normal text-(--text-faint) text-xs">{a.id}</span>
            </h4>
            <Kv k={t('console.kv.name')} v={a.name} />
            <Kv k={t('console.kv.langRating')} v={`${a.locale} / ${a.contentRating}`} />
            <Kv k={t('console.kv.simTime')} v={<span className="font-mono tabular-nums">{formatSimTime(currentSim)}</span>} />
            <Kv
              k={t('console.speed')}
              v={
                <span style={{ color: a.paused ? 'var(--warn)' : 'var(--good)' }}>
                  ×{a.scale} · {a.paused ? t('console.paused') : t('console.running')}
                </span>
              }
            />

            <div className="mt-3 space-y-2">
              <div className="flex flex-wrap items-center gap-2">
                <Button size="sm" icon={a.paused ? 'ri-play-line' : 'ri-pause-line'} onClick={() => void sendClock({ type: a.paused ? 'resume' : 'pause' })}>
                  {a.paused ? t('console.resume') : t('console.pause')}
                </Button>
                <span className="text-(--text-dim) text-xs">{t('console.speed')}</span>
                {SCALES.map((s) => (
                  <Button key={s} variant={a.scale === s ? 'primary' : 'ghost'} size="sm" onClick={() => void sendClock({ type: 'setScale', scale: s })}>
                    ×{s}
                  </Button>
                ))}
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-(--text-dim) text-xs">{t('console.jump')}</span>
                <Button size="sm" icon="ri-skip-forward-line" onClick={() => void sendClock({ type: 'setTime', simTimeMs: Math.round(simNow() + 3_600_000) })}>
                  {t('console.plus1h')}
                </Button>
                <Button size="sm" icon="ri-skip-forward-line" onClick={() => void sendClock({ type: 'setTime', simTimeMs: Math.round(simNow() + 86_400_000) })}>
                  {t('console.plus1d')}
                </Button>
              </div>
            </div>
          </Card>

          <Card className="px-3.5 py-3">
            <h4 className="flex items-center gap-1.5 text-[13px] font-semibold mb-2">
              <i className="ri-cpu-line text-(--accent)" /> {t('console.sim')}
              <span
                className="ml-auto flex items-center gap-1.5 font-normal text-xs"
                style={{ color: sim?.running ? 'var(--good)' : 'var(--text-faint)' }}
              >
                <span className="w-1.5 h-1.5 rounded-full" style={{ background: sim?.running ? 'var(--good)' : 'var(--text-faint)' }} />
                {sim?.running ? t('console.running') : t('console.simStopped')}
              </span>
            </h4>
            <Kv k={t('console.kv.boundWorld')} v={sim?.boundWorldId ?? '—'} />
            <Kv k={t('console.kv.accounts')} v={sim?.accountCount ?? 0} />
            <Kv k={t('console.kv.steps')} v={`${sim?.tickNumber ?? 0}`} info={t('console.kv.steps.info')} />
            <Kv k={t('console.kv.lastFlush')} v={sim?.lastFlushedWorldId ?? '—'} info={t('console.kv.lastFlush.info')} />
          </Card>
        </div>
      )}
    </div>
  );
}

function Kv({ k, v, info }: { k: string; v: React.ReactNode; info?: string }) {
  return (
    <div className="flex justify-between py-1 border-b border-(--border) text-xs">
      <span className="text-(--text-dim)" {...(info ? { ...infoOn(info), style: { cursor: 'help' } } : {})}>{k}</span>
      <span>{v}</span>
    </div>
  );
}
