'use client';
import { CRITICAL_SABOTAGES } from '@/shared/constants';
import type { PublicSabotage } from '@/shared/views';
import { fmtSec } from './Stage';

const COPY: Record<PublicSabotage['kind'], { title: string; sub: string }> = {
  lights: { title: 'LIGHTS OUT', sub: 'Fix the lights panel in Electrical' },
  comms: { title: 'COMMS DOWN', sub: 'Fix the comms panel in Communication' },
  oxygen: { title: 'OXYGEN DEPLETING', sub: 'Enter the code at the Admin keypad' },
  reactor: { title: 'REACTOR MELTDOWN', sub: 'Two players must hold both Reactor hands' },
};

/** Full-screen alert drawn over the playing screen. */
export function SabotageLayer({ sab, now }: { sab: PublicSabotage; now: number }) {
  const critical = CRITICAL_SABOTAGES.includes(sab.kind);
  const c = COPY[sab.kind];
  return (
    <>
      {sab.kind === 'lights' && <div className="lights-dim" />}
      <div className={`sab-pulse ${critical ? 'critical' : ''}`} />
      <div key={sab.startedAt} className={`sab-banner ${critical ? 'critical' : ''}`}>
        <div className="sab-title">{c.title}</div>
        <div className="sab-sub">
          {c.sub}
          {critical && sab.deadline && <b className="sab-count">{fmtSec(sab.deadline - now)}</b>}
        </div>
      </div>
    </>
  );
}
