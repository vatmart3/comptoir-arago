'use client';
import { useRef, useState } from 'react';
import { Badge, useNow } from '@/components/gestion/kit';
import { RESTOCK_CHANGED } from '@/components/RestockAlerts';
import { Button, ErrorNote, cx, inputCls } from '@/components/ui';
import { qty, time, uuid } from '@/lib/format';
import { rpc } from '@/lib/supabase';

export interface RestockRequest {
  id: string; status: 'en_attente' | 'en_cours' | 'livre' | 'annule'; quantity: number | null; note: string | null; created_at: string;
  item_name: string; unit: string; emoji: string | null; location_name: string; location_id: string; stock_item_id: string;
  requested_by: string | null; reserve_qty?: number;
}

/** File des demandes « Il manque… » : en attente → en cours → livré (transfert automatique depuis la réserve). */
export function RestockQueue({ requests, reserveId, onChange, empty }: {
  requests: RestockRequest[]; reserveId: string | null; onChange: () => void; empty?: string;
}) {
  if (!requests.length) return <p className="text-steel">{empty ?? 'Aucune demande en attente.'}</p>;
  return (
    <ul className="divide-y divide-mist rounded-2xl bg-white ring-1 ring-mist">
      {requests.map((r) => <RequestRow key={r.id} r={r} reserveId={reserveId} onChange={onChange} />)}
    </ul>
  );
}

function RequestRow({ r, reserveId, onChange }: { r: RestockRequest; reserveId: string | null; onChange: () => void }) {
  const [delivering, setDelivering] = useState(false);
  const [n, setN] = useState(r.quantity ? String(r.quantity) : '');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const transferId = useRef(uuid());
  const now = useNow();
  const minutes = Math.max(0, Math.round((now - new Date(r.created_at).getTime()) / 60000));

  const act = async (fn: () => Promise<unknown>) => {
    setBusy(true); setErr(null);
    try { await fn(); onChange(); window.dispatchEvent(new Event(RESTOCK_CHANGED)); } catch (e) { setErr(e instanceof Error ? e.message : String(e)); } finally { setBusy(false); }
  };

  return (
    <li className={cx('px-4 py-3', r.status === 'en_attente' && 'bg-[#fff8e6]')}>
      <div className="flex flex-wrap items-center gap-3">
        <span className="text-2xl" aria-hidden>{r.emoji}</span>
        <div className="min-w-[14rem] flex-1">
          <p className="font-semibold">
            {r.item_name} <span className="font-normal text-steel">pour {r.location_name}</span>
            {r.quantity ? <span className="font-normal">, {qty(r.quantity, r.unit)} demandé{Number(r.quantity) > 1 ? 's' : ''}</span> : null}
          </p>
          <p className="text-sm text-steel">
            {r.requested_by ?? 'Caisse'} à {time(r.created_at)}{minutes >= 1 ? `, il y a ${minutes} min` : ''}
            {r.reserve_qty != null ? `. Réserve : ${qty(r.reserve_qty, r.unit)}` : ''}
          </p>
        </div>
        {r.status === 'en_cours' ? <Badge tone="warn">En cours</Badge> : <Badge tone="ko">En attente</Badge>}
        {!delivering ? (
          <div className="ml-auto flex gap-2">
            {r.status === 'en_attente' ? (
              <Button size="sm" variant="ghost" busy={busy} onClick={() => act(() => rpc('update_restock_request', { p_id: r.id, p_status: 'en_cours' }))}>Je m&apos;en occupe</Button>
            ) : null}
            <Button size="sm" variant="ok" disabled={!reserveId} onClick={() => setDelivering(true)}>Livré…</Button>
            <Button size="sm" variant="ghost" busy={busy} onClick={() => act(() => rpc('update_restock_request', { p_id: r.id, p_status: 'annule' }))} aria-label={`Annuler la demande ${r.item_name}`}>✕</Button>
          </div>
        ) : null}
      </div>
      {delivering ? (
        <div className="mt-3 flex flex-wrap items-center gap-2 pl-10">
          <label className="flex items-center gap-2 text-sm">
            Quantité montée depuis la réserve
            <input autoFocus inputMode="decimal" value={n} onChange={(e) => setN(e.target.value)} aria-label="Quantité livrée"
              className={cx(inputCls, 'h-9 w-24 text-right tabular-nums')} />
            <span className="text-steel">{r.unit === 'unité' ? '' : r.unit}</span>
          </label>
          <Button size="sm" variant="ok" busy={busy} disabled={!(Number(n.replace(',', '.')) > 0)}
            onClick={() => act(() => rpc('fulfil_restock_request', { p_id: r.id, p_from_location: reserveId, p_quantity: Number(n.replace(',', '.')), p_transfer_id: transferId.current }))}>
            Valider le transfert
          </Button>
          <Button size="sm" variant="ghost" onClick={() => setDelivering(false)}>Retour</Button>
        </div>
      ) : null}
      {err ? <div className="mt-2"><ErrorNote>{err}</ErrorNote></div> : null}
    </li>
  );
}
