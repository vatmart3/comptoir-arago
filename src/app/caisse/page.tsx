'use client';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useSession } from '@/lib/session';
import { rpc, supabase } from '@/lib/supabase';
import { enqueue, retryFailed, syncNow } from '@/lib/offline/queue';
import { useQueue } from '@/lib/offline/useQueue';
import { board, deviceId, eur, uuid, vibrate } from '@/lib/format';
import type { SaleItem } from '@/lib/types';
import { useCaisseData, type Availability } from '@/components/caisse/useCaisseData';
import { CancelDialog, ForceDialog, LossDialog, OffertDialog, PaidOverlay, PaySheet, QtyPicker, RestockDialog } from '@/components/caisse/dialogs';
import { BigChoice, Sheet } from '@/components/caisse/Sheet';
import { ClubMark, FullScreenMessage, Spinner, cx } from '@/components/ui';

interface Line { sale_item_id: string; name: string; emoji: string | null; price: number; quantity: number; forced: boolean }
interface LastTicket { id: string; total: number; at: number; lines: Line[] }

export default function Caisse() {
  const router = useRouter();
  const { status, ctx, refresh, offline } = useSession();
  const ds = ctx?.device_session ?? null;
  const queue = useQueue();
  const { catalog, loaded, levels, availability, realtime } = useCaisseData(ds, queue.ops);

  const [category, setCategory] = useState<string>('all');
  const [lines, setLines] = useState<Line[]>([]);
  const [bumped, setBumped] = useState<{ id: string; n: number } | null>(null);
  const [pay, setPay] = useState<'especes' | 'cb' | null>(null);
  const [paid, setPaid] = useState<{ total: number; change?: number | null; label: string } | null>(null);
  const [qtyFor, setQtyFor] = useState<SaleItem | null>(null);
  const [forceFor, setForceFor] = useState<{ item: SaleItem; q: number } | null>(null);
  const [dialog, setDialog] = useState<'cancel' | 'offert' | 'loss' | 'restock' | 'menu' | 'ticket' | null>(null);
  const [last, setLast] = useState<LastTicket | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const [toast, setToast] = useState<string | null>(null);
  const [closed, setClosed] = useState(false);

  const cancelWindow = (catalog.settings?.cancel_window_minutes ?? 2) * 60_000;
  const lastKey = ds ? `comptoir-last:${ds.register_session_id}` : null;

  // Dernier ticket (survit à un rechargement de page)
  useEffect(() => {
    if (!lastKey) return;
    const raw = localStorage.getItem(lastKey);
    if (raw) setLast(JSON.parse(raw));
  }, [lastKey]);
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);
  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 2600);
    return () => clearTimeout(t);
  }, [toast]);

  // La soirée / la caisse est-elle clôturée ? (contrôle périodique quand on est en ligne)
  useEffect(() => {
    if (!ds) return;
    const check = async () => {
      if (!navigator.onLine) return;
      try {
        const c = await rpc<{ device_session: unknown }>('my_context');
        if (!c.device_session) setClosed(true);
      } catch { /* hors ligne */ }
    };
    const t = setInterval(check, 30000);
    return () => clearInterval(t);
  }, [ds]);

  const visibleItems = useMemo(
    () => catalog.saleItems.filter((i) => category === 'all' || i.category_id === category),
    [catalog.saleItems, category],
  );
  const catById = useMemo(() => Object.fromEntries(catalog.categories.map((c) => [c.id, c])), [catalog.categories]);
  const total = useMemo(() => Math.round(lines.reduce((s, l) => s + l.price * l.quantity, 0) * 100) / 100, [lines]);
  const count = lines.reduce((s, l) => s + l.quantity, 0);
  const inTicket = useCallback((id: string) => lines.find((l) => l.sale_item_id === id)?.quantity ?? 0, [lines]);

  const add = useCallback((item: SaleItem, q = 1, forced = false) => {
    vibrate(10);
    setLines((ls) => {
      const i = ls.findIndex((l) => l.sale_item_id === item.id);
      if (i >= 0) return ls.map((l, j) => (j === i ? { ...l, quantity: l.quantity + q, forced: l.forced || forced } : l));
      return [...ls, { sale_item_id: item.id, name: item.short_name ?? item.name, emoji: item.emoji, price: Number(item.price), quantity: q, forced }];
    });
    setBumped((b) => ({ id: item.id, n: (b?.n ?? 0) + 1 }));
  }, []);

  const tryAdd = (item: SaleItem, q = 1) => {
    const a = availability(item.id, inTicket(item.id));
    if (a.status === 'out' || (a.status !== 'untracked' && a.units < q)) setForceFor({ item, q });
    else add(item, q);
  };

  const setQty = (id: string, q: number) => setLines((ls) => (q <= 0 ? ls.filter((l) => l.sale_item_id !== id) : ls.map((l) => (l.sale_item_id === id ? { ...l, quantity: q } : l))));

  const record = async (kind: 'vente' | 'offert', extra: Record<string, unknown>) => {
    if (!ds || !lines.length) return;
    const id = uuid();
    const payload = {
      id, register_session_id: ds.register_session_id, kind, device_id: deviceId(),
      client_created_at: new Date().toISOString(),
      lines: lines.map((l) => ({ sale_item_id: l.sale_item_id, quantity: l.quantity, unit_price: l.price, forced: l.forced })),
      ...extra,
    };
    await enqueue('ticket', payload);
    const lt: LastTicket = { id, total: kind === 'vente' ? total : 0, at: Date.now(), lines };
    setLast(lt);
    if (lastKey) localStorage.setItem(lastKey, JSON.stringify(lt));
    setLines([]);
  };

  const confirmPay = async (cashGiven?: number) => {
    const method = pay!;
    const change = method === 'especes' && cashGiven !== undefined ? Math.round((cashGiven - total) * 100) / 100 : null;
    const t = total;
    setPay(null);
    await record('vente', { payment_method: method, cash_given: method === 'especes' ? cashGiven ?? total : null });
    setPaid({ total: t, change, label: method === 'cb' ? 'CB OK' : 'PAYÉ' });
  };

  const cancelLast = async (reason: string) => {
    if (!last) return;
    await enqueue('cancel', { id: uuid(), p_ticket_id: last.id, p_reason: reason, p_client_at: new Date().toISOString() });
    if (lastKey) localStorage.removeItem(lastKey);
    setLast(null);
    setDialog(null);
    setToast('Ticket annulé');
  };

  const leave = async () => {
    await syncNow();
    if (queue.pending > 0) {
      setToast(`${queue.pending} opération(s) en attente : reconnectez-vous au réseau avant de partir.`);
      return;
    }
    await rpc('leave_caisse').catch(() => {});
    const tablet = localStorage.getItem('comptoir-tablet-token');
    if (ds?.via !== 'membre') await supabase().auth.signOut();
    await refresh();
    router.replace(tablet ? '/tablette' : ds?.via === 'membre' ? '/gestion' : '/');
  };

  // --------------------------------------------------------------- garde
  if (status === 'loading') return <FullScreenMessage dark title="COMPTOIR"><Spinner className="text-board" /></FullScreenMessage>;
  if (!ds) {
    return (
      <FullScreenMessage dark title="Pas de caisse ouverte">
        <p className="text-chalk/80">Scannez le QR code de votre caisse, ou passez par la tablette du club.</p>
        {queue.pending ? <p className="text-board">{queue.pending} opération(s) encore à envoyer : gardez cette page ouverte avec du réseau.</p> : null}
        <button onClick={() => router.push('/')} className="h-12 rounded-xl bg-board px-6 font-semibold text-night">Accueil</button>
      </FullScreenMessage>
    );
  }
  if (closed) {
    return (
      <FullScreenMessage dark title="Caisse clôturée">
        <p className="text-chalk/80">Le responsable a clôturé {ds.register_name}. Merci {ds.display_name} !</p>
        <SyncBadge pending={queue.pending} failed={queue.failed} online={queue.online && !offline} realtime={realtime} />
        <button onClick={leave} className="h-12 rounded-xl bg-board px-6 font-semibold text-night">Terminer</button>
      </FullScreenMessage>
    );
  }

  const cancelLeft = last ? Math.max(0, Math.ceil((last.at + cancelWindow - now) / 1000)) : 0;
  const perms = ds.permissions;

  return (
    <div className="flex h-dvh flex-col bg-night text-chalk select-none">
      {/* Bandeau */}
      <header className="flex items-center gap-3 px-3 pt-[max(env(safe-area-inset-top),.5rem)] pb-2">
        <ClubMark brand={ds.club} size={34} />
        <div className="min-w-0 flex-1 leading-tight">
          <p className="truncate font-display text-xl font-bold">{ds.register_name} <span className="font-medium text-steel">{ds.location_name}</span></p>
          <p className="truncate text-xs text-steel">{ds.display_name}, {ds.event_name}</p>
        </div>
        <SyncBadge pending={queue.pending} failed={queue.failed} online={queue.online && !offline} realtime={realtime} onRetry={retryFailed} />
        <button onClick={() => setDialog('menu')} className="h-10 rounded-xl px-3 text-sm font-semibold ring-1 ring-white/20" aria-label="Menu de la caisse">Menu</button>
      </header>

      {/* Catégories */}
      <nav className="flex gap-2 overflow-x-auto px-3 pb-2 [scrollbar-width:none]" aria-label="Catégories">
        {[{ id: 'all', name: 'Tout', emoji: null as string | null, color: 'var(--club-accent)' }, ...catalog.categories].map((c) => (
          <button key={c.id} onClick={() => setCategory(c.id)}
            className={cx('h-11 shrink-0 rounded-full px-4 font-display text-xl font-bold transition', category === c.id ? 'bg-chalk text-night' : 'bg-white/8 text-chalk/80')}
            style={category === c.id ? { boxShadow: `inset 0 -4px 0 ${c.color}` } : undefined}>
            {c.emoji ? `${c.emoji} ` : ''}{c.name}
          </button>
        ))}
      </nav>

      <div className="flex min-h-0 flex-1 md:grid md:grid-cols-[1fr_340px] lg:grid-cols-[1fr_400px]">
        {/* Grille de produits */}
        <section className="min-h-0 flex-1 overflow-y-auto px-3 pb-28 md:pb-4" aria-label="Produits">
          {!loaded ? (
            <div className="grid h-full place-items-center text-board"><Spinner /></div>
          ) : (
            <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 xl:grid-cols-4">
              {visibleItems.map((item) => (
                <ProductButton
                  key={item.id}
                  item={item}
                  color={catById[item.category_id]?.color}
                  avail={availability(item.id, inTicket(item.id))}
                  inTicket={inTicket(item.id)}
                  bump={bumped?.id === item.id ? bumped.n : 0}
                  onTap={() => tryAdd(item)}
                  onLong={() => { vibrate(25); setQtyFor(item); }}
                />
              ))}
            </div>
          )}
        </section>

        {/* Ticket : panneau fixe sur tablette */}
        <aside className="hidden min-h-0 flex-col border-l border-white/10 bg-night-2 md:flex">
          <TicketLines lines={lines} onQty={setQty} />
          <TicketFooter total={total} count={count} perms={perms}
            onCash={() => setPay('especes')} onCard={() => setPay('cb')} onOffert={() => setDialog('offert')} onClear={() => setLines([])} />
        </aside>
      </div>

      {/* Barre de ticket : téléphone */}
      <div className="fixed inset-x-0 bottom-0 z-30 border-t border-white/10 bg-night-2/95 px-3 pt-2 pb-[max(env(safe-area-inset-bottom),.6rem)] backdrop-blur md:hidden">
        <div className="flex items-center gap-2">
          <button onClick={() => setDialog('ticket')} disabled={!count} className="flex min-w-0 flex-1 items-baseline gap-2 text-left disabled:opacity-60" aria-label="Voir le ticket">
            <span key={total} className="scoreboard anim-bump text-5xl text-board">{board(total)}</span>
            <span className="truncate text-sm text-steel">{count ? `${count} art. · voir` : 'Ticket vide'}</span>
          </button>
          <button disabled={!count} onClick={() => setPay('especes')} className="h-14 rounded-2xl bg-chalk px-4 font-display text-2xl font-extrabold text-night disabled:bg-white/6 disabled:text-chalk/25">Espèces</button>
          <button disabled={!count} onClick={() => setPay('cb')} className="h-14 rounded-2xl bg-board px-5 font-display text-2xl font-extrabold text-night disabled:bg-white/6 disabled:text-chalk/25">CB</button>
        </div>
      </div>

      {/* Dernier ticket annulable */}
      {last && cancelLeft > 0 && !count ? (
        <button onClick={() => setDialog('cancel')}
          className="anim-line fixed bottom-24 left-3 z-20 flex items-center gap-2 rounded-full bg-chalk py-2 pr-2 pl-4 text-sm font-semibold text-night shadow-lg shadow-black/40 md:bottom-4 md:left-4">
          Annuler le dernier ticket ({eur(last.total)})
          <span className="scoreboard rounded-full bg-night px-2 py-0.5 text-base text-board">{cancelLeft}s</span>
        </button>
      ) : null}

      {toast ? <div role="status" className="fixed inset-x-0 top-16 z-[70] mx-auto w-fit max-w-[90vw] rounded-full bg-chalk px-5 py-2.5 font-semibold text-night shadow-lg">{toast}</div> : null}

      {/* Feuilles */}
      <Sheet open={dialog === 'ticket'} onClose={() => setDialog(null)} title="Ticket" wide>
        <div className="flex max-h-[70dvh] flex-col">
          <TicketLines lines={lines} onQty={setQty} />
          <TicketFooter total={total} count={count} perms={perms}
            onCash={() => { setDialog(null); setPay('especes'); }} onCard={() => { setDialog(null); setPay('cb'); }}
            onOffert={() => setDialog('offert')} onClear={() => { setLines([]); setDialog(null); }} />
        </div>
      </Sheet>
      <Sheet open={dialog === 'menu'} onClose={() => setDialog(null)} title="Menu">
        <div className="grid gap-2">
          {perms.includes('reappro_demander') ? <BigChoice tone="accent" onClick={() => setDialog('restock')}>Il manque…</BigChoice> : null}
          {perms.includes('casse_signaler') ? <BigChoice onClick={() => setDialog('loss')}>Casse / perte</BigChoice> : null}
          {perms.includes('offerts') ? <BigChoice disabled={!count} onClick={() => setDialog('offert')}>Offrir le ticket en cours</BigChoice> : null}
          {queue.failed ? <BigChoice onClick={() => { retryFailed(); setDialog(null); }}>Renvoyer {queue.failed} opération(s) en erreur</BigChoice> : null}
          <BigChoice onClick={leave}>{localStorage.getItem('comptoir-tablet-token') ? 'Changer de bénévole' : 'Quitter la caisse'}</BigChoice>
        </div>
        {queue.ops.some((o) => o.status === 'failed') ? (
          <ul className="mt-4 space-y-1 text-sm text-ko">
            {queue.ops.filter((o) => o.status === 'failed').map((o) => <li key={o.id}>{o.kind} : {o.error}</li>)}
          </ul>
        ) : null}
      </Sheet>

      <PaySheet method={pay} total={total} shortcuts={catalog.settings?.cash_shortcuts ?? [5, 10, 20, 50]} onClose={() => setPay(null)} onConfirm={confirmPay} />
      <PaidOverlay data={paid} onDone={() => setPaid(null)} />
      <QtyPicker item={qtyFor} onClose={() => setQtyFor(null)} onPick={(q) => { const it = qtyFor!; setQtyFor(null); tryAdd(it, q); }} />
      <ForceDialog item={forceFor?.item ?? null} onClose={() => setForceFor(null)} onForce={() => { add(forceFor!.item, forceFor!.q, true); setForceFor(null); }} />
      <CancelDialog open={dialog === 'cancel'} total={last?.total ?? 0} secondsLeft={cancelLeft} onClose={() => setDialog(null)} onCancel={cancelLast} />
      <OffertDialog open={dialog === 'offert'} total={total} onClose={() => setDialog(null)}
        onPick={async (cat) => { setDialog(null); const t = total; await record('offert', { offert_category: cat }); setPaid({ total: t, label: 'OFFERT' }); }} />
      <LossDialog open={dialog === 'loss'} items={catalog.saleItems} onClose={() => setDialog(null)}
        onConfirm={async (saleItemId, q, reason) => {
          await enqueue('loss', { id: uuid(), register_session_id: ds.register_session_id, sale_item_id: saleItemId, quantity: q, type: 'perte_casse', reason, device_id: deviceId(), client_created_at: new Date().toISOString() });
          setDialog(null); setToast('Casse enregistrée');
        }} />
      <RestockDialog open={dialog === 'restock'} stockItems={catalog.stockItems.filter((s) => catalog.recipes.some((r) => r.stock_item_id === s.id))} levels={levels}
        onClose={() => setDialog(null)}
        onSend={async (stockItemId, q, note) => {
          await enqueue('restock', { id: uuid(), register_session_id: ds.register_session_id, stock_item_id: stockItemId, quantity: q, note, client_created_at: new Date().toISOString() });
          setDialog(null); setToast('Demande envoyée au responsable');
        }} />
    </div>
  );
}

// --------------------------------------------------------------- bouton produit (tap = +1, appui long = quantité)
function ProductButton({ item, color, avail, inTicket, bump, onTap, onLong }: {
  item: SaleItem; color?: string; avail: Availability; inTicket: number; bump: number; onTap: () => void; onLong: () => void;
}) {
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const long = useRef(false);
  const start = () => { long.current = false; timer.current = setTimeout(() => { long.current = true; onLong(); }, 450); };
  const end = (fire: boolean) => {
    if (timer.current) clearTimeout(timer.current);
    if (fire && !long.current) onTap();
    long.current = false;
  };
  const out = avail.status === 'out';
  const low = avail.status === 'low';
  return (
    <button
      key={bump}
      onPointerDown={start}
      onPointerUp={() => end(true)}
      onPointerLeave={() => end(false)}
      onPointerCancel={() => end(false)}
      onContextMenu={(e) => e.preventDefault()}
      onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onTap(); } }}
      aria-label={`${item.name}, ${eur(item.price)}${out ? ', épuisé' : ''}`}
      className={cx(
        'relative flex min-h-28 flex-col justify-between overflow-hidden rounded-2xl p-3 text-left transition active:scale-[.96] touch-manipulation',
        bump ? 'anim-bump' : '',
        out ? 'bg-night-3 text-chalk/45' : low ? 'bg-warn text-night' : 'bg-club text-club-2',
      )}
      style={{ boxShadow: color && !out && !low ? `inset 0 5px 0 ${color}` : undefined }}
    >
      <span className="flex items-start justify-between gap-2">
        <span className="text-3xl leading-none" aria-hidden>{item.emoji}</span>
        {inTicket ? <span className="scoreboard grid min-w-8 place-items-center rounded-full bg-board px-2 py-1 text-xl text-night">×{inTicket}</span> : null}
      </span>
      <span className="font-display text-[1.45rem] font-bold leading-[1.05]">{item.short_name ?? item.name}</span>
      <span className="flex items-end justify-between">
        <span className={cx('scoreboard text-3xl', out ? '' : low ? 'text-night' : 'text-board')}>{board(Number(item.price))}</span>
        {out ? (
          <span className="rounded-md bg-ko px-1.5 py-0.5 text-xs font-bold text-white">épuisé</span>
        ) : avail.status !== 'untracked' ? (
          <span className={cx('text-xs font-semibold', low ? 'text-night/80' : 'text-club-2/70')}>reste {avail.units > 999 ? '999+' : avail.units}</span>
        ) : null}
      </span>
    </button>
  );
}

// --------------------------------------------------------------- lignes du ticket
function TicketLines({ lines, onQty }: { lines: Line[]; onQty: (id: string, q: number) => void }) {
  if (!lines.length) return <p className="flex-1 p-6 text-center text-steel">Touchez un produit pour l&apos;ajouter. Appui long : choisir la quantité.</p>;
  return (
    <ul className="min-h-0 flex-1 divide-y divide-white/8 overflow-y-auto">
      {lines.map((l) => (
        <li key={l.sale_item_id + l.quantity} className="anim-line flex items-center gap-2 px-3 py-2">
          <span className="w-7 text-2xl" aria-hidden>{l.emoji}</span>
          <span className="min-w-0 flex-1">
            <span className="block truncate font-semibold">{l.name}{l.forced ? <span className="ml-1 text-xs text-warn">(forcé)</span> : null}</span>
            <span className="text-sm text-steel">{eur(l.price)}</span>
          </span>
          <button onClick={() => onQty(l.sale_item_id, l.quantity - 1)} className="size-10 rounded-xl bg-white/8 text-xl" aria-label={`Retirer un ${l.name}`}>−</button>
          <span className="scoreboard w-8 text-center text-2xl">{l.quantity}</span>
          <button onClick={() => onQty(l.sale_item_id, l.quantity + 1)} className="size-10 rounded-xl bg-white/8 text-xl" aria-label={`Ajouter un ${l.name}`}>+</button>
          <span className="scoreboard w-16 text-right text-2xl">{board(l.price * l.quantity)}</span>
        </li>
      ))}
    </ul>
  );
}

function TicketFooter({ total, count, perms, onCash, onCard, onOffert, onClear }: {
  total: number; count: number; perms: string[]; onCash: () => void; onCard: () => void; onOffert: () => void; onClear: () => void;
}) {
  return (
    <div className="border-t border-white/10 p-3">
      <div className="mb-3 flex items-end justify-between">
        <div>
          <p className="text-sm text-steel">Total, {count} article{count > 1 ? 's' : ''}</p>
          {count ? <button onClick={onClear} className="text-sm text-steel underline">Vider</button> : null}
        </div>
        <p key={total} className="scoreboard anim-bump text-7xl text-board">{board(total)}</p>
      </div>
      <div className="grid grid-cols-2 gap-2">
        <button disabled={!count} onClick={onCash} className="h-20 rounded-2xl bg-chalk font-display text-3xl font-extrabold text-night transition active:scale-[.97] disabled:bg-white/6 disabled:text-chalk/25">Espèces</button>
        <button disabled={!count} onClick={onCard} className="h-20 rounded-2xl bg-board font-display text-3xl font-extrabold text-night transition active:scale-[.97] disabled:bg-white/6 disabled:text-chalk/25">CB</button>
      </div>
      {perms.includes('offerts') ? (
        <button disabled={!count} onClick={onOffert} className="mt-2 h-11 w-full rounded-xl text-sm font-semibold ring-1 ring-white/15 disabled:opacity-30">Offert (bénévole, joueur, invité)</button>
      ) : null}
    </div>
  );
}

// --------------------------------------------------------------- indicateur discret de synchro
export function SyncBadge({ pending, failed, online, realtime, onRetry }: { pending: number; failed: number; online: boolean; realtime?: boolean; onRetry?: () => void }) {
  const label = failed ? `${failed} en erreur` : pending ? <>{pending} <span className="hidden sm:inline">{pending > 1 ? 'tickets ' : 'ticket '}</span>en attente</> : online ? 'en ligne' : 'hors ligne';
  return (
    <button onClick={onRetry} title={realtime ? 'Synchro temps réel active' : 'Synchro par intervalles'}
      className={cx('flex h-8 items-center gap-1.5 rounded-full px-2.5 text-xs font-semibold ring-1',
        failed ? 'bg-ko/15 text-ko ring-ko/40' : !online ? 'bg-warn/15 text-warn ring-warn/40' : pending ? 'bg-board/15 text-board ring-board/40' : 'text-chalk/70 ring-white/15')}
      aria-live="polite">
      <span className={cx('size-2 rounded-full', failed ? 'bg-ko' : !online ? 'bg-warn anim-pulse' : pending ? 'bg-board anim-pulse' : 'bg-ok')} aria-hidden />
      {label}
    </button>
  );
}
