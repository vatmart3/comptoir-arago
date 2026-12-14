'use client';
import { useEffect } from 'react';
import { vibrate } from '@/lib/format';
import { cx } from './ui';

/** Pavé de PIN à 4 chiffres, utilisable d'une main, aussi au clavier. */
export function PinPad({ value, onChange, onComplete, disabled, error }: {
  value: string; onChange: (v: string) => void; onComplete?: (v: string) => void; disabled?: boolean; error?: boolean;
}) {
  const press = (d: string) => {
    if (disabled) return;
    vibrate(8);
    if (d === '⌫') return onChange(value.slice(0, -1));
    if (value.length >= 4) return;
    const next = value + d;
    onChange(next);
    if (next.length === 4) onComplete?.(next);
  };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (/^[0-9]$/.test(e.key)) press(e.key);
      else if (e.key === 'Backspace') press('⌫');
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });
  return (
    <div className="flex flex-col items-center gap-5">
      <div className={cx('flex gap-3', error && 'animate-[bump_300ms]')} aria-label={`${value.length} chiffres saisis sur 4`}>
        {[0, 1, 2, 3].map((i) => (
          <span key={i} className={cx('size-4 rounded-full transition', i < value.length ? 'bg-board scale-110' : 'bg-white/20', error && 'bg-ko')} />
        ))}
      </div>
      <div className="grid grid-cols-3 gap-3">
        {['1', '2', '3', '4', '5', '6', '7', '8', '9', '', '0', '⌫'].map((d, i) =>
          d === '' ? <span key={i} /> : (
            <button
              key={i}
              type="button"
              disabled={disabled}
              onClick={() => press(d)}
              aria-label={d === '⌫' ? 'Effacer' : d}
              className="size-20 rounded-2xl bg-white/8 font-display text-4xl font-bold text-chalk ring-1 ring-white/10 transition active:scale-95 active:bg-board active:text-night disabled:opacity-40"
            >
              {d}
            </button>
          ),
        )}
      </div>
    </div>
  );
}
