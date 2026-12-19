'use client';
import { useEffect, useState } from 'react';

const KEY = 'sm_admin_pin';

/** Asks for the admin PIN once per browser session; the server verifies it on connect. */
export function usePin(): [string | null, (pin: string | null) => void] {
  const [pin, setPin] = useState<string | null>(null);
  useEffect(() => {
    setPin(sessionStorage.getItem(KEY));
  }, []);
  const update = (p: string | null) => {
    if (p) sessionStorage.setItem(KEY, p);
    else sessionStorage.removeItem(KEY);
    setPin(p);
  };
  return [pin, update];
}

export function PinGate({ title, error, onPin }: { title: string; error?: string | null; onPin: (pin: string) => void }) {
  const [value, setValue] = useState('');
  return (
    <main style={{ minHeight: '100vh', display: 'grid', placeItems: 'center', padding: 20 }}>
      <form
        className="panel"
        style={{ width: 340, display: 'grid', gap: 14 }}
        onSubmit={(e) => {
          e.preventDefault();
          if (value) onPin(value);
        }}
      >
        <h2 style={{ fontSize: 24 }}>{title}</h2>
        <label className="muted">Admin PIN</label>
        <input type="password" inputMode="numeric" autoFocus value={value} onChange={(e) => setValue(e.target.value)} />
        {error && <div className="pill bad">{error === 'bad-pin' ? 'Wrong PIN' : error}</div>}
        <button className="btn yellow" type="submit">
          Enter
        </button>
      </form>
    </main>
  );
}
