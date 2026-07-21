/**
 * ContractStrip — the always-visible contract header: key/mode · BPM · bars ·
 * genre plus one chord cell per bar (mid-bar changes render as "Cm · Ab").
 * The active bar highlights during playback via host.onDeckBoundary, tying
 * `<a b>` alternation audibly to the cells.
 */

import React, { useEffect, useMemo, useState } from 'react';
import type { MusicalContext, PluginHost } from '@signalsandsorcery/plugin-sdk';
import { useTransportPlaying } from '@signalsandsorcery/plugin-sdk';

export interface ContractStripProps {
  host: PluginHost;
  activeSceneId: string | null;
  /** Bumped by the panel when the contract may have changed (scene ctx). */
  contractStamp: string;
  onOpenContract?: (() => void) | null;
}

export function ContractStrip(props: ContractStripProps): React.ReactElement | null {
  const { host, activeSceneId, contractStamp, onOpenContract } = props;
  const [mc, setMc] = useState<MusicalContext | null>(null);
  const [activeBar, setActiveBar] = useState<number | null>(null);
  const playing = useTransportPlaying(host);

  useEffect(() => {
    let cancelled = false;
    if (!activeSceneId) {
      setMc(null);
      return undefined;
    }
    host
      .getMusicalContext()
      .then((ctx) => {
        if (!cancelled) setMc(ctx);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [host, activeSceneId, contractStamp]);

  useEffect(() => {
    const unsubscribe = host.onDeckBoundary((event) => {
      if (event.deckId !== 'loop-a') return;
      setActiveBar(typeof event.bar === 'number' ? (event.bar - 1) % Math.max(mc?.bars ?? 4, 1) : null);
    });
    return unsubscribe;
  }, [host, mc?.bars]);

  useEffect(() => {
    if (!playing) setActiveBar(null);
  }, [playing]);

  const barCells = useMemo(() => {
    if (!mc) return [];
    const cells: string[] = [];
    for (let bar = 0; bar < mc.bars; bar++) {
      const from = bar * 4;
      const to = from + 4;
      const symbols: string[] = [];
      for (const c of mc.chordProgression) {
        if (c.startQn < to && c.endQn > from && symbols[symbols.length - 1] !== c.symbol) {
          symbols.push(c.symbol);
        }
      }
      cells.push(symbols.join(' · ') || '—');
    }
    return cells;
  }, [mc]);

  if (!mc) return null;

  return (
    <div data-testid="livecode-contract-strip" className="mb-2 select-none">
      <div className="flex items-center justify-between text-[11px] text-sas-muted">
        <span>
          {mc.key} {mc.mode} · {Math.round(mc.bpm)} BPM · {mc.bars} bars
          {mc.genre ? ` · ${mc.genre}` : ''}
        </span>
        {onOpenContract && (
          <button
            onClick={onOpenContract}
            className="underline underline-offset-2 hover:text-sas-accent transition-colors"
          >
            open contract
          </button>
        )}
      </div>
      <div className="mt-1 flex gap-1">
        {barCells.map((cell, i) => (
          <div
            key={i}
            className="flex-1 truncate rounded-sm border px-1 py-0.5 text-center text-[10px]"
            style={{
              borderColor: i === activeBar ? '#A3E635' : 'rgba(163,230,53,0.2)',
              color: i === activeBar ? '#A3E635' : undefined,
              backgroundColor: i === activeBar ? 'rgba(163,230,53,0.08)' : 'rgba(0,0,0,0.25)',
            }}
            title={`bar ${i + 1} — cycle ${i + 1}`}
          >
            {cell}
          </div>
        ))}
      </div>
    </div>
  );
}
