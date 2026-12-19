'use client';
import { useEffect, useRef, useState } from 'react';
import type { TvView } from '@/shared/views';
import { Crewmate } from '../art';
import { Starfield } from './Stage';

/** Types `lines` out one character at a time, line after line. */
function useTypewriter(lines: string[], msPerChar = 55, pauseMs = 700) {
  const [shown, setShown] = useState<string[]>([]);
  const key = lines.join('\n');
  useEffect(() => {
    setShown([]);
    let li = 0;
    let ci = 0;
    let t: ReturnType<typeof setTimeout>;
    const step = () => {
      if (li >= lines.length) return;
      ci++;
      const line = li;
      const text = lines[li].slice(0, ci);
      setShown((prev) => {
        const next = [...prev];
        next[line] = text;
        return next;
      });
      if (ci >= lines[li].length) {
        li++;
        ci = 0;
        t = setTimeout(step, pauseMs);
      } else t = setTimeout(step, msPerChar);
    };
    t = setTimeout(step, 900);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  return shown;
}

export function Ejection({ v }: { v: TvView }) {
  const ej = v.ejection!;
  const p = v.players.find((x) => x.id === ej.playerId);
  const lines: string[] = [];
  if (p) {
    lines.push(`${p.name} was ejected.`);
    if (ej.wasImpostor !== null) lines.push(`${p.name} was ${ej.wasImpostor ? '' : 'not '}the Impostor.`);
    if (ej.remainingImpostors !== null) lines.push(`${ej.remainingImpostors} Impostor${ej.remainingImpostors === 1 ? '' : 's'} remain${ej.remainingImpostors === 1 ? 's' : ''}.`);
  } else {
    lines.push(`No one was ejected. (${ej.outcome === 'tie' ? 'Tie' : 'Skipped'})`);
  }
  const shown = useTypewriter(lines);
  const startRef = useRef(Date.now());
  const done = shown.length === lines.length && shown[lines.length - 1]?.length === lines[lines.length - 1].length;
  return (
    <div className="tv-eject">
      <Starfield speed={14} direction="left" />
      {p && (
        <div className="eject-drift" key={startRef.current}>
          <Crewmate color={p.color} size={260} />
        </div>
      )}
      <div className="eject-text">
        {shown.map((l, i) => (
          <div key={i} className={i === 0 ? 'eject-main' : 'eject-sub'}>
            {l}
            {i === shown.length - 1 && !done && <span className="caret" />}
          </div>
        ))}
      </div>
    </div>
  );
}
