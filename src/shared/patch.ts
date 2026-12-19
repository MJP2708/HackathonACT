// Minimal structural diff/apply for JSON views. Objects diff per key, arrays and primitives
// are replaced wholesale (our arrays are small: <= 12 players).
import type { PatchOp } from './views';

type Json = null | boolean | number | string | Json[] | { [k: string]: Json };

function isObj(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

export function deepEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (Array.isArray(a)) {
    if (!Array.isArray(b) || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) if (!deepEqual(a[i], b[i])) return false;
    return true;
  }
  if (isObj(a)) {
    if (!isObj(b)) return false;
    const ka = Object.keys(a);
    if (ka.length !== Object.keys(b).length) return false;
    for (const k of ka) if (!(k in b) || !deepEqual(a[k], b[k])) return false;
    return true;
  }
  return false;
}

export function diff(a: unknown, b: unknown, path: (string | number)[] = [], ops: PatchOp[] = []): PatchOp[] {
  if (a === b) return ops;
  if (isObj(a) && isObj(b)) {
    for (const k of Object.keys(b)) {
      if (!(k in a)) ops.push({ p: [...path, k], v: b[k] });
      else diff(a[k], b[k], [...path, k], ops);
    }
    for (const k of Object.keys(a)) if (!(k in b)) ops.push({ p: [...path, k], x: 1 });
    return ops;
  }
  if (deepEqual(a, b)) return ops;
  ops.push({ p: path, v: b });
  return ops;
}

/** Immutable apply with structural sharing (unchanged subtrees keep identity, good for React). */
export function applyPatch<T>(view: T, ops: PatchOp[]): T {
  let root = view as unknown as Json;
  for (const op of ops) root = applyOne(root, op, 0) as Json;
  return root as unknown as T;
}

function applyOne(node: unknown, op: PatchOp, i: number): unknown {
  if (i === op.p.length) return op.v;
  const key = op.p[i];
  const base = (Array.isArray(node) ? [...node] : isObj(node) ? { ...node } : {}) as Record<string | number, unknown>;
  if (i === op.p.length - 1 && op.x) {
    delete base[key];
    return base;
  }
  base[key] = applyOne(base[key], op, i + 1);
  return base;
}

/** Strip undefined so views are pure JSON and diff cleanly. */
export function toJson<T>(v: T): T {
  return JSON.parse(JSON.stringify(v)) as T;
}
