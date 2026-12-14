'use client';
import { useEffect, useId, useRef, useState } from 'react';
import { cx } from '../ui';

/** Fenêtre modale claire du bureau (plein écran en bas sur téléphone). */
export function Modal({ open, onClose, title, children, wide, footer }: {
  open: boolean; onClose: () => void; title: string; children: React.ReactNode; wide?: boolean; footer?: React.ReactNode;
}) {
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);
  if (!open) return null;
  return (
    <div className="no-print fixed inset-0 z-50 flex items-end justify-center sm:items-center sm:p-4" role="dialog" aria-modal aria-label={title}>
      <button className="absolute inset-0 bg-night/55" onClick={onClose} aria-label="Fermer la fenêtre" tabIndex={-1} />
      <div className={cx('anim-sheet relative flex max-h-[94dvh] w-full flex-col rounded-t-3xl bg-white text-night shadow-2xl sm:rounded-3xl', wide ? 'sm:max-w-3xl' : 'sm:max-w-lg')}>
        <div className="flex items-center justify-between gap-3 border-b border-mist px-5 py-4">
          <h2 className="font-display text-3xl font-bold leading-none">{title}</h2>
          <button onClick={onClose} className="h-9 rounded-lg px-3 text-sm text-steel ring-1 ring-mist hover:text-night">Fermer</button>
        </div>
        <div className="min-h-0 flex-1 overflow-auto px-5 py-4">{children}</div>
        {footer ? <div className="flex flex-wrap justify-end gap-2 border-t border-mist px-5 py-3">{footer}</div> : null}
      </div>
    </div>
  );
}

/** Section du bureau : titre + contenu, sans boîte superflue. */
export function Section({ title, aside, children, className }: { title: string; aside?: React.ReactNode; children: React.ReactNode; className?: string }) {
  return (
    <section className={cx('mb-10', className)}>
      <div className="mb-3 flex flex-wrap items-baseline justify-between gap-3 border-b-2 border-night pb-2">
        <h2 className="font-display text-2xl font-bold leading-none">{title}</h2>
        {aside ? <div className="text-sm text-steel">{aside}</div> : null}
      </div>
      {children}
    </section>
  );
}

export function Panel({ children, className }: { children: React.ReactNode; className?: string }) {
  return <div className={cx('rounded-2xl bg-white p-4 ring-1 ring-mist', className)}>{children}</div>;
}

/** Chiffre clé : libellé, valeur, comparaison facultative. */
export function Stat({ label, value, delta, deltaGood = 'up', hint, className }: {
  label: string; value: React.ReactNode; delta?: number | null; deltaGood?: 'up' | 'down'; hint?: React.ReactNode; className?: string;
}) {
  const good = delta == null ? null : deltaGood === 'up' ? delta >= 0 : delta <= 0;
  return (
    <div className={cx('min-w-0', className)}>
      <p className="text-sm text-steel">{label}</p>
      <p className="font-display text-4xl font-bold leading-tight">{value}</p>
      {delta != null && Number.isFinite(delta) ? (
        <p className={cx('text-sm font-semibold', good ? 'text-[#13824a]' : 'text-[#c4291b]')}>
          {delta >= 0 ? '▲' : '▼'} {Math.abs(Math.round(delta))} % <span className="font-normal text-steel">vs moyenne</span>
        </p>
      ) : hint ? <p className="text-sm text-steel">{hint}</p> : null}
    </div>
  );
}

export function Badge({ tone = 'neutral', children }: { tone?: 'neutral' | 'ok' | 'warn' | 'ko' | 'live'; children: React.ReactNode }) {
  return (
    <span className={cx('inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-xs font-semibold',
      tone === 'neutral' && 'bg-mist text-night',
      tone === 'ok' && 'bg-[#d8f6e6] text-[#0f6b3c]',
      tone === 'warn' && 'bg-[#ffe9cc] text-[#8a4b00]',
      tone === 'ko' && 'bg-[#ffe0dc] text-[#a3241a]',
      tone === 'live' && 'bg-ko text-white')}>
      {tone === 'live' ? <span className="anim-pulse size-1.5 rounded-full bg-white" aria-hidden /> : null}
      {children}
    </span>
  );
}

export function Notice({ tone = 'info', children }: { tone?: 'info' | 'warn' | 'ko' | 'ok'; children: React.ReactNode }) {
  return (
    <div role={tone === 'ko' ? 'alert' : 'status'} className={cx('rounded-xl px-4 py-3 text-sm',
      tone === 'info' && 'bg-mist/70 text-night',
      tone === 'warn' && 'bg-[#fff1dc] text-[#6e3c00]',
      tone === 'ko' && 'bg-[#ffe3df] text-[#8f1f16]',
      tone === 'ok' && 'bg-[#dcf7e9] text-[#0d5c34]')}>{children}</div>
  );
}

/** Nombre qui « roule » jusqu'à sa valeur (compteur de fin de soirée). */
export function RollingNumber({ value, format, duration = 1400, className }: {
  value: number; format: (n: number) => string; duration?: number; className?: string;
}) {
  const [shown, setShown] = useState(0);
  const from = useRef(0);
  useEffect(() => {
    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const start = performance.now();
    const a = from.current;
    let raf = 0;
    const tick = (t: number) => {
      const k = reduce ? 1 : Math.min(1, (t - start) / duration);
      const e = 1 - Math.pow(1 - k, 3);
      const v = a + (value - a) * e;
      setShown(v);
      if (k < 1) raf = requestAnimationFrame(tick);
      else from.current = value;
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [value, duration]);
  return <span className={className} aria-label={format(value)}>{format(shown)}</span>;
}

/** Histogramme en colonnes, une série, avec info-bulle au survol et au clavier. */
export function ColumnChart({ data, height = 180, format, highlight, ariaLabel }: {
  data: { label: string; value: number; sub?: string }[]; height?: number; format: (n: number) => string;
  highlight?: number; ariaLabel: string;
}) {
  const [hover, setHover] = useState<number | null>(null);
  const id = useId();
  const max = Math.max(1, ...data.map((d) => d.value));
  const nice = niceMax(max);
  // pas de graduation intermédiaire « 2,5 tickets »
  const ticks = Number.isInteger(nice / 2) || nice >= 100 ? [0, nice / 2, nice] : [0, nice];
  const peak = data.reduce((b, d, i) => (d.value > (data[b]?.value ?? -1) ? i : b), 0);
  const W = 100 / Math.max(1, data.length);
  return (
    <figure className="relative" aria-label={ariaLabel}>
      <div className="relative ml-12" style={{ height }}>
        {ticks.map((t) => (
          <div key={t} className="absolute inset-x-0 border-t border-mist" style={{ bottom: `${(t / nice) * 100}%` }}>
            <span className="absolute -left-12 -translate-y-1/2 text-xs tabular-nums text-steel">{format(t)}</span>
          </div>
        ))}
        <div className="absolute inset-0 flex items-end">
          {data.map((d, i) => {
            const h = (d.value / nice) * 100;
            const active = hover === i;
            return (
              <button key={i} type="button"
                onMouseEnter={() => setHover(i)} onMouseLeave={() => setHover(null)}
                onFocus={() => setHover(i)} onBlur={() => setHover(null)}
                aria-describedby={active ? id : undefined}
                aria-label={`${d.label} : ${format(d.value)}${d.sub ? `, ${d.sub}` : ''}`}
                className="group relative flex h-full items-end justify-center outline-none"
                style={{ width: `${W}%` }}>
                <span className={cx('anim-grow block w-full max-w-6 rounded-t-[4px] transition-opacity', i === highlight ? 'bg-board' : 'bg-club', hover !== null && !active && 'opacity-45')}
                  style={{ height: `${h}%`, marginInline: 1, animationDelay: `${i * 25}ms` }} />
                {i === peak && d.value > 0 ? (
                  <span className="pointer-events-none absolute -translate-y-1 text-xs font-semibold tabular-nums text-night" style={{ bottom: `${h}%` }}>{format(d.value)}</span>
                ) : null}
              </button>
            );
          })}
        </div>
        {hover !== null ? (
          <div id={id} role="tooltip" className="pointer-events-none absolute z-10 -translate-x-1/2 rounded-lg bg-night px-3 py-2 text-sm text-chalk shadow-lg"
            style={{ left: `${(hover + 0.5) * W}%`, bottom: `calc(${(data[hover].value / nice) * 100}% + 12px)` }}>
            <p className="font-semibold">{data[hover].label}</p>
            <p className="tabular-nums">{format(data[hover].value)}</p>
            {data[hover].sub ? <p className="text-chalk/70">{data[hover].sub}</p> : null}
          </div>
        ) : null}
      </div>
      <div className="ml-12 mt-1 flex text-xs text-steel">
        {data.map((d, i) => (
          <span key={i} className="text-center tabular-nums" style={{ width: `${W}%` }}>
            {i % Math.ceil(data.length / 8) === 0 ? d.label : ''}
          </span>
        ))}
      </div>
    </figure>
  );
}

function niceMax(v: number) {
  const p = Math.pow(10, Math.floor(Math.log10(v)));
  for (const m of [1, 2, 2.5, 5, 10]) if (m * p >= v) return m * p;
  return 10 * p;
}

/** Pastille d'écart : vert si nul, orange si petit, rouge sinon. */
export function DiffValue({ value, format, tolerance = 1 }: { value: number | null | undefined; format: (n: number) => string; tolerance?: number }) {
  if (value == null) return <span className="text-steel">—</span>;
  const v = Number(value);
  const tone = Math.abs(v) < 0.005 ? 'ok' : Math.abs(v) <= tolerance ? 'warn' : 'ko';
  return (
    <span className={cx('font-semibold tabular-nums', tone === 'ok' && 'text-[#13824a]', tone === 'warn' && 'text-[#a85a00]', tone === 'ko' && 'text-[#c4291b]')}>
      {v > 0 ? '+' : ''}{format(v)}
    </span>
  );
}

/** Heure courante rafraîchie régulièrement (pour « il y a 3 min »). */
export function useNow(intervalMs = 30000) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), intervalMs);
    return () => clearInterval(t);
  }, [intervalMs]);
  return now;
}
