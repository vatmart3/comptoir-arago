'use client';
import { useMemo, useRef, useState } from 'react';
import { PageHeader } from '@/components/GestionShell';
import { Badge, Modal, Notice, Section } from '@/components/gestion/kit';
import { Button, ErrorNote, Field, Input, Select, Spinner, cx, inputCls } from '@/components/ui';
import { cost, eur, num, qty, uuid } from '@/lib/format';
import { compressImage } from '@/lib/image';
import { useSession } from '@/lib/session';
import { rpc, supabase } from '@/lib/supabase';
import { fetchLevels, must, useClubRefs } from '@/lib/useClubRefs';
import { useLoad } from '@/lib/useLoad';
import type { Packaging, StockItem, Supplier } from '@/lib/types';
import { DEMO } from '@/lib/demo/config';

const BUCKET = 'bons-livraison';

interface ReceptionRow {
  id: string; received_at: string; total: number; note: string | null; delivery_note_path: string | null;
  suppliers: { name: string } | null; locations: { name: string } | null; profiles: { display_name: string } | null;
  reception_lines: { id: string; quantity: number; package_qty: number | null; unit_cost: number; line_total: number; dlc: string | null;
    avg_cost_before: number | null; avg_cost_after: number | null; stock_items: { name: string; unit: string; emoji: string | null } | null;
    packagings: { name: string } | null }[];
}

export default function ReceptionsPage() {
  const { clubId, can } = useSession();
  const [creating, setCreating] = useState(false);
  const [open, setOpen] = useState<string | null>(null);
  const list = useLoad<ReceptionRow[]>(clubId ? () => must(supabase().from('receptions')
    .select('id, received_at, total, note, delivery_note_path, suppliers(name), locations(name), profiles:created_by(display_name), reception_lines(id, quantity, package_qty, unit_cost, line_total, dlc, avg_cost_before, avg_cost_after, stock_items(name, unit, emoji), packagings(name))')
    .eq('club_id', clubId).order('received_at', { ascending: false }).limit(100)) : null, [clubId]);

  const showPhoto = async (path: string) => {
    if (DEMO) {
      const url = await import('@/lib/demo/server').then((m) => m.demoFileUrl(BUCKET, path));
      if (url) window.open(url, '_blank', 'noopener'); else alert('Photo indisponible dans ce navigateur.');
      return;
    }
    const { data, error } = await supabase().storage.from(BUCKET).createSignedUrl(path, 600);
    if (error || !data) { alert(`Photo indisponible : ${error?.message ?? 'erreur'}`); return; }
    window.open(data.signedUrl, '_blank', 'noopener');
  };

  return (
    <>
      <PageHeader title="Réceptions" sub="Chaque livraison entre en réserve et met à jour le coût moyen (CMP) des articles."
        actions={can('receptions') ? <Button onClick={() => setCreating(true)}>Nouvelle réception</Button> : null} />
      {list.error ? <ErrorNote>{list.error}</ErrorNote> : null}
      {!list.data ? <Spinner /> : !list.data.length ? (
        <p className="text-steel">Aucune livraison enregistrée. Saisissez la prochaine avec la photo du bon.</p>
      ) : (
        <ul className="divide-y divide-mist rounded-2xl bg-white ring-1 ring-mist">
          {list.data.map((r) => (
            <li key={r.id}>
              <button onClick={() => setOpen(open === r.id ? null : r.id)} aria-expanded={open === r.id}
                className="flex w-full flex-wrap items-center gap-x-6 gap-y-1 px-4 py-3 text-left hover:bg-chalk">
                <span className="w-28 tabular-nums text-steel">{new Date(r.received_at).toLocaleDateString('fr-FR')}</span>
                <span className="min-w-40 flex-1 font-semibold">{r.suppliers?.name ?? 'Sans fournisseur'}</span>
                <span className="text-sm text-steel">{r.reception_lines.length} ligne{r.reception_lines.length > 1 ? 's' : ''}, {r.locations?.name}</span>
                {r.delivery_note_path ? <Badge tone="ok">Bon photographié</Badge> : <Badge>Sans photo</Badge>}
                <span className="w-28 text-right font-semibold tabular-nums">{eur(r.total)}</span>
              </button>
              {open === r.id ? (
                <div className="border-t border-mist bg-chalk/60 px-4 py-3">
                  <table className="w-full text-sm">
                    <thead className="text-steel"><tr><th className="py-1 text-left font-medium">Article</th><th className="py-1 text-right font-medium">Reçu</th>
                      <th className="py-1 text-right font-medium">Coût unitaire</th><th className="py-1 text-right font-medium">CMP avant → après</th>
                      <th className="py-1 text-right font-medium">DLC</th><th className="py-1 text-right font-medium">Total</th></tr></thead>
                    <tbody className="divide-y divide-mist">
                      {r.reception_lines.map((l) => (
                        <tr key={l.id}>
                          <td className="py-1.5">{l.stock_items?.emoji} {l.stock_items?.name}</td>
                          <td className="py-1.5 text-right tabular-nums">{l.package_qty ? `${num(l.package_qty)} × ${l.packagings?.name} = ` : ''}{qty(l.quantity, l.stock_items?.unit)}</td>
                          <td className="py-1.5 text-right tabular-nums">{cost(l.unit_cost)}</td>
                          <td className="py-1.5 text-right tabular-nums">{l.avg_cost_before != null ? `${cost(l.avg_cost_before)} → ${cost(l.avg_cost_after)}` : '—'}</td>
                          <td className="py-1.5 text-right tabular-nums">{l.dlc ? new Date(l.dlc).toLocaleDateString('fr-FR') : '—'}</td>
                          <td className="py-1.5 text-right tabular-nums">{eur(l.line_total)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                  <div className="mt-2 flex flex-wrap items-center justify-between gap-2 text-sm text-steel">
                    <span>Saisie par {r.profiles?.display_name ?? '—'}{r.note ? `. ${r.note}` : ''}</span>
                    {r.delivery_note_path ? <Button size="sm" variant="ghost" onClick={() => showPhoto(r.delivery_note_path!)}>Voir le bon de livraison</Button> : null}
                  </div>
                </div>
              ) : null}
            </li>
          ))}
        </ul>
      )}
      {creating && clubId ? <NewReception clubId={clubId} onClose={() => setCreating(false)} onSaved={() => { setCreating(false); list.reload(); }} /> : null}
    </>
  );
}

interface Line { key: string; stock_item_id: string; packaging_id: string; count: string; price: string; dlc: string }
const blank = (): Line => ({ key: uuid(), stock_item_id: '', packaging_id: '', count: '', price: '', dlc: '' });
const n = (s: string) => Number(s.replace(',', '.').replace(/\s/g, ''));

function NewReception({ clubId, onClose, onSaved }: { clubId: string; onClose: () => void; onSaved: () => void }) {
  const refs = useClubRefs(clubId);
  const extra = useLoad(async () => {
    const [packagings, suppliers, levels] = await Promise.all([
      must<Packaging[]>(supabase().from('packagings').select('*').eq('club_id', clubId).eq('archived', false)),
      must<Supplier[]>(supabase().from('suppliers').select('*').eq('club_id', clubId).eq('archived', false).order('name')),
      fetchLevels(clubId),
    ]);
    return { packagings, suppliers, levels };
  }, [clubId]);

  const [supplier, setSupplier] = useState('');
  const [date, setDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [note, setNote] = useState('');
  const [lines, setLines] = useState<Line[]>([blank()]);
  const [photo, setPhoto] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [photoFailed, setPhotoFailed] = useState<string | null>(null);
  const id = useRef(uuid());
  const uploaded = useRef<string | null>(null);

  const items = useMemo(() => {
    const all = refs.data?.stockItems ?? [];
    // les articles du fournisseur choisi d'abord
    return supplier ? [...all].sort((a, b) => Number(b.default_supplier_id === supplier) - Number(a.default_supplier_id === supplier)) : all;
  }, [refs.data, supplier]);
  const itemById = useMemo(() => Object.fromEntries((refs.data?.stockItems ?? []).map((s) => [s.id, s])), [refs.data]);
  const packsFor = (itemId: string) => (extra.data?.packagings ?? []).filter((p) => p.stock_item_id === itemId);
  const totalStock = (itemId: string) => (extra.data?.levels ?? []).filter((l) => l.stock_item_id === itemId).reduce((s, l) => s + Number(l.quantity), 0);

  const calc = (l: Line) => {
    const item = itemById[l.stock_item_id] as StockItem | undefined;
    const pack = packsFor(l.stock_item_id).find((p) => p.id === l.packaging_id);
    const count = n(l.count), price = n(l.price);
    if (!item || !(count > 0)) return null;
    const units = pack ? count * Number(pack.units) : count;
    const unitCost = Number.isFinite(price) && l.price.trim() !== '' ? (pack ? price / Number(pack.units) : price) : Number(item.avg_cost);
    const cur = Math.max(0, totalStock(item.id));
    const cmpAfter = cur + units > 0 ? (cur * Number(item.avg_cost) + units * unitCost) / (cur + units) : unitCost;
    return { item, pack, units, unitCost, total: units * unitCost, cmpBefore: Number(item.avg_cost), cmpAfter };
  };

  const set = (key: string, patch: Partial<Line>) => setLines((ls) => ls.map((l) => (l.key === key ? { ...l, ...patch } : l)));
  const pickItem = (key: string, itemId: string) => {
    const packs = packsFor(itemId);
    const def = packs.find((p) => p.is_default) ?? packs[0];
    set(key, { stock_item_id: itemId, packaging_id: def?.id ?? '', price: def?.default_price != null ? String(def.default_price).replace('.', ',') : '' });
    if (!supplier && itemById[itemId]?.default_supplier_id) setSupplier(itemById[itemId].default_supplier_id!);
  };
  const pickPack = (key: string, itemId: string, packId: string) => {
    const p = packsFor(itemId).find((x) => x.id === packId);
    set(key, { packaging_id: packId, price: p?.default_price != null ? String(p.default_price).replace('.', ',') : String(itemById[itemId]?.avg_cost ?? '').replace('.', ',') });
  };

  const computed = lines.map(calc);
  const valid = computed.filter(Boolean).length > 0 && lines.every((l, i) => !l.stock_item_id || computed[i]);
  const total = computed.reduce((s, c) => s + (c?.total ?? 0), 0);

  const save = async (withoutPhoto = false) => {
    setBusy(true); setErr(null);
    try {
      let path: string | null = uploaded.current;
      if (photo && !path && !withoutPhoto) {
        const blob = await compressImage(photo);
        const p = `${clubId}/${id.current}.jpg`;
        const { error } = await supabase().storage.from(BUCKET).upload(p, blob, { contentType: 'image/jpeg', upsert: true });
        if (error) { setPhotoFailed(error.message); setBusy(false); return; }
        path = uploaded.current = p;
      }
      await rpc('create_reception', { p: {
        id: id.current, club_id: clubId, supplier_id: supplier || null, received_at: date === new Date().toISOString().slice(0, 10) ? new Date().toISOString() : new Date(`${date}T12:00:00`).toISOString(),
        delivery_note_path: path, note: note.trim() || null,
        lines: lines.map((l, i) => ({ l, c: computed[i] })).filter((x) => x.c).map(({ l, c }) => ({
          stock_item_id: l.stock_item_id, packaging_id: c!.pack?.id ?? null,
          package_qty: c!.pack ? n(l.count) : null, quantity: c!.pack ? null : n(l.count),
          unit_cost: Math.round(c!.unitCost * 10000) / 10000, dlc: l.dlc || null,
        })),
      } });
      onSaved();
    } catch (e) { setErr(e instanceof Error ? e.message : String(e)); } finally { setBusy(false); }
  };

  return (
    <Modal open onClose={onClose} title="Nouvelle réception" wide
      footer={<>
        <span className="mr-auto self-center text-lg">Total <strong className="tabular-nums">{eur(total)}</strong></span>
        <Button variant="ghost" onClick={onClose}>Annuler</Button>
        <Button busy={busy} disabled={!valid} onClick={() => save()}>Entrer en réserve</Button>
      </>}>
      {!refs.data || !extra.data ? <Spinner /> : (
        <div className="grid gap-5">
          <div className="grid gap-3 sm:grid-cols-3">
            <Field label="Fournisseur">
              <Select value={supplier} onChange={(e) => setSupplier(e.target.value)}>
                <option value="">Aucun / divers</option>
                {extra.data.suppliers.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
              </Select>
            </Field>
            <Field label="Date de livraison"><Input type="date" value={date} onChange={(e) => setDate(e.target.value)} /></Field>
            <Field label="Photo du bon de livraison">
              <label className={cx(inputCls, 'flex w-full cursor-pointer items-center gap-2 overflow-hidden')}>
                <input type="file" accept="image/*" capture="environment" className="sr-only" aria-label="Photo du bon de livraison"
                  onChange={(e) => { setPhoto(e.target.files?.[0] ?? null); uploaded.current = null; setPhotoFailed(null); }} />
                <span className="truncate text-sm">{photo ? photo.name : 'Prendre ou choisir une photo'}</span>
              </label>
            </Field>
          </div>

          <div className="grid gap-3">
            {lines.map((l, i) => {
              const c = computed[i];
              const packs = packsFor(l.stock_item_id);
              const item = itemById[l.stock_item_id];
              return (
                <div key={l.key} className="rounded-xl bg-chalk p-3">
                  <div className="grid gap-2 sm:grid-cols-[1.6fr_1.4fr_0.7fr_0.9fr_auto]">
                    <Select value={l.stock_item_id} onChange={(e) => pickItem(l.key, e.target.value)} aria-label={`Article ligne ${i + 1}`}>
                      <option value="">Article…</option>
                      {items.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
                    </Select>
                    <Select value={l.packaging_id} disabled={!item} onChange={(e) => pickPack(l.key, l.stock_item_id, e.target.value)} aria-label={`Conditionnement ligne ${i + 1}`}>
                      {packs.map((p) => <option key={p.id} value={p.id}>{p.name.includes(num(p.units)) ? p.name : `${p.name} (${qty(p.units, item?.unit ?? '')})`}</option>)}
                      <option value="">Au détail ({item?.unit ?? 'unité'})</option>
                    </Select>
                    <Input inputMode="decimal" placeholder="Qté" value={l.count} onChange={(e) => set(l.key, { count: e.target.value })} aria-label={`Quantité ligne ${i + 1}`} />
                    <Input inputMode="decimal" placeholder={l.packaging_id ? 'Prix / colis' : 'Prix / unité'} value={l.price} onChange={(e) => set(l.key, { price: e.target.value })} aria-label={`Prix ligne ${i + 1}`} />
                    <button onClick={() => setLines((ls) => (ls.length > 1 ? ls.filter((x) => x.key !== l.key) : [blank()]))}
                      className="h-11 rounded-xl px-3 text-steel ring-1 ring-mist hover:text-ko" aria-label={`Retirer la ligne ${i + 1}`}>✕</button>
                  </div>
                  <div className="mt-2 flex flex-wrap items-center gap-x-5 gap-y-1 text-sm">
                    {item?.perishable ? (
                      <label className="flex items-center gap-2">DLC
                        <input type="date" value={l.dlc} onChange={(e) => set(l.key, { dlc: e.target.value })} className={cx(inputCls, 'h-9 w-auto')} aria-label={`DLC ligne ${i + 1}`} />
                      </label>
                    ) : null}
                    {c ? (
                      <>
                        <span>= <strong>{qty(c.units, c.item.unit)}</strong> à {eur(c.unitCost)}{c.item.unit === 'unité' ? ' pièce' : ` le ${c.item.unit}`}</span>
                        <span className="text-steel">CMP {cost(c.cmpBefore)} → <strong className={cx(Math.abs(c.cmpAfter - c.cmpBefore) / Math.max(c.cmpBefore, 0.01) > 0.1 && 'text-[#a85a00]')}>{cost(c.cmpAfter)}</strong></span>
                        <span className="ml-auto font-semibold tabular-nums">{eur(c.total)}</span>
                      </>
                    ) : null}
                  </div>
                </div>
              );
            })}
            <Button variant="ghost" className="justify-self-start" onClick={() => setLines((ls) => [...ls, blank()])}>Ajouter une ligne</Button>
          </div>

          <Field label="Remarque" hint="Facultatif : numéro de facture, produit manquant…"><Input value={note} onChange={(e) => setNote(e.target.value)} /></Field>
          {photoFailed ? (
            <Notice tone="warn">
              La photo n&apos;a pas pu être envoyée ({photoFailed}).
              <span className="mt-2 flex gap-2"><Button size="sm" onClick={() => save()}>Réessayer</Button><Button size="sm" variant="ghost" onClick={() => save(true)}>Enregistrer sans la photo</Button></span>
            </Notice>
          ) : null}
          {err ? <ErrorNote>{err}</ErrorNote> : null}
        </div>
      )}
    </Modal>
  );
}
