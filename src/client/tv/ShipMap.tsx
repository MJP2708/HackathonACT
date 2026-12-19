'use client';
// Top-down ship map, drawn by hand as SVG. Rooms show station health and flash when a task
// completes there. No player positions, ever.
import { useEffect, useRef, useState } from 'react';
import { ROOMS, ROOM_NAMES, STATIONS, type RoomId } from '@/shared/constants';
import type { PublicSabotage, StationPublic } from '@/shared/views';
import { RoomIcon } from '../art';

/** Room rectangles in map units (viewBox 1400x800). Edit to mirror the real venue. */
export const MAP_LAYOUT: Record<RoomId, { x: number; y: number; w: number; h: number }> = {
  engine: { x: 60, y: 90, w: 260, h: 240 },
  reactor: { x: 60, y: 470, w: 260, h: 240 },
  medbay: { x: 400, y: 60, w: 270, h: 220 },
  electrical: { x: 400, y: 520, w: 270, h: 220 },
  cafeteria: { x: 740, y: 40, w: 350, h: 300 },
  communication: { x: 740, y: 460, w: 350, h: 280 },
  admin: { x: 1130, y: 285, w: 200, h: 230 },
};

const CORRIDORS = [
  { x: 180, y: 365, w: 960, h: 70 }, // spine
  { x: 165, y: 325, w: 56, h: 45 },
  { x: 165, y: 430, w: 56, h: 45 },
  { x: 508, y: 275, w: 56, h: 95 },
  { x: 508, y: 430, w: 56, h: 95 },
  { x: 890, y: 335, w: 56, h: 35 },
  { x: 890, y: 430, w: 56, h: 35 },
];

const HULL = 'M30,70 Q30,26 74,26 H1080 Q1130,26 1170,80 L1385,340 Q1402,400 1385,460 L1170,720 Q1130,774 1080,774 H74 Q30,774 30,730 Z';

export function ShipMap({
  stations,
  roomFlash,
  sabotage,
}: {
  stations: Record<string, StationPublic>;
  roomFlash: Record<RoomId, number>;
  sabotage: PublicSabotage | null;
}) {
  return (
    <svg className="tv-map" viewBox="0 0 1400 800" aria-label="Ship map">
      {/* engine nozzles */}
      <g fill="#262e4c" stroke="#03040a" strokeWidth="8" strokeLinejoin="round">
        <path d="M34,140 L4,160 V280 L34,300 Z" />
        <path d="M34,500 L4,520 V640 L34,660 Z" />
      </g>
      {/* hull: hard offset shadow, then body */}
      <path d={HULL} fill="#03040a" transform="translate(12 12)" />
      <path d={HULL} fill="#10152a" stroke="#03040a" strokeWidth="10" />
      <path d={HULL} fill="none" stroke="#1d2440" strokeWidth="6" transform="translate(700 400) scale(0.975) translate(-700 -400)" />
      {CORRIDORS.map((c, i) => (
        <rect key={i} x={c.x} y={c.y} width={c.w} height={c.h} fill="#1b2136" stroke="#03040a" strokeWidth="6" />
      ))}
      {/* re-fill corridor joints so outlines don't cross the walkway */}
      {CORRIDORS.map((c, i) => (
        <rect key={`f${i}`} x={c.x + 3} y={c.y + 3} width={c.w - 6} height={c.h - 6} fill="#1b2136" />
      ))}
      {ROOMS.map((r) => (
        <Room
          key={r}
          room={r}
          flash={roomFlash[r]}
          sabotaged={sabotage?.room === r}
          stations={STATIONS.filter((s) => s.room === r).map((s) => ({ id: s.id, online: stations[s.id]?.online ?? false }))}
        />
      ))}
    </svg>
  );
}

function Room({ room, flash, sabotaged, stations }: { room: RoomId; flash: number; sabotaged: boolean; stations: { id: string; online: boolean }[] }) {
  const L = MAP_LAYOUT[room];
  const [flashKey, setFlashKey] = useState(0);
  const prev = useRef(flash);
  useEffect(() => {
    if (flash > prev.current) setFlashKey((k) => k + 1);
    prev.current = flash;
  }, [flash]);
  const offline = stations.filter((s) => !s.online).length;
  return (
    <g className={`room ${sabotaged ? 'sabotaged' : ''}`}>
      <rect x={L.x + 10} y={L.y + 10} width={L.w} height={L.h} rx="22" fill="#03040a" />
      <rect className="room-floor" x={L.x} y={L.y} width={L.w} height={L.h} rx="22" stroke="#03040a" strokeWidth="8" />
      {flashKey > 0 && <rect key={flashKey} className="room-flash" x={L.x} y={L.y} width={L.w} height={L.h} rx="22" />}
      <text className="room-label" x={L.x + 20} y={L.y + 46}>
        {ROOM_NAMES[room].toUpperCase()}
      </text>
      <g transform={`translate(${L.x + L.w - 86} ${L.y + L.h - 92})`} opacity={0.9}>
        <RoomIcon room={room} size={70} color={sabotaged ? '#ffffff' : '#ffd23f'} />
      </g>
      {/* station health: one chunky dot per station */}
      {stations.map((s, i) => (
        <g key={s.id} transform={`translate(${L.x + 36 + i * 50} ${L.y + L.h - 40})`}>
          <circle r="18" fill={s.online ? '#2ee07a' : '#3a3f52'} stroke="#03040a" strokeWidth="6" />
          {s.online ? (
            <path d="M-8,0 L-2,7 L9,-7" fill="none" stroke="#03040a" strokeWidth="5" strokeLinecap="round" strokeLinejoin="round" />
          ) : (
            <path d="M-7,-7 L7,7 M7,-7 L-7,7" stroke="#ff3b30" strokeWidth="5" strokeLinecap="round" />
          )}
        </g>
      ))}
      {offline > 0 && (
        <text className="room-offline" x={L.x + 20} y={L.y + 84}>
          {offline === stations.length ? 'OFFLINE' : `${offline} OFFLINE`}
        </text>
      )}
      {flashKey > 0 && (
        <text key={`p${flashKey}`} className="room-plus" x={L.x + L.w / 2} y={L.y + L.h / 2 + 20} textAnchor="middle">
          TASK!
        </text>
      )}
      {sabotaged && (
        <text className="room-fix" x={L.x + L.w / 2} y={L.y + L.h / 2 + 4} textAnchor="middle">
          FIX HERE
        </text>
      )}
    </g>
  );
}
