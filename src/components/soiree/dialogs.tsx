'use client';
import QRCode from 'qrcode';
import { useEffect, useMemo, useRef, useState } from 'react';
import { DiffValue, Modal, Notice } from '@/components/gestion/kit';
import { Button, ErrorNote, Field, Input, Spinner, cx, inputCls } from '@/components/ui';
import { eur, qty, uuid } from '@/lib/format';
import { rpc } from '@/lib/supabase';
import type { StockItem } from '@/lib/types';

export interface LiveRegister {
  id: string; register_id: string; register_name: string; location_id: string; location_name: string; status: 'ouverte' | 'cloturee';
  join_token: string; opening_float: number; revenue: number; cash: number; card: number; tickets: number; tickets_5min: number;
  last_ticket_at: string | null; volunteers: string | null;
}

// ------------------------------------------------------------------ QR code d'une caisse
export function QrDialog({ reg, onClose, onRegenerated }: { reg: LiveRegister | null; onClose: () => void; onRegenerated: () => void }) {
  const [img, setImg] = useState<string | null>(null);
  const [token, setToken] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const t = token ?? reg?.join_token ?? null;
  const url = t && typeof window !== 'undefined' ? `${window.location.origin}/rejoindre/${t}` : '';

  useEffect(() => { setToken(null); setCopied(false); }, [reg?.id]);
  useEffect(() => {
    if (!url) return;
    QRCode.toDataURL(url, { width: 640, margin: 1, errorCorrectionLevel: 'M', color: { dark: '#0c1b33', light: '#ffffff' } }).then(setImg);
  }, [url]);

  const regenerate = async () => {
    if (!reg) return;
    setBusy(true);
    try { setToken(await rpc<string>('regenerate_join_token', { p_register_session_id: reg.id })); onRegenerated(); } finally { setBusy(false); }
  };

  return (
    <Modal open={Boolean(reg)} onClose={onClose} title={reg ? `QR code, ${reg.register_name}` : ''}
      footer={<>
        <Button variant="ghost" busy={busy} onClick={regenerate}>Nouveau QR code</Button>
        <Button variant="ghost" onClick={() => { navigator.clipboard?.writeText(url); setCopied(true); }}>{copied ? 'Lien copié' : 'Copier le lien'}</Button>
        <Button disabled={!img} onClick={() => printQr(img!, reg?.register_name ?? '', reg?.location_name ?? '')}>Imprimer</Button>
      </>}>
      <div className="print-qr flex flex-col items-center gap-3 text-center">
        <p className="text-steel">Le bénévole scanne, tape son prénom et son code à 4 chiffres. Il encaisse sur {reg?.register_name} ({reg?.location_name}) jusqu&apos;à la clôture.</p>
        {img ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={img} alt={`QR code pour rejoindre ${reg?.register_name}`} className="aspect-square w-full max-w-80 rounded-xl ring-1 ring-mist" />
        ) : <Spinner />}
        <p className="font-display text-4xl font-bold">{reg?.register_name}</p>
        <p className="break-all text-xs text-steel">{url}</p>
        <p className="text-xs text-steel">« Nouveau QR code » rend l&apos;ancien inutilisable (photo partagée par erreur, par exemple). Les bénévoles déjà connectés le restent.</p>
      </div>
    </Modal>
  );
}

/** Affichette A4 à poser sur le comptoir. */
function printQr(img: string, register: string, location: string) {
  const w = window.open('', '_blank', 'width=800,height=1000');
  if (!w) return;
  const esc = (t: string) => t.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]!));
  w.document.write(`<!doctype html><html lang="fr"><head><meta charset="utf-8"><title>QR ${esc(register)}</title>
<style>body{font-family:system-ui,sans-serif;text-align:center;color:#0c1b33;margin:40px}h1{font-size:64px;margin:0}
p{font-size:22px;margin:8px 0 28px}img{width:70%;max-width:520px}ol{display:inline-block;text-align:left;font-size:22px;line-height:1.6}</style>
</head><body><h1>${esc(register)}</h1><p>${esc(location)}</p><img src="${img}" alt=""><ol>
<li>Scannez avec l'appareil photo du téléphone</li><li>Tapez votre prénom</li><li>Tapez votre code à 4 chiffres</li></ol>
<script>window.onload=()=>{window.print()}</script></body></html>`);
  w.document.close();
}

// ------------------------------------------------------------------ Clôture d'une caisse (comptage à l'aveugle)
interface CloseResult { expected_cash: number; counted_cash: number; cash_diff: number; expected_card: number; card_terminal_total: number; card_diff: number }

export function CloseRegisterDialog({ reg, onClose, onClosed }: { reg: LiveRegister | null; onClose: () => void; onClosed: () => void }) {
  const [cash, setCash] = useState('');
  const [card, setCard] = useState('');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [res, setRes] = useState<CloseResult | null>(null);
  useEffect(() => { setCash(''); setCard(''); setNote(''); setRes(null); setErr(null); }, [reg?.id]);
  const n = (s: string) => Number(s.replace(',', '.').replace(/\s/g, ''));

  const submit = async () => {
    if (!reg) return;
    setBusy(true); setErr(null);
    try {
      setRes(await rpc<CloseResult>('close_register_session', {
        p_register_session_id: reg.id, p_counted_cash: n(cash), p_card_terminal_total: n(card), p_note: note.trim() || null,
      }));
      onClosed();
    } catch (e) { setErr(e instanceof Error ? e.message : String(e)); } finally { setBusy(false); }
  };
  const valid = cash.trim() !== '' && card.trim() !== '' && Number.isFinite(n(cash)) && Number.isFinite(n(card));

  return (
    <Modal open={Boolean(reg)} onClose={onClose} title={reg ? `Clôturer ${reg.register_name}` : ''}
      footer={res ? <Button onClick={onClose}>Terminé</Button> : <>
        <Button variant="ghost" onClick={onClose}>Annuler</Button>
        <Button variant="danger" busy={busy} disabled={!valid} onClick={submit}>Clôturer la caisse</Button>
      </>}>
      {!res ? (
        <div className="grid gap-4">
          <Notice>Comptez le tiroir avant de regarder les chiffres : l&apos;appli calcule les écarts ensuite. Les bénévoles connectés sur cette caisse seront déconnectés.</Notice>
          <Field label="Espèces comptées dans le tiroir" hint={`Fonds de caisse compris (${eur(reg?.opening_float ?? 0)} au départ)`}>
            <Input inputMode="decimal" value={cash} onChange={(e) => setCash(e.target.value)} placeholder="0,00" autoFocus />
          </Field>
          <Field label="Total du ticket de fin de journée du TPE (CB)">
            <Input inputMode="decimal" value={card} onChange={(e) => setCard(e.target.value)} placeholder="0,00" />
          </Field>
          <Field label="Remarque" hint="Facultatif : billet douteux, erreur de rendu…">
            <Input value={note} onChange={(e) => setNote(e.target.value)} />
          </Field>
          {err ? <ErrorNote>{err}</ErrorNote> : null}
        </div>
      ) : (
        <div className="grid gap-4">
          <ResultLine label="Espèces" expected={res.expected_cash} counted={res.counted_cash} diff={res.cash_diff} />
          <ResultLine label="CB" expected={res.expected_card} counted={res.card_terminal_total} diff={res.card_diff} />
          {Math.abs(res.cash_diff) < 0.005 && Math.abs(res.card_diff) < 0.005
            ? <Notice tone="ok">Caisse juste, au centime près.</Notice>
            : <Notice tone="warn">Les écarts sont enregistrés et apparaîtront dans le bilan de la soirée.</Notice>}
        </div>
      )}
    </Modal>
  );
}

function ResultLine({ label, expected, counted, diff }: { label: string; expected: number; counted: number; diff: number }) {
  return (
    <div className="grid grid-cols-3 items-end gap-3 rounded-xl bg-chalk p-4">
      <div><p className="text-sm text-steel">{label} attendues</p><p className="font-display text-2xl font-bold tabular-nums">{eur(expected)}</p></div>
      <div><p className="text-sm text-steel">Comptées</p><p className="font-display text-2xl font-bold tabular-nums">{eur(counted)}</p></div>
      <div className="text-right"><p className="text-sm text-steel">Écart</p><p className="font-display text-3xl"><DiffValue value={diff} format={eur} /></p></div>
    </div>
  );
}

// ------------------------------------------------------------------ Clôture d'un comptoir
export function CloseCounterDialog({ open, eventId, location, reserveId, items, levels, onClose, onClosed }: {
  open: boolean; eventId: string; location: { id: string; name: string } | null; reserveId: string | null;
  items: StockItem[]; levels: Record<string, number>; onClose: () => void; onClosed: () => void;
}) {
  const [counts, setCounts] = useState<Record<string, string>>({});
  const [back, setBack] = useState(true);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [res, setRes] = useState<{ value_diff: number } | null>(null);
  const ids = useRef({ count: uuid(), transfer: uuid() });
  useEffect(() => { setCounts({}); setRes(null); setErr(null); ids.current = { count: uuid(), transfer: uuid() }; }, [location?.id]);

  const rows = useMemo(() => items.filter((i) => Math.abs(levels[i.id] ?? 0) > 1e-9).sort((a, b) => a.name.localeCompare(b.name)), [items, levels]);
  const parsed = (id: string) => { const v = counts[id]; return v == null || v.trim() === '' ? null : Number(v.replace(',', '.')); };
  const preview = rows.reduce((s, i) => { const c = parsed(i.id); return c == null ? s : s + (c - (levels[i.id] ?? 0)) * Number(i.avg_cost); }, 0);
  const missing = rows.filter((i) => parsed(i.id) == null).length;

  const submit = async () => {
    if (!location) return;
    setBusy(true); setErr(null);
    try {
      const r = await rpc<{ inventory: { value_diff: number } }>('close_counter', { p: {
        id: ids.current.count, transfer_id: ids.current.transfer, location_id: location.id, event_id: eventId,
        reserve_location_id: reserveId, return_to_reserve: back && Boolean(reserveId),
        lines: rows.map((i) => ({ stock_item_id: i.id, counted_qty: parsed(i.id) ?? levels[i.id] ?? 0 })),
      } });
      setRes({ value_diff: Number(r.inventory?.value_diff ?? 0) });
      onClosed();
    } catch (e) { setErr(e instanceof Error ? e.message : String(e)); } finally { setBusy(false); }
  };

  return (
    <Modal open={open} onClose={onClose} title={location ? `Clôturer le ${location.name}` : ''} wide
      footer={res ? <Button onClick={onClose}>Terminé</Button> : <>
        <label className="mr-auto flex items-center gap-2 text-sm">
          <input type="checkbox" checked={back} onChange={(e) => setBack(e.target.checked)} className="size-4 accent-[var(--club-primary)]" />
          Redescendre tout le restant en réserve
        </label>
        <Button variant="ghost" onClick={onClose}>Annuler</Button>
        <Button variant="danger" busy={busy} disabled={!rows.length} onClick={submit}>Valider le comptage</Button>
      </>}>
      {res ? (
        <div className="grid gap-3">
          <p className="text-steel">Écart valorisé au coût moyen</p>
          <p className="font-display text-5xl"><DiffValue value={res.value_diff} format={eur} tolerance={5} /></p>
          <p className="text-sm text-steel">{back ? 'Le restant compté est redescendu en réserve.' : 'Le stock reste au comptoir pour la prochaine soirée.'}</p>
        </div>
      ) : (
        <>
          <p className="mb-3 text-sm text-steel">Comptez ce qui reste. Une case vide reprend la quantité théorique (pas d&apos;écart).</p>
          {!rows.length ? <Notice>Rien en stock sur ce comptoir.</Notice> : (
            <table className="w-full text-sm">
              <thead className="text-steel"><tr>
                <th className="py-2 text-left font-medium">Article</th><th className="py-2 text-right font-medium">Théorique</th>
                <th className="py-2 text-right font-medium">Compté</th><th className="py-2 text-right font-medium">Écart</th></tr></thead>
              <tbody className="divide-y divide-mist">
                {rows.map((i) => {
                  const c = parsed(i.id);
                  const d = c == null ? null : c - (levels[i.id] ?? 0);
                  return (
                    <tr key={i.id}>
                      <td className="py-1.5"><span className="mr-1">{i.emoji}</span>{i.name}</td>
                      <td className="py-1.5 text-right tabular-nums text-steel">{qty(levels[i.id], i.unit)}</td>
                      <td className="py-1.5 text-right">
                        <input inputMode="decimal" value={counts[i.id] ?? ''} aria-label={`${i.name} compté`}
                          onChange={(e) => setCounts((s) => ({ ...s, [i.id]: e.target.value }))}
                          className={cx(inputCls, 'h-9 w-20 text-right tabular-nums')} />
                      </td>
                      <td className="py-1.5 text-right">{d == null ? <span className="text-steel">—</span> : <DiffValue value={d} format={(v) => qty(v, i.unit)} tolerance={0} />}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
          <div className="mt-4 flex justify-between text-sm">
            <span className="text-steel">{missing ? `${missing} article${missing > 1 ? 's' : ''} non compté${missing > 1 ? 's' : ''}` : 'Tout est compté'}</span>
            <span>Écart estimé : <DiffValue value={preview} format={eur} tolerance={5} /></span>
          </div>
          {err ? <div className="mt-3"><ErrorNote>{err}</ErrorNote></div> : null}
        </>
      )}
    </Modal>
  );
}
