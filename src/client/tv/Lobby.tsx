'use client';
import { LOBBY_SLOTS, PLAYER_COLORS } from '@/shared/constants';
import type { TvView } from '@/shared/views';
import { Crewmate, Glyph } from '../art';
import { fmtSec } from './Stage';

export function Lobby({ v }: { v: TvView }) {
  const slots = Math.max(LOBBY_SLOTS, v.players.length);
  return (
    <div className="tv-lobby">
      <div className="lobby-title">
        <Crewmate color={0} size={120} />
        <h1>SPACE MISSION</h1>
        <Crewmate color={2} size={120} style={{ transform: 'scaleX(-1)' }} />
      </div>
      <div className="lobby-body">
        <div className="lobby-join">
          <div className="lobby-join-head">How to play</div>
          <ol className="lobby-steps">
            <li>
              <b>1</b>
              <span>Get your pass from the Game Master</span>
            </li>
            <li>
              <b>2</b>
              <span>
                Tap it at the <em>Role Booth</em> to see your secret role and tasks
              </span>
            </li>
            <li>
              <b>3</b>
              <span>Tap it at the stations in each room to do tasks</span>
            </li>
            <li>
              <b>4</b>
              <span>
                In meetings, vote at the <em>Vote Box</em>
              </span>
            </li>
          </ol>
        </div>
        <div className="lobby-slots" style={{ gridTemplateColumns: `repeat(${slots > 8 ? 6 : 4}, 1fr)` }}>
          {Array.from({ length: slots }, (_, i) => {
            const p = v.players[i];
            return p ? (
              <div key={p.id} className="slot filled">
                <Crewmate color={p.color} size={slots > 8 ? 96 : 130} />
                <div className="slot-name">{p.name}</div>
                <div className="slot-color" style={{ background: PLAYER_COLORS[p.color].body }} />
              </div>
            ) : (
              <div key={`e${i}`} className="slot empty">
                <div className="slot-q">?</div>
                <div className="slot-name muted">Waiting</div>
              </div>
            );
          })}
        </div>
      </div>
      <div className="lobby-foot">
        {v.players.length} / {slots} crew aboard · {v.settings.impostorCount} Impostor · {v.settings.tasksPerPlayer} tasks each
      </div>
    </div>
  );
}

export function RoleReveal({ v, now }: { v: TvView; now: number }) {
  const left = v.roleRevealEndsAt ? v.roleRevealEndsAt - now : 0;
  return (
    <div className="tv-reveal">
      <h1 className="reveal-shh">SHHH!</h1>
      <div className="reveal-sub">
        Tap your pass at the <em>Role Booth</em> to see your role
      </div>
      <div className="reveal-line">
        {v.players.map((p, i) => {
          const checked = v.roleChecked.includes(p.id);
          return (
            <div key={p.id} className={`reveal-mate ${checked ? 'checked' : ''}`} style={{ animationDelay: `${i * 70}ms` }}>
              <Crewmate color={p.color} size={110} />
              <div className="reveal-tick">{checked ? <Glyph kind="check" size={40} color="#03040a" /> : null}</div>
              <div className="reveal-name">{p.name}</div>
            </div>
          );
        })}
      </div>
      <div className="reveal-count">
        There {v.settings.impostorCount === 1 ? 'is' : 'are'} <b>{v.settings.impostorCount}</b> Impostor{v.settings.impostorCount === 1 ? '' : 's'} hiding in the crew
      </div>
      <div className="reveal-timer">
        {v.roleChecked.length}/{v.players.length} checked in · Mission starts in {fmtSec(left)}
      </div>
    </div>
  );
}
