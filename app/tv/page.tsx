'use client';
import { useEffect, useRef, useState } from 'react';
import { CRITICAL_SABOTAGES } from '@/shared/constants';
import type { TvView } from '@/shared/views';
import { sound } from '@/client/audio';
import { useGameSocket, useTicker } from '@/client/useGameSocket';
import { Ejection } from '@/client/tv/Ejection';
import { GameOver } from '@/client/tv/GameOver';
import { Lobby, RoleReveal } from '@/client/tv/Lobby';
import { MeetingScreen } from '@/client/tv/Meeting';
import { Playing } from '@/client/tv/Playing';
import { SabotageLayer } from '@/client/tv/SabotageLayer';
import { Stage, Starfield } from '@/client/tv/Stage';
import './tv.css';

export default function TvPage() {
  const sock = useGameSocket<TvView>('role=tv');
  const v = sock.view;
  const [gate, setGate] = useState(true);
  useTicker(200);
  const now = sock.serverNow();

  useEffect(() => {
    // ?gate=0 skips the audio gate (for screenshots / kiosk browsers with autoplay allowed).
    if (new URLSearchParams(location.search).get('gate') === '0') setGate(false);
  }, []);

  useTvSounds(v, !gate);

  useEffect(() => {
    if (v) sound?.setMaster(v.audio.volume, v.audio.muted);
  }, [v?.audio.volume, v?.audio.muted, v]);

  const offline = sock.status !== 'live';
  return (
    <Stage className={stageClass(v)}>
      <Starfield />
      {v && <Screen v={v} now={now} />}
      {!v && <div className="tv-connecting">Connecting to the ship...</div>}
      {v && offline && <div className="tv-reconnect">Reconnecting...</div>}
      {gate && (
        <button
          className="tv-gate"
          onClick={async () => {
            await sound?.unlock();
            sound?.play('click');
            setGate(false);
            try {
              await document.documentElement.requestFullscreen?.();
            } catch {
              /* fullscreen is optional */
            }
          }}
        >
          <span className="gate-title">SPACE MISSION</span>
          <span className="gate-cta">Click to start</span>
          <span className="gate-sub">Turns on sound and full screen</span>
        </button>
      )}
    </Stage>
  );
}

function stageClass(v: TvView | null) {
  if (!v) return '';
  const c = [`phase-${v.phase}`];
  if (v.phase === 'playing' && v.sabotage) {
    c.push('sabotage', `sab-${v.sabotage.kind}`);
    if (CRITICAL_SABOTAGES.includes(v.sabotage.kind)) c.push('critical');
  }
  return c.join(' ');
}

function Screen({ v, now }: { v: TvView; now: number }) {
  switch (v.phase) {
    case 'lobby':
      return <Lobby v={v} />;
    case 'roleReveal':
      return <RoleReveal v={v} now={now} />;
    case 'playing':
      return (
        <>
          <Playing v={v} now={now} />
          {v.sabotage && <SabotageLayer sab={v.sabotage} now={now} />}
        </>
      );
    case 'meeting':
    case 'voting':
      return v.meeting ? <MeetingScreen v={v} now={now} /> : null;
    case 'ejection':
      return v.ejection ? <Ejection v={v} /> : null;
    case 'gameOver':
      return v.result ? <GameOver v={v} /> : null;
  }
}

/** Derive sounds from view transitions (never from the initial snapshot). */
function useTvSounds(v: TvView | null, enabled: boolean) {
  const prev = useRef<TvView | null>(null);
  useEffect(() => {
    const p = prev.current;
    prev.current = v;
    if (!v || !sound) return;
    // Ambient hum while the ship is "alive".
    sound.loop('hum', enabled && ['roleReveal', 'playing', 'meeting', 'voting'].includes(v.phase));
    // Critical sabotage siren loops until fixed; lights/comms get a short burst.
    const critical = v.phase === 'playing' && !!v.sabotage && CRITICAL_SABOTAGES.includes(v.sabotage.kind);
    sound.loop('siren', enabled && critical);
    if (!p || !enabled) return;

    if (v.phase === 'lobby' && v.players.length > p.players.length) sound.play('click');
    for (const r of Object.keys(v.roomFlash) as (keyof TvView['roomFlash'])[]) {
      if (v.roomFlash[r] > (p.roomFlash[r] ?? 0)) sound.play('taskComplete');
    }
    if (v.sabotage && !p.sabotage && !critical) {
      sound.loop('siren', true);
      setTimeout(() => sound.loop('siren', false), 2400);
    }
    if (!v.sabotage && p.sabotage && v.phase === 'playing') sound.play('progressTick', { rate: 0.7 });
    if (v.phase !== p.phase) {
      if (v.phase === 'meeting') sound.play('meetingStinger');
      if (v.phase === 'ejection') sound.play('ejectWhoosh');
      if (v.phase === 'gameOver') sound.play(v.result?.winner === 'crew' ? 'victory' : 'defeat');
      if (v.phase === 'roleReveal') sound.play('meetingStinger', { rate: 1.3, volume: 0.6 });
    }
    const pv = p.meeting?.votedIds.length ?? 0;
    const nv = v.meeting?.votedIds.length ?? 0;
    if (nv > pv && v.meeting?.no === p.meeting?.no) sound.play('voteCast');
  }, [v, enabled]);
  useEffect(() => () => sound?.stopAllLoops(), []);
}
