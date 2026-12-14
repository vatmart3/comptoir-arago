'use client';
import { useEffect, useMemo, useRef, useState } from 'react';
import { board, eur, qty as fmtQty, vibrate } from '@/lib/format';
import type { SaleItem, StockItem } from '@/lib/types';
import { BigChoice, Sheet } from './Sheet';
import { cx } from '../ui';

// ------------------------------------------------------------------ Paiement
export function PaySheet({ method, total, shortcuts, onClose, onConfirm }: {
  method: 'especes' | 'cb' | null; total: number; shortcuts: number[]; onClose: () => void;
  onConfirm: (cashGiven?: number) => void;
}) {
  const [cents, setCents] = useState<number | null>(null);
  useEffect(() => { setCents(null); }, [method, total]);
  const given = cents === null ? null : cents / 100;
  const change = given === null ? null : Math.round((given - total) * 100) / 100;
  const key = (d: string) => {
    vibrate(6);
    setCents((c) => {
      const cur = c ?? 0;
      if (d === '⌫') return Math.floor(cur / 10) || null;
      if (d === '00') return Math.min(cur * 100, 99999);
      return Math.min(cur * 10 + Number(d), 99999);
    });
  };
  const notes = useMemo(() => shortcuts.filter((n) => n >= total).slice(0, 4), [shortcuts, total]);

  return (
    <Sheet open={method !== null} onClose={onClose} title={method === 'cb' ? 'Paiement CB' : 'Espèces'}>
      {method === 'cb' ? (
        <div className="flex flex-col gap-5">
          <p className="text-chalk/80">Encaissez ce montant sur le terminal de paiement, puis validez quand le ticket CB est accepté.</p>
          <p className="scoreboard text-center text-7xl text-board">{board(total)} €</p>
          <BigChoice tone="ok" onClick={() => onConfirm()} className="min-h-20 text-3xl">Paiement CB accepté</BigChoice>
        </div>
      ) : (
        <div className="flex flex-col gap-4">
          <div className="grid grid-cols-2 gap-3 rounded-2xl bg-night p-4">
            <div>
              <p className="text-sm text-steel">À payer</p>
              <p className="scoreboard text-4xl">{board(total)}</p>
            </div>
            <div className="text-right">
              <p className="text-sm text-steel">Donné</p>
              <p className="scoreboard text-4xl">{given === null ? '—' : board(given)}</p>
            </div>
            <div className="col-span-2 border-t border-white/10 pt-3 text-center">
              <p className="text-sm text-steel">À rendre</p>
              <p className={cx('scoreboard text-7xl', change === null ? 'text-chalk/30' : change < 0 ? 'text-ko' : 'text-ok')}>
                {change === null ? '—' : change < 0 ? `manque ${board(-change)}` : board(change)}
              </p>
            </div>
          </div>
          <div className="grid grid-cols-4 gap-2">
            <button onClick={() => setCents(Math.round(total * 100))} className="h-14 rounded-xl bg-white/10 font-semibold">Compte juste</button>
            {notes.map((n) => (
              <button key={n} onClick={() => { vibrate(6); setCents(n * 100); }} className="h-14 rounded-xl bg-board/90 font-display text-2xl font-extrabold text-night">
                {n} €
              </button>
            ))}
          </div>
          <div className="grid grid-cols-3 gap-2">
            {['1', '2', '3', '4', '5', '6', '7', '8', '9', '00', '0', '⌫'].map((d) => (
              <button key={d} onClick={() => key(d)} aria-label={d === '⌫' ? 'Effacer' : d}
                className="h-14 rounded-xl bg-white/8 font-display text-3xl font-bold active:bg-white/20">{d}</button>
            ))}
          </div>
          <BigChoice tone="ok" disabled={change !== null && change < 0} onClick={() => onConfirm(given ?? total)} className="min-h-20 text-3xl">
            {given === null ? 'Valider (compte juste)' : 'Valider'}
          </BigChoice>
        </div>
      )}
    </Sheet>
  );
}

// ------------------------------------------------------------------ Confirmation « payé »
export function PaidOverlay({ data, onDone }: { data: { total: number; change?: number | null; label: string } | null; onDone: () => void }) {
  const done = useRef(onDone);
  useEffect(() => { done.current = onDone; });
  useEffect(() => {
    if (!data) return;
    vibrate([30, 40, 80]);
    const t = setTimeout(() => done.current(), data.change ? 2600 : 1300);
    return () => clearTimeout(t);
  }, [data]);
  if (!data) return null;
  return (
    <button onClick={onDone} className="anim-sweep fixed inset-0 z-[60] flex flex-col items-center justify-center gap-4 bg-ok text-night" aria-live="assertive">
      <span className="anim-stamp rounded-2xl border-[6px] border-night px-6 py-1 font-display text-7xl font-extrabold tracking-wide">{data.label}</span>
      <span className="scoreboard text-6xl">{board(data.total)} €</span>
      {data.change ? <span className="font-display text-4xl font-bold">Rendre {board(data.change)} €</span> : null}
      <span className="mt-6 text-sm font-semibold opacity-70">Toucher pour continuer</span>
    </button>
  );
}

// ------------------------------------------------------------------ Quantité (appui long)
export function QtyPicker({ item, onClose, onPick }: { item: SaleItem | null; onClose: () => void; onPick: (q: number) => void }) {
  return (
    <Sheet open={Boolean(item)} onClose={onClose} title={item ? `${item.emoji ?? ''} ${item.short_name ?? item.name}` : ''}>
      <p className="mb-3 text-steel">Combien ?</p>
      <div className="grid grid-cols-4 gap-2">
        {[1, 2, 3, 4, 5, 6, 8, 10, 12, 15, 20, 24].map((n) => (
          <BigChoice key={n} onClick={() => onPick(n)}>{n}</BigChoice>
        ))}
      </div>
    </Sheet>
  );
}

// ------------------------------------------------------------------ Vente forcée (stock à zéro)
export function ForceDialog({ item, onClose, onForce }: { item: SaleItem | null; onClose: () => void; onForce: () => void }) {
  return (
    <Sheet open={Boolean(item)} onClose={onClose} title="Épuisé selon l'appli">
      <p className="mb-5 text-chalk/80">
        Le stock de <strong>{item?.name}</strong> est à zéro sur ce comptoir. S&apos;il en reste vraiment, vendez quand même : l&apos;écart sera vu à la clôture.
      </p>
      <div className="grid grid-cols-2 gap-3">
        <BigChoice onClick={onClose}>Annuler</BigChoice>
        <BigChoice tone="accent" onClick={onForce}>Vendre quand même</BigChoice>
      </div>
    </Sheet>
  );
}

// ------------------------------------------------------------------ Annulation du dernier ticket
const CANCEL_REASONS = ['Erreur de saisie', 'Client a changé d\'avis', 'Paiement refusé', 'Ticket en double'];
export function CancelDialog({ open, total, secondsLeft, onClose, onCancel }: {
  open: boolean; total: number; secondsLeft: number; onClose: () => void; onCancel: (reason: string) => void;
}) {
  const [other, setOther] = useState('');
  return (
    <Sheet open={open} onClose={onClose} title="Annuler le dernier ticket">
      <p className="mb-4 text-chalk/80">
        Ticket de <strong className="scoreboard text-2xl text-board">{board(total)} €</strong>, encore {secondsLeft} s pour l&apos;annuler. Pourquoi ?
      </p>
      <div className="grid gap-2">
        {CANCEL_REASONS.map((r) => <BigChoice key={r} onClick={() => onCancel(r)} className="text-xl">{r}</BigChoice>)}
        <div className="flex gap-2">
          <input value={other} onChange={(e) => setOther(e.target.value)} placeholder="Autre motif"
            className="h-14 flex-1 rounded-xl bg-white/8 px-4 outline-none ring-1 ring-white/15 focus:ring-board" />
          <BigChoice tone="danger" disabled={other.trim().length < 3} onClick={() => onCancel(other.trim())} className="text-xl">OK</BigChoice>
        </div>
      </div>
    </Sheet>
  );
}

// ------------------------------------------------------------------ Offert
export function OffertDialog({ open, total, onClose, onPick }: {
  open: boolean; total: number; onClose: () => void; onPick: (cat: 'benevole' | 'joueur' | 'invite') => void;
}) {
  return (
    <Sheet open={open} onClose={onClose} title="Offert">
      <p className="mb-4 text-chalk/80">Le ticket en cours ({eur(total)}) sera offert. Il sort du stock, sans encaissement. Pour qui&nbsp;?</p>
      <div className="grid gap-2">
        <BigChoice onClick={() => onPick('benevole')}>Un bénévole</BigChoice>
        <BigChoice onClick={() => onPick('joueur')}>Un joueur</BigChoice>
        <BigChoice onClick={() => onPick('invite')}>Un invité</BigChoice>
      </div>
    </Sheet>
  );
}

// ------------------------------------------------------------------ Casse / perte
export function LossDialog({ open, items, onClose, onConfirm }: {
  open: boolean; items: SaleItem[]; onClose: () => void; onConfirm: (saleItemId: string, q: number, reason: string) => void;
}) {
  const [sel, setSel] = useState<SaleItem | null>(null);
  const [n, setN] = useState(1);
  const [reason, setReason] = useState('');
  useEffect(() => { if (!open) { setSel(null); setN(1); setReason(''); } }, [open]);
  return (
    <Sheet open={open} onClose={onClose} title="Casse ou perte" wide>
      {!sel ? (
        <>
          <p className="mb-3 text-steel">Qu&apos;est-ce qui est cassé ou perdu ?</p>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
            {items.map((i) => (
              <button key={i.id} onClick={() => setSel(i)} className="min-h-14 rounded-xl bg-white/8 px-3 py-2 text-left font-semibold ring-1 ring-white/10 active:bg-white/15">
                <span className="mr-1">{i.emoji}</span>{i.short_name ?? i.name}
              </button>
            ))}
          </div>
        </>
      ) : (
        <div className="flex flex-col gap-4">
          <p className="font-display text-2xl font-bold">{sel.emoji} {sel.name}</p>
          <div className="flex items-center justify-center gap-4">
            <BigChoice onClick={() => setN((v) => Math.max(1, v - 1))} className="w-20">−</BigChoice>
            <span className="scoreboard w-20 text-center text-6xl">{n}</span>
            <BigChoice onClick={() => setN((v) => v + 1)} className="w-20">+</BigChoice>
          </div>
          <div className="flex flex-wrap gap-2">
            {['Renversé', 'Cassé', 'Tombé par terre', 'Raté en cuisson'].map((r) => (
              <button key={r} onClick={() => setReason(r)} className={cx('h-11 rounded-xl px-4 ring-1 ring-white/15', reason === r && 'bg-board text-night')}>{r}</button>
            ))}
          </div>
          <input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Précision (facultatif)"
            className="h-12 rounded-xl bg-white/8 px-4 outline-none ring-1 ring-white/15 focus:ring-board" />
          <div className="grid grid-cols-2 gap-3">
            <BigChoice onClick={() => setSel(null)}>Retour</BigChoice>
            <BigChoice tone="danger" onClick={() => onConfirm(sel.id, n, reason || 'Casse')}>Déclarer</BigChoice>
          </div>
        </div>
      )}
    </Sheet>
  );
}

// ------------------------------------------------------------------ « Il manque… »
export function RestockDialog({ open, stockItems, levels, onClose, onSend }: {
  open: boolean; stockItems: StockItem[]; levels: Record<string, number>; onClose: () => void;
  onSend: (stockItemId: string, q: number | null, note: string) => void;
}) {
  const [sel, setSel] = useState<StockItem | null>(null);
  const [n, setN] = useState<number | null>(null);
  useEffect(() => { if (!open) { setSel(null); setN(null); } }, [open]);
  const sorted = useMemo(() => [...stockItems].filter((s) => !s.archived)
    .sort((a, b) => (levels[a.id] ?? 0) - (levels[b.id] ?? 0)), [stockItems, levels]);
  return (
    <Sheet open={open} onClose={onClose} title="Il manque…" wide>
      {!sel ? (
        <>
          <p className="mb-3 text-steel">Le responsable et la réserve sont prévenus tout de suite. Les plus bas sont en premier.</p>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
            {sorted.map((s) => (
              <button key={s.id} onClick={() => setSel(s)} className="min-h-14 rounded-xl bg-white/8 px-3 py-2 text-left ring-1 ring-white/10 active:bg-white/15">
                <span className="block font-semibold">{s.emoji} {s.name}</span>
                <span className="text-xs text-steel">reste {fmtQty(Math.max(0, levels[s.id] ?? 0), s.unit)}</span>
              </button>
            ))}
          </div>
        </>
      ) : (
        <div className="flex flex-col gap-4">
          <p className="font-display text-2xl font-bold">{sel.emoji} {sel.name}</p>
          <p className="text-steel">Combien environ ? (facultatif)</p>
          <div className="grid grid-cols-4 gap-2">
            {(sel.is_draft ? [30] : sel.unit === 'pizza' ? [2, 4, 6, 10] : [6, 12, 24, 48]).map((v) => (
              <BigChoice key={v} onClick={() => setN(v)} tone={n === v ? 'accent' : 'default'}>{v}{sel.unit === 'L' ? ' L' : ''}</BigChoice>
            ))}
          </div>
          <div className="grid grid-cols-2 gap-3">
            <BigChoice onClick={() => setSel(null)}>Retour</BigChoice>
            <BigChoice tone="accent" onClick={() => onSend(sel.id, n, '')}>Envoyer</BigChoice>
          </div>
        </div>
      )}
    </Sheet>
  );
}
