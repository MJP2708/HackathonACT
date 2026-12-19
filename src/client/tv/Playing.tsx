'use client';
import { CRITICAL_SABOTAGES, ROOM_NAMES, SABOTAGE_LABEL, STATIONS } from '@/shared/constants';
import type { TvView } from '@/shared/views';
import { Crewmate, Glyph, RoomIcon } from '../art';
import { ProgressBar } from './ProgressBar';
import { ShipMap } from './ShipMap';
import { fmtSec } from './Stage';

export function Playing({ v, now }: { v: TvView; now: number }) {
  const online = STATIONS.filter((s) => v.stations[s.id]?.online).length;
  const sab = v.sabotage;
  const critical = sab && CRITICAL_SABOTAGES.includes(sab.kind);
  const buttonReady = !sab && now >= v.emergencyReadyAt;
  return (
    <div className="tv-playing">
      <div className="tv-top">
        <ProgressBar progress={v.progress} />
        <div className="tv-brand">SPACE MISSION</div>
      </div>
      <div className="tv-main">
        <div className="tv-map-wrap">
          <ShipMap stations={v.stations} roomFlash={v.roomFlash} sabotage={sab} />
        </div>
        <aside className="tv-side">
          {critical && sab ? (
            <CountdownRing kind={sab.kind} deadline={sab.deadline!} startedAt={sab.startedAt} now={now} hands={sab.hands} />
          ) : (
            <>
              <div className="side-card alive">
                <div className="alive-mates">
                  {v.players.map((p) => (
                    <Crewmate key={p.id} color={p.color} size={40} dead={!p.alive} shadow={false} />
                  ))}
                </div>
                <div className="alive-num">
                  <b>{v.aliveCount}</b>
                  <span>/ {v.players.length} alive</span>
                </div>
              </div>
              <div className="side-card">
                <div className="side-row">
                  <Glyph kind={online === STATIONS.length ? 'check' : 'wifi-off'} size={44} color={online === STATIONS.length ? '#2ee07a' : '#ffd23f'} />
                  <div>
                    <div className="side-big">
                      {online}/{STATIONS.length}
                    </div>
                    <div className="side-small">stations online</div>
                  </div>
                </div>
              </div>
              <div className={`side-card button ${buttonReady ? 'ready' : ''}`}>
                <div className="side-row">
                  <RoomIcon room="cafeteria" size={56} />
                  <div>
                    <div className="side-big">{sab ? 'Locked' : buttonReady ? 'Ready' : `${fmtSec(v.emergencyReadyAt - now)}s`}</div>
                    <div className="side-small">emergency button</div>
                  </div>
                </div>
              </div>
              {sab ? (
                <div className="side-card alert">
                  <div className="side-big">{SABOTAGE_LABEL[sab.kind]} down</div>
                  <div className="side-small">Fix it in {ROOM_NAMES[sab.room]}</div>
                </div>
              ) : (
                <div className="side-card hint">
                  <div className="side-small">Found a body?</div>
                  <div className="side-big">Report it in the Cafeteria</div>
                </div>
              )}
            </>
          )}
        </aside>
      </div>
    </div>
  );
}

export function CountdownRing({
  kind,
  deadline,
  startedAt,
  now,
  hands,
}: {
  kind: 'oxygen' | 'reactor' | 'lights' | 'comms';
  deadline: number;
  startedAt: number;
  now: number;
  hands: { a: boolean; b: boolean } | null;
}) {
  const total = deadline - startedAt;
  const left = Math.max(0, deadline - now);
  const frac = total > 0 ? left / total : 0;
  const R = 150;
  const C = 2 * Math.PI * R;
  return (
    <div className="ring-card">
      <div className="ring-title">{kind === 'reactor' ? 'Reactor meltdown' : 'Oxygen depleting'}</div>
      <svg viewBox="0 0 360 360" className="ring">
        <circle cx="180" cy="180" r={R} fill="#1a0505" stroke="#03040a" strokeWidth="44" />
        <circle cx="180" cy="180" r={R} fill="none" stroke="#4a0d09" strokeWidth="30" />
        <circle
          cx="180"
          cy="180"
          r={R}
          fill="none"
          stroke="#ff3b30"
          strokeWidth="30"
          strokeDasharray={`${C * frac} ${C}`}
          transform="rotate(-90 180 180)"
          strokeLinecap="butt"
        />
        <text x="180" y="212" textAnchor="middle" className="ring-num">
          {Math.ceil(left / 1000)}
        </text>
      </svg>
      {kind === 'reactor' && hands ? (
        <div className="ring-hands">
          <span className={hands.a ? 'on' : ''}>Hand A</span>
          <span className={hands.b ? 'on' : ''}>Hand B</span>
        </div>
      ) : (
        <div className="ring-sub">Enter the code in {kind === 'oxygen' ? 'Admin' : 'Reactor'}</div>
      )}
    </div>
  );
}
