'use client';
import { useEffect, useRef } from 'react';
import { PLAYER_COLORS } from '@/shared/constants';
import type { PublicMeeting, PublicPlayer, TvView } from '@/shared/views';
import { Crewmate, Glyph } from '../art';
import { sound } from '../audio';
import { fmtSec } from './Stage';

export function MeetingScreen({ v, now }: { v: TvView; now: number }) {
  const m = v.meeting!;
  if (now < m.splashEndsAt) return <Splash v={v} m={m} />;
  return <VotingBoard v={v} m={m} now={now} />;
}

function Splash({ v, m }: { v: TvView; m: PublicMeeting }) {
  const caller = v.players.find((p) => p.id === m.callerId);
  const bodies = v.players.filter((p) => m.bodyIds.includes(p.id));
  const body = m.reason === 'body';
  return (
    <div className={`tv-splash ${body ? 'body' : 'emergency'}`}>
      <div className="splash-icon">
        <Glyph kind={body ? 'skull' : 'megaphone'} size={220} color="#f4f1e8" />
      </div>
      <h1 className="splash-title">{body ? 'DEAD BODY REPORTED' : 'EMERGENCY MEETING'}</h1>
      <div className="splash-who">
        {caller && (
          <div className="splash-person">
            <Crewmate color={caller.color} size={110} />
            <span>{body ? 'Reported by' : 'Called by'} {caller.name}</span>
          </div>
        )}
        {bodies.map((b) => (
          <div key={b.id} className="splash-person">
            <Crewmate color={b.color} size={110} dead />
            <span>{b.name}</span>
          </div>
        ))}
      </div>
    </div>
  );
}

// ---- voting board geometry (stage px, relative to the tablet) ----
const TAB = { x: 80, y: 40, w: 1760, h: 1000 };
const GRID = { x: 30, y: 150, gap: 22, colGap: 30, height: 690 };
const COL_W = (TAB.w - GRID.x * 2 - GRID.colGap) / 2;
const SKIP = { x: 30, y: 870, w: 780, h: 100 };
const CHIP = 52;

function plateRect(i: number, n: number) {
  const rows = Math.max(1, Math.ceil(n / 2));
  const h = Math.min(150, (GRID.height - (rows - 1) * GRID.gap) / rows);
  const col = i % 2;
  const row = Math.floor(i / 2);
  return { x: GRID.x + col * (COL_W + GRID.colGap), y: GRID.y + row * (h + GRID.gap), w: COL_W, h };
}

function chipTarget(target: string, k: number, players: PublicPlayer[]) {
  if (target === 'skip') return { x: SKIP.x + 300 + k * (CHIP + 8), y: SKIP.y + (SKIP.h - CHIP) / 2 };
  const i = players.findIndex((p) => p.id === target);
  const r = plateRect(i, players.length);
  return { x: r.x + r.h + 30 + k * (CHIP + 8), y: r.y + r.h - CHIP - 14 };
}

function VotingBoard({ v, m, now }: { v: TvView; m: PublicMeeting; now: number }) {
  // Seat order = colour order, matching the colour buttons on the vote box.
  const players = [...v.players].sort((a, b) => a.color - b.color);
  const reveal = m.reveal;
  const voting = v.phase === 'voting' && !reveal;
  const alive = players.filter((p) => p.alive);

  // Build chip list: real votes in voter order, or anonymous grey chips from the tally.
  const chips: { voter: PublicPlayer | null; target: string }[] = reveal
    ? reveal.votes.length || !v.settings.anonymousVotes
      ? reveal.votes.map((x) => ({ voter: players.find((p) => p.id === x.voterId) ?? null, target: x.target }))
      : Object.entries(reveal.tally).flatMap(([target, n]) => Array.from({ length: n }, () => ({ voter: null, target })))
    : [];
  const leadIn = 1500;
  const per = 600;
  const revealStart = reveal ? reveal.endsAt - (leadIn + chips.length * per + 3000) : 0;
  // Freeze delays at first render of this reveal so re-renders don't restart animations.
  const mountRef = useRef<{ key: string; now: number } | null>(null);
  const revealKey = reveal ? `${m.no}-${reveal.endsAt}` : '';
  if (reveal && mountRef.current?.key !== revealKey) mountRef.current = { key: revealKey, now };
  const base = mountRef.current?.now ?? now;
  const tallyShown = reveal && now >= revealStart + leadIn + chips.length * per;

  useEffect(() => {
    if (!reveal) return;
    const timers = chips.map((_, i) => {
      const at = revealStart + leadIn + i * per - base;
      return at >= 0 ? setTimeout(() => sound?.play('voteReveal', { rate: 1 + i * 0.03 }), at + 250) : null;
    });
    return () => timers.forEach((t) => t && clearTimeout(t));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [revealKey]);

  const perTarget = new Map<string, number>();
  const counts: Record<string, number> = reveal?.tally ?? {};
  let maxCount = 0;
  for (const n of Object.values(counts)) maxCount = Math.max(maxCount, n);
  const leaders = Object.entries(counts).filter(([, n]) => n === maxCount && n > 0);
  const ejectedId = leaders.length === 1 && leaders[0][0] !== 'skip' ? leaders[0][0] : null;

  let timerLabel: string;
  if (v.phase === 'meeting') timerLabel = `Voting begins in ${fmtSec(m.discussionEndsAt - now)}s`;
  else if (voting) timerLabel = `Vote at the Vote Box · ${fmtSec(m.votingEndsAt - now)}s`;
  else if (!tallyShown) timerLabel = 'Revealing votes...';
  else timerLabel = ejectedId ? `${players.find((p) => p.id === ejectedId)?.name} is ejected` : leaders.length > 1 ? 'Tie: no one is ejected' : 'Skipped: no one is ejected';

  return (
    <div className="tv-vote" style={{ left: TAB.x, top: TAB.y, width: TAB.w, height: TAB.h }}>
      <div className="vote-head">
        <h1>WHO IS THE IMPOSTOR?</h1>
        <div className="vote-count">
          {m.votedIds.length}/{alive.length} voted
        </div>
      </div>
      {players.map((p, i) => {
        const r = plateRect(i, players.length);
        const voted = m.votedIds.includes(p.id);
        return (
          <div
            key={p.id}
            className={`plate ${p.alive ? '' : 'dead'} ${tallyShown && ejectedId === p.id ? 'out' : ''}`}
            style={{ left: r.x, top: r.y, width: r.w, height: r.h }}
          >
            <div className="plate-avatar" style={{ width: r.h - 16 }}>
              <Crewmate color={p.color} size={r.h - 36} dead={!p.alive} shadow={false} />
            </div>
            <div className="plate-name">
              <span className="plate-swatch" style={{ background: PLAYER_COLORS[p.color].body }} />
              {p.name}
              {m.callerId === p.id && (
                <span className="plate-caller">
                  <Glyph kind="megaphone" size={44} color="#ffd23f" />
                </span>
              )}
            </div>
            {!p.alive && (
              <div className="plate-dead">
                <Glyph kind="skull" size={56} color="#c9ccd6" />
              </div>
            )}
            {voted && !reveal && <div className="plate-voted">VOTED</div>}
            {tallyShown && counts[p.id] ? <div className="plate-tally">{counts[p.id]}</div> : null}
          </div>
        );
      })}

      <div className={`skip-box ${voting ? 'open' : ''}`} style={{ left: SKIP.x, top: SKIP.y, width: SKIP.w, height: SKIP.h }}>
        <span>SKIP VOTE</span>
        {tallyShown && counts.skip ? <b className="skip-tally">{counts.skip}</b> : null}
      </div>
      <div className={`vote-timer ${v.phase === 'meeting' ? 'discuss' : ''}`}>{timerLabel}</div>

      {chips.map((c, i) => {
        const k = perTarget.get(c.target) ?? 0;
        perTarget.set(c.target, k + 1);
        const t = chipTarget(c.target, k, players);
        let ox = TAB.w / 2;
        let oy = 60;
        if (c.voter) {
          const vr = plateRect(players.indexOf(c.voter), players.length);
          ox = vr.x + vr.h / 2;
          oy = vr.y + vr.h / 2;
        }
        const delay = revealStart + leadIn + i * per - base;
        return (
          <div
            key={i}
            className="vote-chip"
            style={
              {
                left: t.x,
                top: t.y,
                width: CHIP,
                height: CHIP,
                animationDelay: `${delay}ms`,
                '--dx': `${ox - t.x - CHIP / 2}px`,
                '--dy': `${oy - t.y - CHIP / 2}px`,
                background: c.voter ? PLAYER_COLORS[c.voter.color].body : '#9aa3bf',
              } as React.CSSProperties
            }
          >
            {c.voter ? <Crewmate color={c.voter.color} size={34} shadow={false} /> : null}
          </div>
        );
      })}
    </div>
  );
}
