import os from 'node:os';

/** Best-guess LAN IPv4 for join links (prefers 192.168.x / 10.x on Wi-Fi/Ethernet). */
export function lanIp(): string {
  const candidates: string[] = [];
  for (const [name, addrs] of Object.entries(os.networkInterfaces())) {
    for (const a of addrs ?? []) {
      if (a.family !== 'IPv4' || a.internal) continue;
      if (/^(docker|br-|veth|virbr|vmnet|tailscale|utun|zt)/.test(name)) continue;
      candidates.push(a.address);
    }
  }
  const score = (ip: string) => (ip.startsWith('192.168.') ? 0 : ip.startsWith('10.') ? 1 : ip.startsWith('172.') ? 2 : 3);
  candidates.sort((a, b) => score(a) - score(b));
  return candidates[0] ?? '127.0.0.1';
}

export function allLanIps(): string[] {
  const out: string[] = [];
  for (const addrs of Object.values(os.networkInterfaces())) for (const a of addrs ?? []) if (a.family === 'IPv4' && !a.internal) out.push(a.address);
  return out;
}
