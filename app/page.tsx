import Link from 'next/link';
import { Crewmate } from '@/client/art';

const LINKS = [
  { href: '/tv', title: 'TV', desc: 'The big screen. No input.' },
  { href: '/play', title: 'Play', desc: 'Phone page for each player.' },
  { href: '/admin', title: 'Admin', desc: 'Game master controls (PIN).' },
  { href: '/sim', title: 'Simulator', desc: 'Fake every ESP32 station.' },
];

export default function Home() {
  return (
    <main style={{ maxWidth: 760, margin: '0 auto', padding: '48px 20px' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 20, marginBottom: 32 }}>
        <Crewmate color={0} size={90} />
        <h1 style={{ fontSize: 44, color: 'var(--yellow)', textShadow: '4px 4px 0 var(--ink)' }}>Space Mission</h1>
      </div>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))', gap: 16 }}>
        {LINKS.map((l) => (
          <Link key={l.href} href={l.href} className="panel" style={{ textDecoration: 'none', color: 'inherit' }}>
            <h2>{l.title}</h2>
            <p className="muted" style={{ margin: 0 }}>
              {l.desc}
            </p>
          </Link>
        ))}
      </div>
    </main>
  );
}
