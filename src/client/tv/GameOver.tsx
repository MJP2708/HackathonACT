'use client';
import type { TvView, WinReason } from '@/shared/views';
import { Crewmate } from '../art';

const REASON: Record<WinReason, string> = {
  tasks: 'All tasks completed',
  ejected: 'The Impostor was ejected',
  outnumbered: 'The Impostor outnumbered the crew',
  reactor: 'The reactor melted down',
  oxygen: 'The oxygen ran out',
  admin: 'Ended by the game master',
};

/** Roles are revealed here and only here. */
export function GameOver({ v }: { v: TvView }) {
  const r = v.result!;
  const crew = v.players.filter((p) => r.roles[p.id] === 'crew');
  const imps = v.players.filter((p) => r.roles[p.id] === 'impostor');
  const side = (team: 'crew' | 'impostor', list: typeof crew) => {
    const won = r.winner === team;
    return (
      <div className={`go-side ${team} ${won ? 'won' : 'lost'}`}>
        <div className="go-team">{team === 'crew' ? 'Crew' : imps.length > 1 ? 'Impostors' : 'Impostor'}</div>
        <div className="go-result">{won ? 'VICTORY' : 'DEFEAT'}</div>
        <div className="go-mates">
          {list.map((p, i) => (
            <div key={p.id} className="go-mate" style={{ animationDelay: `${600 + i * 90}ms` }}>
              <Crewmate color={p.color} size={team === 'impostor' ? 240 : 150} />
              <span>{p.name}</span>
            </div>
          ))}
        </div>
      </div>
    );
  };
  return (
    <div className="tv-gameover">
      <div className={`go-banner ${r.winner}`}>
        <h1>{r.winner === 'crew' ? 'CREW WINS' : 'IMPOSTOR WINS'}</h1>
        <div className="go-reason">{REASON[r.reason]}</div>
      </div>
      <div className="go-sides">
        {side('crew', crew)}
        {side('impostor', imps)}
      </div>
    </div>
  );
}
