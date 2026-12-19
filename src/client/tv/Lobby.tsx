'use client';
import { useEffect, useState } from 'react';
import QRCode from 'qrcode';
import { LOBBY_SLOTS, PLAYER_COLORS } from '@/shared/constants';
import type { TvView } from '@/shared/views';
import { Crewmate } from '../art';
import { fmtSec } from './Stage';

export function Lobby({ v }: { v: TvView }) {
  const [qr, setQr] = useState('');
  useEffect(() => {
    QRCode.toString(v.joinUrl, { type: 'svg', margin: 1, errorCorrectionLevel: 'M', color: { dark: '#03040a', light: '#f4f1e8' } })
      .then(setQr)
      .catch(() => setQr(''));
  }, [v.joinUrl]);
  const slots = Math.max(LOBBY_SLOTS, v.players.length);
  const display = v.joinUrl.replace(/^https?:\/\//, '').replace(/\?code=.*/, '');
  return (
    <div className="tv-lobby">
      <div className="lobby-title">
        <Crewmate color={0} size={120} />
        <h1>SPACE MISSION</h1>
        <Crewmate color={2} size={120} style={{ transform: 'scaleX(-1)' }} />
      </div>
      <div className="lobby-body">
        <div className="lobby-join">
          <div className="lobby-join-head">Join on your phone</div>
          <div className="lobby-qr" dangerouslySetInnerHTML={{ __html: qr }} />
          <div className="lobby-url">{display}</div>
          <div className="lobby-code-label">Room code</div>
          <div className="lobby-code">
            {v.code.split('').map((c, i) => (
              <span key={i}>{c}</span>
            ))}
          </div>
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
      <div className="reveal-sub">Check your phone to see your role</div>
      <div className="reveal-line">
        {v.players.map((p, i) => (
          <div key={p.id} className="reveal-mate" style={{ animationDelay: `${i * 70}ms` }}>
            <Crewmate color={p.color} size={110} />
          </div>
        ))}
      </div>
      <div className="reveal-count">
        There {v.settings.impostorCount === 1 ? 'is' : 'are'} <b>{v.settings.impostorCount}</b> Impostor{v.settings.impostorCount === 1 ? '' : 's'} hiding in the crew
      </div>
      <div className="reveal-timer">Mission starts in {fmtSec(left)}</div>
    </div>
  );
}
