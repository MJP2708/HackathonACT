'use client';
import { useEffect, useRef, useState } from 'react';

export const STAGE_W = 1920;
export const STAGE_H = 1080;

/** Fixed 1920x1080 stage, scaled to fit any screen, letterboxed, never scrolls. */
export function Stage({ children, className }: { children: React.ReactNode; className?: string }) {
  const [scale, setScale] = useState(1);
  useEffect(() => {
    const fit = () => setScale(Math.min(window.innerWidth / STAGE_W, window.innerHeight / STAGE_H));
    fit();
    window.addEventListener('resize', fit);
    return () => window.removeEventListener('resize', fit);
  }, []);
  return (
    <div className="tv-viewport">
      <div className={`tv-stage ${className ?? ''}`} style={{ transform: `translate(-50%, -50%) scale(${scale})` }}>
        {children}
      </div>
    </div>
  );
}

/** Subtle drifting starfield (3 depth layers). `speed` > 1 for the ejection rush. */
export function Starfield({ speed = 1, direction = 'left' }: { speed?: number; direction?: 'left' | 'right' }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const speedRef = useRef(speed);
  speedRef.current = speed;
  useEffect(() => {
    const canvas = ref.current!;
    const ctx = canvas.getContext('2d')!;
    let raf = 0;
    let last = performance.now();
    const stars = Array.from({ length: 260 }, (_, i) => ({
      x: Math.random() * STAGE_W,
      y: Math.random() * STAGE_H,
      z: i % 3, // depth layer
    }));
    const sizes = [2, 3, 5];
    const vel = [6, 14, 28]; // px/s at speed 1
    const colors = ['#4a5378', '#8a93b8', '#f4f1e8'];
    const draw = (now: number) => {
      const dt = Math.min(0.05, (now - last) / 1000);
      last = now;
      ctx.fillStyle = '#070914';
      ctx.fillRect(0, 0, STAGE_W, STAGE_H);
      const sp = speedRef.current;
      const dir = direction === 'left' ? -1 : 1;
      for (const s of stars) {
        s.x += dir * vel[s.z] * sp * dt;
        if (s.x < -20) s.x += STAGE_W + 40;
        if (s.x > STAGE_W + 20) s.x -= STAGE_W + 40;
        ctx.fillStyle = colors[s.z];
        const len = sp > 4 ? Math.min(160, vel[s.z] * sp * 0.04) : 0;
        ctx.fillRect(Math.round(s.x), Math.round(s.y), sizes[s.z] + len, sizes[s.z]);
      }
      raf = requestAnimationFrame(draw);
    };
    raf = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(raf);
  }, [direction]);
  return <canvas ref={ref} className="starfield" width={STAGE_W} height={STAGE_H} />;
}

export function fmtSec(ms: number) {
  const s = Math.max(0, Math.ceil(ms / 1000));
  return s >= 60 ? `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}` : `${s}`;
}
