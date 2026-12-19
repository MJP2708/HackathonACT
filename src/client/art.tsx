'use client';
// Original SVG art: capsule astronaut with round porthole helmet + antenna, and chunky room icons.
import { useId } from 'react';
import { PLAYER_COLORS, type RoomId } from '@/shared/constants';

const INK = '#03040a';

export function Crewmate({
  color,
  size = 100,
  dead = false,
  shadow = true,
  className,
  style,
}: {
  color: number;
  size?: number;
  dead?: boolean;
  shadow?: boolean;
  className?: string;
  style?: React.CSSProperties;
}) {
  const id = useId().replace(/:/g, '');
  const c = PLAYER_COLORS[color] ?? PLAYER_COLORS[0];
  const body = dead ? '#6b7080' : c.body;
  const shade = dead ? '#474b57' : c.shade;
  return (
    <svg viewBox="0 0 110 130" width={size} height={(size * 130) / 110} className={className} style={style} aria-hidden>
      <defs>
        <clipPath id={`b${id}`}>
          <rect x="18" y="20" width="66" height="86" rx="33" />
        </clipPath>
      </defs>
      {shadow && (
        <g transform="translate(7 7)" fill={INK}>
          <rect x="18" y="20" width="66" height="86" rx="33" />
          <rect x="25" y="94" width="20" height="24" rx="7" />
          <rect x="57" y="94" width="20" height="24" rx="7" />
        </g>
      )}
      {/* antenna */}
      <line x1="51" y1="22" x2="51" y2="8" stroke={INK} strokeWidth="6" strokeLinecap="round" />
      <circle cx="51" cy="8" r="6.5" fill={dead ? '#6b7080' : '#ffd23f'} stroke={INK} strokeWidth="4" />
      {/* legs */}
      <rect x="25" y="94" width="20" height="24" rx="7" fill={body} stroke={INK} strokeWidth="6" />
      <rect x="57" y="94" width="20" height="24" rx="7" fill={shade} stroke={INK} strokeWidth="6" />
      {/* body capsule with a flat shade band on the right */}
      <rect x="18" y="20" width="66" height="86" rx="33" fill={body} />
      <g clipPath={`url(#b${id})`}>
        <rect x="66" y="10" width="30" height="110" fill={shade} />
        <rect x="10" y="76" width="90" height="9" fill={shade} />
        <rect x="44" y="74" width="14" height="13" rx="3" fill="#ffd23f" stroke={INK} strokeWidth="3" />
      </g>
      <rect x="18" y="20" width="66" height="86" rx="33" fill="none" stroke={INK} strokeWidth="6" />
      {/* porthole helmet */}
      <circle cx="51" cy="50" r="21" fill={INK} />
      <circle cx="51" cy="50" r="16" fill={dead ? '#3a3e49' : '#9fe8ff'} />
      {dead ? (
        <g stroke="#e8e8e8" strokeWidth="4" strokeLinecap="round">
          <path d="M42 44 l7 7 M49 44 l-7 7 M54 44 l7 7 M61 44 l-7 7" />
        </g>
      ) : (
        <>
          <rect x="40" y="39" width="10" height="6" rx="3" fill="#ffffff" />
          <rect x="56" y="54" width="5" height="5" rx="2.5" fill="#ffffff" opacity="0.8" />
        </>
      )}
    </svg>
  );
}

/** Chunky single-colour room icons drawn on a 64x64 grid with thick strokes. */
export function RoomIcon({ room, size = 64, color = '#f4f1e8' }: { room: RoomId; size?: number; color?: string }) {
  const sw = 7;
  const common = { stroke: color, strokeWidth: sw, strokeLinecap: 'round' as const, strokeLinejoin: 'round' as const, fill: 'none' };
  let g: React.ReactNode;
  switch (room) {
    case 'electrical':
      g = <path d="M36 6 L14 36 H30 L26 58 L50 26 H34 Z" fill={color} stroke={INK} strokeWidth="4" strokeLinejoin="round" />;
      break;
    case 'medbay':
      g = <path d="M24 8 H40 V24 H56 V40 H40 V56 H24 V40 H8 V24 H24 Z" fill={color} stroke={INK} strokeWidth="4" strokeLinejoin="round" />;
      break;
    case 'communication':
      g = (
        <g {...common}>
          <path d="M12 30 A22 22 0 0 0 40 52" />
          <path d="M12 30 L40 52" />
          <path d="M26 41 L42 25" />
          <circle cx="45" cy="22" r="5" fill={color} />
          <path d="M22 54 H44" />
        </g>
      );
      break;
    case 'admin':
      g = (
        <g {...common}>
          <rect x="12" y="8" width="40" height="48" rx="6" />
          <path d="M32 44 V22 M22 31 L32 21 L42 31" />
        </g>
      );
      break;
    case 'engine':
      g = (
        <path
          d="M32 6 C40 18 50 24 50 38 C50 50 42 58 32 58 C22 58 14 50 14 38 C14 30 18 26 22 22 C22 30 26 34 30 34 C28 24 28 14 32 6 Z"
          fill={color}
          stroke={INK}
          strokeWidth="4"
          strokeLinejoin="round"
        />
      );
      break;
    case 'reactor':
      g = (
        <g>
          <path d="M32 6 L54 19 V45 L32 58 L10 45 V19 Z" fill="none" stroke={color} strokeWidth={sw} strokeLinejoin="round" />
          <circle cx="32" cy="32" r="9" fill={color} />
        </g>
      );
      break;
    case 'cafeteria':
      g = (
        <g>
          <ellipse cx="32" cy="44" rx="24" ry="10" fill={color} />
          <path d="M14 40 V30 A18 10 0 0 1 50 30 V40" fill="#ff3b30" stroke={color} strokeWidth="5" />
          <ellipse cx="32" cy="29" rx="18" ry="8" fill="#ff3b30" stroke={color} strokeWidth="5" />
        </g>
      );
      break;
  }
  return (
    <svg viewBox="0 0 64 64" width={size} height={size} aria-hidden>
      {g}
    </svg>
  );
}

/** Small chunky glyphs used in the UI. */
export function Glyph({ kind, size = 32, color = '#f4f1e8' }: { kind: 'check' | 'cross' | 'skull' | 'megaphone' | 'vote' | 'wifi-off'; size?: number; color?: string }) {
  const p = { stroke: color, strokeWidth: 8, strokeLinecap: 'round' as const, strokeLinejoin: 'round' as const, fill: 'none' };
  let g: React.ReactNode;
  switch (kind) {
    case 'check':
      g = <path d="M12 34 L26 48 L52 16" {...p} />;
      break;
    case 'cross':
      g = <path d="M16 16 L48 48 M48 16 L16 48" {...p} />;
      break;
    case 'skull':
      g = (
        <g>
          <path d="M32 6 C46 6 56 16 56 30 C56 38 52 42 48 44 V54 H16 V44 C12 42 8 38 8 30 C8 16 18 6 32 6 Z" fill={color} stroke={INK} strokeWidth="4" />
          <circle cx="22" cy="30" r="6" fill={INK} />
          <circle cx="42" cy="30" r="6" fill={INK} />
          <path d="M26 54 V46 M32 54 V46 M38 54 V46" stroke={INK} strokeWidth="4" />
        </g>
      );
      break;
    case 'megaphone':
      g = (
        <g>
          <path d="M8 26 H20 L48 10 V54 L20 38 H8 Z" fill={color} stroke={INK} strokeWidth="4" strokeLinejoin="round" />
          <path d="M18 38 L24 54" stroke={color} strokeWidth="8" strokeLinecap="round" />
        </g>
      );
      break;
    case 'vote':
      g = (
        <g>
          <rect x="8" y="20" width="48" height="36" rx="5" fill={color} stroke={INK} strokeWidth="4" />
          <path d="M20 26 H44" stroke={INK} strokeWidth="5" strokeLinecap="round" />
          <path d="M22 8 H42 V24 H22 Z" fill="#ffffff" stroke={INK} strokeWidth="4" />
        </g>
      );
      break;
    case 'wifi-off':
      g = (
        <g {...p}>
          <path d="M10 26 C22 14 42 14 54 26" />
          <path d="M20 36 C27 30 37 30 44 36" />
          <circle cx="32" cy="48" r="3" fill={color} />
          <path d="M12 10 L52 54" stroke="#ff3b30" />
        </g>
      );
      break;
  }
  return (
    <svg viewBox="0 0 64 64" width={size} height={size} aria-hidden>
      {g}
    </svg>
  );
}
