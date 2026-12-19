'use client';
// Web Audio engine with a preloaded manifest. Every sound has an original synthesized
// placeholder generated sample-by-sample here (zero asset files); set "file" in
// public/sounds/manifest.json to swap in a real recording.

export type SoundId =
  | 'hum'
  | 'taskComplete'
  | 'progressTick'
  | 'siren'
  | 'meetingStinger'
  | 'voteCast'
  | 'voteReveal'
  | 'ejectWhoosh'
  | 'victory'
  | 'defeat'
  | 'click';

interface ManifestEntry {
  id: SoundId;
  file: string | null;
  volume: number;
  loop: boolean;
}

const SR = 44100;
const TAU = Math.PI * 2;

// ---------- tiny synthesis toolkit ----------

type Gen = (t: number, i: number) => number;

function render(seconds: number, gen: Gen): Float32Array {
  const n = Math.floor(seconds * SR);
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) out[i] = gen(i / SR, i);
  return out;
}

/** Deterministic white noise. */
function noiseBuffer(n: number, seed = 1): Float32Array {
  const out = new Float32Array(n);
  let s = seed;
  for (let i = 0; i < n; i++) {
    s = (s * 1664525 + 1013904223) >>> 0;
    out[i] = (s / 4294967296) * 2 - 1;
  }
  return out;
}

/** One-pole low-pass, run twice over a circular buffer so it loops seamlessly. */
function lowpassLoop(x: Float32Array, cutoff: number): Float32Array {
  const a = 1 - Math.exp((-TAU * cutoff) / SR);
  const y = new Float32Array(x.length);
  let z = 0;
  for (let pass = 0; pass < 2; pass++) for (let i = 0; i < x.length; i++) y[i] = z += a * (x[i] - z);
  return y;
}

function lowpass(x: Float32Array, cutoff: number | ((i: number) => number)): Float32Array {
  const y = new Float32Array(x.length);
  let z = 0;
  for (let i = 0; i < x.length; i++) {
    const c = typeof cutoff === 'number' ? cutoff : cutoff(i);
    const a = 1 - Math.exp((-TAU * c) / SR);
    y[i] = z += a * (x[i] - z);
  }
  return y;
}

const env = (t: number, attack: number, decay: number) => (t < 0 ? 0 : t < attack ? t / attack : Math.exp(-(t - attack) / decay));
const square = (ph: number) => (Math.sin(ph) >= 0 ? 1 : -1) * 0.6 + Math.sin(ph) * 0.4; // softened square
const saw = (ph: number) => Math.sin(ph) + Math.sin(2 * ph) / 2 + Math.sin(3 * ph) / 3 + Math.sin(4 * ph) / 4 + Math.sin(5 * ph) / 5;
const note = (n: number) => 440 * 2 ** ((n - 69) / 12); // MIDI -> Hz

function mix(...parts: Float32Array[]): Float32Array {
  const n = Math.max(...parts.map((p) => p.length));
  const out = new Float32Array(n);
  for (const p of parts) for (let i = 0; i < p.length; i++) out[i] += p[i];
  return out;
}

function normalize(x: Float32Array, peak = 0.9): Float32Array {
  let m = 0;
  for (const v of x) m = Math.max(m, Math.abs(v));
  if (m > 0) for (let i = 0; i < x.length; i++) x[i] = (x[i] / m) * peak;
  return x;
}

/** A pitched blip with its own envelope, placed at `at` seconds. */
function tone(at: number, dur: number, freq: number | ((t: number) => number), shape: (ph: number) => number, attack = 0.005, decay = 0.12) {
  const total = at + dur;
  let ph = 0;
  return render(total, (t) => {
    if (t < at) return 0;
    const lt = t - at;
    const f = typeof freq === 'number' ? freq : freq(lt);
    ph += (TAU * f) / SR;
    return shape(ph) * env(lt, attack, decay);
  });
}

// ---------- the placeholder sounds ----------

const SYNTHS: Record<SoundId, () => Float32Array> = {
  // Low engine-room drone: 55/110 Hz with circularly-filtered noise. 4 s, loops seamlessly.
  hum: () => {
    const len = 4;
    const n = noiseBuffer(len * SR, 7);
    const rumble = lowpassLoop(n, 180);
    return normalize(
      render(len, (t, i) => {
        const am = 0.85 + 0.15 * Math.sin((TAU * t) / 2); // 0.5 Hz, 2 full cycles per loop
        return (0.5 * Math.sin(TAU * 55 * t) + 0.25 * Math.sin(TAU * 110 * t) + 0.08 * Math.sin(TAU * 165 * t) + 2.5 * rumble[i]) * am;
      }),
      0.6,
    );
  },
  // Chunky "thunk" + bright rising arpeggio.
  taskComplete: () =>
    normalize(
      mix(
        tone(0, 0.18, (t) => 160 - 300 * t, Math.sin, 0.002, 0.05),
        ...[72, 76, 79, 84].map((m, k) => tone(0.06 + k * 0.07, 0.35, note(m), square, 0.004, 0.09)),
      ),
    ),
  progressTick: () => normalize(mix(tone(0, 0.08, 1320, (p) => Math.sin(p) * 0.7 + square(p) * 0.3, 0.001, 0.025), tone(0, 0.08, 90, Math.sin, 0.001, 0.03))),
  // Two-tone wailing siren: frequency is a full sine cycle per loop, so phase wraps cleanly.
  siren: () => {
    const len = 1.6;
    let ph = 0;
    return normalize(
      render(len, (t) => {
        const f = 750 + 170 * Math.sin((TAU * t) / len);
        ph += (TAU * f) / SR;
        return saw(ph) * 0.5;
      }),
      0.7,
    );
  },
  // Dramatic hit: low saw chord with a closing filter, noise crash, then a second hit.
  meetingStinger: () => {
    const hit = (at: number, root: number) => {
      const chord = mix(...[root, root * 1.5, root * 2, root * 3].map((f) => tone(at, 1.6, f, saw, 0.01, 0.55)));
      return lowpass(chord, (i) => 300 + 4000 * Math.exp(-(i / SR - at) * 3) * (i / SR >= at ? 1 : 0));
    };
    const crash = noiseBuffer(1.2 * SR, 3).map((v, i) => v * env(i / SR, 0.002, 0.25) * 0.6);
    return normalize(mix(hit(0, 98), crash, hit(0.42, 73.4)));
  },
  voteCast: () => {
    const n = noiseBuffer(0.12 * SR, 11).map((v, i) => v * env(i / SR, 0.001, 0.02));
    return normalize(mix(lowpass(n, 2500), tone(0, 0.15, (t) => 180 - 400 * t, Math.sin, 0.001, 0.05)));
  },
  voteReveal: () => normalize(mix(tone(0, 0.22, (t) => 420 + 2200 * t, (p) => Math.sin(p) * 0.6 + square(p) * 0.4, 0.003, 0.06), tone(0.09, 0.14, 1050, Math.sin, 0.001, 0.04))),
  // Long filtered-noise sweep with a falling tone, like something rushing past.
  ejectWhoosh: () => {
    const len = 2.8;
    const n = noiseBuffer(len * SR, 5);
    const swept = lowpass(n, (i) => {
      const t = i / SR;
      return 200 + 3800 * Math.sin((Math.PI * t) / len) ** 2;
    });
    const shape = render(len, (t) => Math.sin((Math.PI * t) / len) ** 1.5);
    const body = swept.map((v, i) => v * shape[i] * 3);
    return normalize(mix(body, tone(0, len, (t) => 300 * Math.exp(-t * 0.8), Math.sin, 0.3, 1.2)));
  },
  victory: () =>
    normalize(
      mix(
        ...[60, 64, 67].map((m, k) => tone(k * 0.14, 0.3, note(m), square, 0.005, 0.12)),
        ...[72, 76, 79, 84].map((m) => tone(0.45, 1.6, note(m), (p) => Math.sin(p) * 0.5 + square(p) * 0.5, 0.02, 0.6)),
      ),
    ),
  defeat: () =>
    normalize(
      mix(
        ...[67, 63, 60].map((m, k) => tone(k * 0.32, 0.5, note(m), square, 0.01, 0.25)),
        tone(0.96, 1.6, note(43), saw, 0.05, 0.7),
        tone(0.96, 1.6, note(46), saw, 0.05, 0.7),
      ),
    ),
  click: () => normalize(tone(0, 0.03, 2000, Math.sin, 0.0005, 0.006), 0.7),
};

// ---------- engine ----------

class SoundEngine {
  private ctx: AudioContext | null = null;
  private master: GainNode | null = null;
  private manifest = new Map<SoundId, ManifestEntry>();
  private buffers = new Map<SoundId, AudioBuffer>();
  private loops = new Map<SoundId, { src: AudioBufferSourceNode; gain: GainNode }>();
  private volume = 0.8;
  private muted = false;
  private ready: Promise<void> | null = null;

  get unlocked() {
    return this.ctx?.state === 'running';
  }

  /** Must be called from a user gesture (the "Click to start" gate). */
  async unlock() {
    if (!this.ctx) {
      const Ctx = window.AudioContext ?? (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      this.ctx = new Ctx();
      this.master = this.ctx.createGain();
      this.master.connect(this.ctx.destination);
      this.applyMaster();
    }
    await this.ctx.resume();
    await this.load();
  }

  private load() {
    if (this.ready) return this.ready;
    this.ready = (async () => {
      let entries: ManifestEntry[] = [];
      try {
        const res = await fetch('/sounds/manifest.json', { cache: 'no-store' });
        entries = ((await res.json()) as { sounds: ManifestEntry[] }).sounds;
      } catch {
        entries = (Object.keys(SYNTHS) as SoundId[]).map((id) => ({ id, file: null, volume: 0.7, loop: id === 'hum' || id === 'siren' }));
      }
      await Promise.all(
        entries.map(async (e) => {
          this.manifest.set(e.id, e);
          this.buffers.set(e.id, await this.decode(e));
        }),
      );
    })();
    return this.ready;
  }

  private async decode(e: ManifestEntry): Promise<AudioBuffer> {
    const ctx = this.ctx!;
    if (e.file) {
      try {
        const data = await fetch(`/sounds/${e.file}`).then((r) => {
          if (!r.ok) throw new Error(String(r.status));
          return r.arrayBuffer();
        });
        return await ctx.decodeAudioData(data);
      } catch (err) {
        console.warn(`[audio] could not load ${e.file}, using synth for ${e.id}`, err);
      }
    }
    const synth = SYNTHS[e.id];
    const samples = synth ? synth() : new Float32Array(1);
    const buf = ctx.createBuffer(1, samples.length, SR);
    buf.copyToChannel(samples as Float32Array<ArrayBuffer>, 0);
    return buf;
  }

  private applyMaster() {
    if (this.master && this.ctx) this.master.gain.setTargetAtTime(this.muted ? 0 : this.volume, this.ctx.currentTime, 0.05);
  }

  setMaster(volume: number, muted: boolean) {
    this.volume = volume;
    this.muted = muted;
    this.applyMaster();
  }

  play(id: SoundId, opts: { rate?: number; volume?: number } = {}) {
    const ctx = this.ctx;
    const buf = this.buffers.get(id);
    if (!ctx || !buf || !this.master || ctx.state !== 'running') return;
    const src = ctx.createBufferSource();
    src.buffer = buf;
    src.playbackRate.value = opts.rate ?? 1;
    const g = ctx.createGain();
    g.gain.value = (this.manifest.get(id)?.volume ?? 0.7) * (opts.volume ?? 1);
    src.connect(g).connect(this.master);
    src.start();
  }

  loop(id: SoundId, on: boolean) {
    const ctx = this.ctx;
    const existing = this.loops.get(id);
    if (!on) {
      if (existing && ctx) {
        existing.gain.gain.setTargetAtTime(0, ctx.currentTime, 0.08);
        existing.src.stop(ctx.currentTime + 0.5);
        this.loops.delete(id);
      }
      return;
    }
    if (existing || !ctx || !this.master || ctx.state !== 'running') return;
    const buf = this.buffers.get(id);
    if (!buf) return;
    const src = ctx.createBufferSource();
    src.buffer = buf;
    src.loop = true;
    const g = ctx.createGain();
    g.gain.value = 0;
    g.gain.setTargetAtTime(this.manifest.get(id)?.volume ?? 0.5, ctx.currentTime, 0.15);
    src.connect(g).connect(this.master);
    src.start();
    this.loops.set(id, { src, gain: g });
  }

  stopAllLoops() {
    for (const id of [...this.loops.keys()]) this.loop(id, false);
  }
}

export const sound = typeof window !== 'undefined' ? new SoundEngine() : (null as unknown as SoundEngine);
