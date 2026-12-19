'use client';
import { useEffect, useRef, useState } from 'react';
import { sound } from '../audio';

/**
 * Segmented global task bar. When `done` increases, segments fill one at a time with a
 * chunky pop and a tick sound. `null` progress = Comms sabotage: static noise instead.
 */
export function ProgressBar({ progress }: { progress: { done: number; total: number } | null }) {
  const total = progress?.total ?? 0;
  const done = progress?.done ?? 0;
  const [shown, setShown] = useState(done);
  const [popIdx, setPopIdx] = useState<number | null>(null);
  const shownRef = useRef(done);
  const firstRef = useRef(true);

  useEffect(() => {
    if (!progress) return;
    // First data or a reset: jump without animation.
    if (firstRef.current || done < shownRef.current) {
      firstRef.current = false;
      shownRef.current = done;
      setShown(done);
      return;
    }
    if (done === shownRef.current) return;
    const timers: ReturnType<typeof setTimeout>[] = [];
    for (let k = shownRef.current; k < done; k++) {
      const step = k - shownRef.current;
      timers.push(
        setTimeout(() => {
          setShown(k + 1);
          setPopIdx(k);
          sound?.play('progressTick', { rate: 1 + (k / Math.max(1, total)) * 0.5 });
        }, 220 + step * 160),
      );
    }
    shownRef.current = done;
    return () => timers.forEach(clearTimeout);
  }, [done, total, progress]);

  const pct = total ? Math.round((shown / total) * 100) : 0;

  return (
    <div className="tv-progress">
      <div className="tv-progress-label">
        <span>Total tasks completed</span>
        <span className="tv-progress-count">{progress ? `${pct}%` : '??'}</span>
      </div>
      <div className="tv-progress-track">
        {progress ? (
          <div className="tv-progress-segs" style={{ gridTemplateColumns: `repeat(${Math.max(1, total)}, 1fr)` }}>
            {Array.from({ length: Math.max(1, total) }, (_, i) => (
              <div key={i} className={`seg ${i < shown ? 'on' : ''} ${i === popIdx ? 'pop' : ''}`} onAnimationEnd={() => setPopIdx(null)} />
            ))}
          </div>
        ) : (
          <StaticNoise />
        )}
      </div>
    </div>
  );
}

/** Animated TV static for the comms-down state. */
export function StaticNoise({ label = 'COMMS DOWN' }: { label?: string }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const c = ref.current!;
    const ctx = c.getContext('2d')!;
    const img = ctx.createImageData(c.width, c.height);
    let raf = 0;
    let frame = 0;
    const draw = () => {
      if (frame++ % 2 === 0) {
        for (let i = 0; i < img.data.length; i += 4) {
          const v = Math.random() < 0.5 ? 20 : 120 + Math.random() * 135;
          img.data[i] = img.data[i + 1] = img.data[i + 2] = v;
          img.data[i + 3] = 255;
        }
        ctx.putImageData(img, 0, 0);
      }
      raf = requestAnimationFrame(draw);
    };
    raf = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(raf);
  }, []);
  return (
    <div className="tv-static">
      <canvas ref={ref} width={240} height={24} />
      <span>{label}</span>
    </div>
  );
}
