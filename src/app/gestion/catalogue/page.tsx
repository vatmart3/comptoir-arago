'use client';
import { useMemo, useState } from 'react';
import { PageHeader } from '@/components/GestionShell';
import { Badge, Modal, Notice } from '@/components/gestion/kit';
import { Button, ErrorNote, Field, Input, Select, Spinner, cx, inputCls } from '@/components/ui';
import { cost, eur, ingredient, num, qty, uuid } from '@/lib/format';
import { useSession } from '@/lib/session';
import { supabase } from '@/lib/supabase';
import { must } from '@/lib/useClubRefs';
import { useLoad } from '@/lib/useLoad';
import type { Category, Location, Packaging, Recipe, SaleItem, Settings, StockItem, StockItemLocation, Supplier } from '@/lib/types';

interface Data {
  categories: Category[]; saleItems: SaleItem[]; recipes: Recipe[]; stockItems: StockItem[]; packagings: Packaging[];
  suppliers: Supplier[]; locations: Location[]; sil: StockItemLocation[]; settings: Settings | null;
}

const TABS = [
  { id: 'ventes', label: 'Produits vendus' },
  { id: 'stock', label: 'Articles en stock' },
  { id: 'categories', label: 'Catégories' },
] as const;

export default function CataloguePage() {
  const { clubId, can } = useSession();
  const [tab, setTab] = useState<(typeof TABS)[number]['id']>('ventes');
  const data = useLoad<Data>(clubId ? async () => {
    const sb = supabase();
    const [categories, saleItems, recipes, stockItems, packagings, suppliers, locations, sil, settings] = await Promise.all([
      must<Category[]>(sb.from('categories').select('*').eq('club_id', clubId).order('sort_order')),
      must<SaleItem[]>(sb.from('sale_items').select('*').eq('club_id', clubId).order('sort_order')),
      must<Recipe[]>(sb.from('recipes').select('*').eq('club_id', clubId)),
      must<StockItem[]>(sb.from('stock_items').select('*').eq('club_id', clubId).order('name')),
      must<Packaging[]>(sb.from('packagings').select('*').eq('club_id', clubId)),
      must<Supplier[]>(sb.from('suppliers').select('*').eq('club_id', clubId).eq('archived', false).order('name')),
      must<Location[]>(sb.from('locations').select('*').eq('club_id', clubId).eq('archived', false).order('sort_order')),
      must<StockItemLocation[]>(sb.from('stock_item_locations').select('*').eq('club_id', clubId)),
      must<Settings | null>(sb.from('settings').select('*').eq('club_id', clubId).maybeSingle()),
    ]);
    return { categories, saleItems, recipes, stockItems, packagings, suppliers, locations, sil, settings };
  } : null, [clubId]);

  const editable = can('catalogue');
  return (
    <>
      <PageHeader title="Produits et prix" sub="Ce qui est vendu en caisse, ce que chaque vente consomme en stock, et la marge qui en sort." />
      <div role="tablist" className="mb-6 flex gap-1 border-b border-mist">
        {TABS.map((t) => (
          <button key={t.id} role="tab" aria-selected={tab === t.id} onClick={() => setTab(t.id)}
            className={cx('-mb-px border-b-[3px] px-4 py-2.5 font-semibold transition', tab === t.id ? 'border-club text-night' : 'border-transparent text-steel hover:text-night')}>
            {t.label}
          </button>
        ))}
      </div>
      {data.error ? <ErrorNote>{data.error}</ErrorNote> : null}
      {!data.data || !clubId ? <Spinner /> : tab === 'ventes' ? (
        <SaleItems d={data.data} clubId={clubId} editable={editable} reload={() => data.reload(true)} />
      ) : tab === 'stock' ? (
        <StockItems d={data.data} clubId={clubId} editable={editable} reload={() => data.reload(true)} />
      ) : (
        <Categories d={data.data} clubId={clubId} editable={editable} reload={() => data.reload(true)} />
      )}
    </>
  );
}

/** Coût de revient d'un produit vendu, au CMP actuel (pression : perte incluse). */
function costOf(saleItemId: string, d: Data) {
  const rate = Number(d.settings?.draft_loss_pct ?? 5) / 100;
  return d.recipes.filter((r) => r.sale_item_id === saleItemId).reduce((s, r) => {
    const it = d.stockItems.find((x) => x.id === r.stock_item_id);
    if (!it) return s;
    return s + Number(r.quantity) * Number(it.avg_cost) * (it.is_draft ? 1 / (1 - rate) : 1);
  }, 0);
}

// ------------------------------------------------------------------ Produits vendus
function SaleItems({ d, clubId, editable, reload }: { d: Data; clubId: string; editable: boolean; reload: () => void }) {
  const [edit, setEdit] = useState<SaleItem | 'new' | null>(null);
  const [showArchived, setShowArchived] = useState(false);
  return (
    <>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <label className="flex items-center gap-2 text-sm text-steel">
          <input type="checkbox" checked={showArchived} onChange={(e) => setShowArchived(e.target.checked)} /> Afficher les produits archivés
        </label>
        {editable ? <Button onClick={() => setEdit('new')}>Nouveau produit</Button> : null}
      </div>
      {d.categories.filter((c) => !c.archived).map((c) => {
        const items = d.saleItems.filter((s) => s.category_id === c.id && (showArchived || !s.archived));
        if (!items.length) return null;
        return (
          <div key={c.id} className="mb-8">
            <h2 className="mb-2 flex items-center gap-2 font-display text-2xl font-bold">
              <span className="inline-block h-5 w-1.5 rounded-full" style={{ background: c.color }} aria-hidden />{c.emoji} {c.name}
            </h2>
            <div className="relative overflow-x-auto rounded-2xl bg-white ring-1 ring-mist">
              <table className="w-full min-w-[720px] table-fixed text-left">
                <colgroup><col className="w-[26%]" /><col /><col className="w-24" /><col className="w-24" /><col className="w-36" /><col className="w-28" /></colgroup>
                <thead className="text-sm text-steel"><tr>
                  <th className="px-4 py-2 font-medium">Produit</th><th className="px-4 py-2 font-medium">Consomme</th>
                  <th className="px-4 py-2 text-right font-medium">Prix</th><th className="px-4 py-2 text-right font-medium">Coût</th>
                  <th className="px-4 py-2 text-right font-medium">Marge</th><th className="px-4 py-2" /></tr></thead>
                <tbody className="divide-y divide-mist">
                  {items.map((s) => {
                    const cost = costOf(s.id, d);
                    const m = Number(s.price) - cost;
                    const pct = Number(s.price) ? (m / Number(s.price)) * 100 : 0;
                    const recipe = d.recipes.filter((r) => r.sale_item_id === s.id);
                    return (
                      <tr key={s.id} className={cx(s.archived && 'opacity-50')}>
                        <td className="px-4 py-3">
                          <span className="mr-2 text-xl" aria-hidden>{s.emoji}</span>
                          <span className="font-semibold">{s.name}</span>
                          {!s.active ? <> <Badge>Masqué en caisse</Badge></> : null}
                          {s.archived ? <> <Badge>Archivé</Badge></> : null}
                        </td>
                        <td className="px-4 py-3 text-sm text-steel">
                          {recipe.length ? recipe.map((r) => {
                            const it = d.stockItems.find((x) => x.id === r.stock_item_id);
                            return ingredient(r.quantity, it?.unit, it?.name ?? '?');
                          }).join(' + ') : <span className="text-[#a85a00]">Aucune recette : le stock ne bouge pas</span>}
                        </td>
                        <td className="px-4 py-3 text-right font-semibold tabular-nums">{eur(s.price)}</td>
                        <td className="px-4 py-3 text-right tabular-nums text-steel">{eur(cost)}</td>
                        <td className={cx('px-4 py-3 text-right tabular-nums', pct < 40 ? 'text-[#a85a00]' : '')}>{eur(m)} <span className="text-sm text-steel">({Math.round(pct)} %)</span></td>
                        <td className="px-4 py-3 text-right">{editable ? <Button size="sm" variant="ghost" onClick={() => setEdit(s)} aria-label={`Modifier ${s.name}`}>Modifier</Button> : null}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        );
      })}
      {edit ? <SaleItemEditor d={d} clubId={clubId} item={edit === 'new' ? null : edit} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); reload(); }} /> : null}
    </>
  );
}

function SaleItemEditor({ d, clubId, item, onClose, onSaved }: { d: Data; clubId: string; item: SaleItem | null; onClose: () => void; onSaved: () => void }) {
  const [f, setF] = useState({
    name: item?.name ?? '', short_name: item?.short_name ?? '', emoji: item?.emoji ?? '', price: item ? String(item.price).replace('.', ',') : '',
    category_id: item?.category_id ?? d.categories.find((c) => !c.archived)?.id ?? '', active: item?.active ?? true,
  });
  const [recipe, setRecipe] = useState(() => d.recipes.filter((r) => r.sale_item_id === item?.id)
    .map((r) => ({ stock_item_id: r.stock_item_id, quantity: String(r.quantity).replace('.', ',') })));
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const price = Number(f.price.replace(',', '.'));
  const rate = Number(d.settings?.draft_loss_pct ?? 5) / 100;
  const cost = recipe.reduce((s, r) => {
    const it = d.stockItems.find((x) => x.id === r.stock_item_id);
    const q = Number(r.quantity.replace(',', '.'));
    return it && q > 0 ? s + q * Number(it.avg_cost) * (it.is_draft ? 1 / (1 - rate) : 1) : s;
  }, 0);

  const save = async (archive?: boolean) => {
    setBusy(true); setErr(null);
    try {
      const sb = supabase();
      const row = { club_id: clubId, name: f.name.trim(), short_name: f.short_name.trim() || null, emoji: f.emoji.trim() || null,
        price, category_id: f.category_id, active: f.active, ...(archive !== undefined ? { archived: archive } : {}) };
      const saved = item
        ? await must<SaleItem>(sb.from('sale_items').update(row).eq('id', item.id).select('*').single())
        : await must<SaleItem>(sb.from('sale_items').insert({ ...row, sort_order: d.saleItems.length + 1 }).select('*').single());
      // Recette : on remplace l'ensemble (table de configuration, historisée par l'audit)
      const wanted = recipe.map((r) => ({ stock_item_id: r.stock_item_id, quantity: Number(r.quantity.replace(',', '.')) }))
        .filter((r) => r.stock_item_id && r.quantity > 0);
      const existing = d.recipes.filter((r) => r.sale_item_id === saved.id);
      const keep = new Set(wanted.map((w) => w.stock_item_id));
      const toDelete = existing.filter((e) => !keep.has(e.stock_item_id)).map((e) => e.id);
      if (toDelete.length) await must(sb.from('recipes').delete().in('id', toDelete));
      if (wanted.length) await must(sb.from('recipes').upsert(wanted.map((w) => ({ ...w, club_id: clubId, sale_item_id: saved.id })), { onConflict: 'sale_item_id,stock_item_id' }));
      onSaved();
    } catch (e) { setErr(e instanceof Error ? e.message : String(e)); } finally { setBusy(false); }
  };
  const valid = f.name.trim() && f.category_id && Number.isFinite(price) && price >= 0 && f.price.trim() !== '';

  return (
    <Modal open onClose={onClose} title={item ? item.name : 'Nouveau produit'} wide
      footer={<>
        {item ? <Button variant="ghost" className="mr-auto" busy={busy} onClick={() => save(!item.archived)}>{item.archived ? 'Restaurer' : 'Archiver'}</Button> : null}
        <Button variant="ghost" onClick={onClose}>Annuler</Button>
        <Button busy={busy} disabled={!valid} onClick={() => save()}>Enregistrer</Button>
      </>}>
      <div className="grid gap-4">
        <div className="grid gap-3 sm:grid-cols-[1fr_1fr_6rem]">
          <Field label="Nom"><Input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} autoFocus /></Field>
          <Field label="Libellé du bouton" hint="Court, lisible de loin"><Input value={f.short_name} onChange={(e) => setF({ ...f, short_name: e.target.value })} /></Field>
          <Field label="Emoji"><Input value={f.emoji} onChange={(e) => setF({ ...f, emoji: e.target.value })} className="text-center text-xl" /></Field>
        </div>
        <div className="grid gap-3 sm:grid-cols-3">
          <Field label="Prix de vente (€)"><Input inputMode="decimal" value={f.price} onChange={(e) => setF({ ...f, price: e.target.value })} /></Field>
          <Field label="Catégorie">
            <Select value={f.category_id} onChange={(e) => setF({ ...f, category_id: e.target.value })}>
              {d.categories.filter((c) => !c.archived).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </Select>
          </Field>
          <label className="flex items-center gap-2 self-end pb-2.5">
            <input type="checkbox" checked={f.active} onChange={(e) => setF({ ...f, active: e.target.checked })} className="size-4" /> Visible en caisse
          </label>
        </div>

        <div>
          <p className="mb-2 text-sm font-semibold text-night/80">Recette : ce qu&apos;une vente retire du stock</p>
          <div className="grid gap-2">
            {recipe.map((r, i) => {
              const it = d.stockItems.find((x) => x.id === r.stock_item_id);
              return (
                <div key={i} className="flex items-center gap-2">
                  <div className="w-24 shrink-0">
                    <Input inputMode="decimal" value={r.quantity} className="text-right" aria-label={`Quantité ingrédient ${i + 1}`}
                      onChange={(e) => setRecipe((rs) => rs.map((x, j) => (j === i ? { ...x, quantity: e.target.value } : x)))} />
                  </div>
                  <span className="w-14 text-sm text-steel">{it?.unit ?? ''}</span>
                  <Select value={r.stock_item_id} aria-label={`Ingrédient ${i + 1}`}
                    onChange={(e) => setRecipe((rs) => rs.map((x, j) => (j === i ? { ...x, stock_item_id: e.target.value } : x)))}>
                    <option value="">Article en stock…</option>
                    {d.stockItems.filter((s) => !s.archived).map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
                  </Select>
                  <button onClick={() => setRecipe((rs) => rs.filter((_, j) => j !== i))} className="h-11 rounded-xl px-3 text-steel ring-1 ring-mist" aria-label={`Retirer l'ingrédient ${i + 1}`}>✕</button>
                </div>
              );
            })}
            <Button size="sm" variant="ghost" className="justify-self-start" onClick={() => setRecipe((rs) => [...rs, { stock_item_id: '', quantity: '1' }])}>Ajouter un ingrédient</Button>
          </div>
          <p className="mt-2 text-xs text-steel">Exemples : pression 25 cl = 0,25 L de fût ; part de pizza = 0,125 pizza ; hot-dog = 1 pain + 1 saucisse. La perte pression ({num(rate * 100)} %) s&apos;ajoute automatiquement.</p>
        </div>

        <div className="flex flex-wrap gap-6 rounded-xl bg-chalk p-4">
          <div><p className="text-sm text-steel">Coût au CMP actuel</p><p className="font-display text-2xl font-bold tabular-nums">{eur(cost)}</p></div>
          <div><p className="text-sm text-steel">Marge par vente</p><p className="font-display text-2xl font-bold tabular-nums">{Number.isFinite(price) ? eur(price - cost) : '—'}</p></div>
          <div><p className="text-sm text-steel">Taux de marge</p><p className="font-display text-2xl font-bold tabular-nums">{price > 0 ? `${Math.round(((price - cost) / price) * 100)} %` : '—'}</p></div>
        </div>
        {item ? <Notice>Un changement de prix vaut pour les prochains tickets. Les tickets déjà encaissés gardent leur prix.</Notice> : null}
        {err ? <ErrorNote>{err}</ErrorNote> : null}
      </div>
    </Modal>
  );
}

// ------------------------------------------------------------------ Articles en stock
function StockItems({ d, clubId, editable, reload }: { d: Data; clubId: string; editable: boolean; reload: () => void }) {
  const [edit, setEdit] = useState<StockItem | 'new' | null>(null);
  return (
    <>
      <div className="mb-4 flex justify-end">{editable ? <Button onClick={() => setEdit('new')}>Nouvel article</Button> : null}</div>
      <div className="relative overflow-x-auto rounded-2xl bg-white ring-1 ring-mist">
        <table className="w-full min-w-[720px] text-left">
          <thead className="text-sm text-steel"><tr>
            <th className="px-4 py-2 font-medium">Article</th><th className="px-4 py-2 font-medium">Unité</th>
            <th className="px-4 py-2 font-medium">Conditionnements</th><th className="px-4 py-2 font-medium">Fournisseur</th>
            <th className="px-4 py-2 text-right font-medium">CMP</th><th className="px-4 py-2" /></tr></thead>
          <tbody className="divide-y divide-mist">
            {d.stockItems.map((s) => (
              <tr key={s.id} className={cx(s.archived && 'opacity-50')}>
                <td className="px-4 py-3"><span className="mr-2" aria-hidden>{s.emoji}</span><span className="font-semibold">{s.name}</span>
                  {s.perishable ? <> <Badge tone="warn">Périssable</Badge></> : null}{s.is_draft ? <> <Badge>Pression</Badge></> : null}
                  {s.archived ? <> <Badge>Archivé</Badge></> : null}</td>
                <td className="px-4 py-3 text-steel">{s.unit}</td>
                <td className="px-4 py-3 text-sm text-steel">{d.packagings.filter((p) => p.stock_item_id === s.id && !p.archived).map((p) => p.name).join(', ') || '—'}</td>
                <td className="px-4 py-3 text-sm text-steel">{d.suppliers.find((x) => x.id === s.default_supplier_id)?.name ?? '—'}</td>
                <td className="px-4 py-3 text-right tabular-nums">{cost(s.avg_cost)}</td>
                <td className="px-4 py-3 text-right">{editable ? <Button size="sm" variant="ghost" onClick={() => setEdit(s)} aria-label={`Modifier ${s.name}`}>Modifier</Button> : null}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {edit ? <StockItemEditor d={d} clubId={clubId} item={edit === 'new' ? null : edit} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); reload(); }} /> : null}
    </>
  );
}

function StockItemEditor({ d, clubId, item, onClose, onSaved }: { d: Data; clubId: string; item: StockItem | null; onClose: () => void; onSaved: () => void }) {
  const [f, setF] = useState({
    name: item?.name ?? '', unit: item?.unit ?? 'unité', emoji: item?.emoji ?? '', perishable: item?.perishable ?? false,
    is_draft: item?.is_draft ?? false, default_supplier_id: item?.default_supplier_id ?? '', avg_cost: item ? '' : '0',
  });
  const [packs, setPacks] = useState(() => d.packagings.filter((p) => p.stock_item_id === item?.id && !p.archived)
    .map((p) => ({ id: p.id as string | null, name: p.name, units: String(p.units).replace('.', ','), price: p.default_price != null ? String(p.default_price).replace('.', ',') : '', is_default: p.is_default })));
  const [thr, setThr] = useState(() => Object.fromEntries(d.locations.map((l) => {
    const x = d.sil.find((s) => s.stock_item_id === item?.id && s.location_id === l.id);
    return [l.id, { alert: x ? String(x.alert_threshold).replace('.', ',') : '', par: x?.par_level != null ? String(x.par_level).replace('.', ',') : '' }];
  })));
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const toN = (s: string) => (s.trim() === '' ? null : Number(s.replace(',', '.')));

  const save = async (archive?: boolean) => {
    setBusy(true); setErr(null);
    try {
      const sb = supabase();
      const row: Record<string, unknown> = { club_id: clubId, name: f.name.trim(), unit: f.unit.trim() || 'unité', emoji: f.emoji.trim() || null,
        perishable: f.perishable, is_draft: f.is_draft, default_supplier_id: f.default_supplier_id || null,
        ...(archive !== undefined ? { archived: archive } : {}) };
      if (!item) row.avg_cost = toN(f.avg_cost) ?? 0; // le CMP n'évolue ensuite qu'avec les réceptions
      const saved = item
        ? await must<StockItem>(sb.from('stock_items').update(row).eq('id', item.id).select('*').single())
        : await must<StockItem>(sb.from('stock_items').insert(row).select('*').single());
      // Conditionnements
      const kept = packs.filter((p) => p.name.trim() && (toN(p.units) ?? 0) > 0);
      for (const p of kept) {
        const prow = { club_id: clubId, stock_item_id: saved.id, name: p.name.trim(), units: toN(p.units), default_price: toN(p.price), is_default: p.is_default, supplier_id: f.default_supplier_id || null };
        if (p.id) await must(sb.from('packagings').update(prow).eq('id', p.id));
        else await must(sb.from('packagings').insert(prow));
      }
      const removed = d.packagings.filter((p) => p.stock_item_id === saved.id && !p.archived && !kept.some((k) => k.id === p.id)).map((p) => p.id);
      if (removed.length) await must(sb.from('packagings').update({ archived: true }).in('id', removed));
      // Seuils par emplacement
      const sil = d.locations.map((l) => ({ club_id: clubId, stock_item_id: saved.id, location_id: l.id, alert_threshold: toN(thr[l.id].alert) ?? 0, par_level: toN(thr[l.id].par) }))
        .filter((x) => x.alert_threshold > 0 || x.par_level != null || d.sil.some((s) => s.stock_item_id === saved.id && s.location_id === x.location_id));
      if (sil.length) await must(sb.from('stock_item_locations').upsert(sil, { onConflict: 'stock_item_id,location_id' }));
      onSaved();
    } catch (e) { setErr(e instanceof Error ? e.message : String(e)); } finally { setBusy(false); }
  };

  return (
    <Modal open onClose={onClose} title={item ? item.name : 'Nouvel article en stock'} wide
      footer={<>
        {item ? <Button variant="ghost" className="mr-auto" busy={busy} onClick={() => save(!item.archived)}>{item.archived ? 'Restaurer' : 'Archiver'}</Button> : null}
        <Button variant="ghost" onClick={onClose}>Annuler</Button>
        <Button busy={busy} disabled={!f.name.trim()} onClick={() => save()}>Enregistrer</Button>
      </>}>
      <div className="grid gap-5">
        <div className="grid gap-3 sm:grid-cols-[1fr_8rem_6rem]">
          <Field label="Nom"><Input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} autoFocus /></Field>
          <Field label="Unité de stock" hint="unité, L, portion, pizza…"><Input value={f.unit} onChange={(e) => setF({ ...f, unit: e.target.value })} /></Field>
          <Field label="Emoji"><Input value={f.emoji} onChange={(e) => setF({ ...f, emoji: e.target.value })} className="text-center text-xl" /></Field>
        </div>
        <div className="grid gap-3 sm:grid-cols-3">
          <Field label="Fournisseur habituel">
            <Select value={f.default_supplier_id} onChange={(e) => setF({ ...f, default_supplier_id: e.target.value })}>
              <option value="">—</option>
              {d.suppliers.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
            </Select>
          </Field>
          {!item ? <Field label="Coût de départ (€ / unité)" hint="Ensuite calculé par les réceptions"><Input inputMode="decimal" value={f.avg_cost} onChange={(e) => setF({ ...f, avg_cost: e.target.value })} /></Field>
            : <div><p className="text-sm font-semibold text-night/80">CMP actuel</p><p className="mt-2 font-display text-2xl font-bold">{cost(item.avg_cost)}</p></div>}
          <div className="flex flex-col justify-end gap-1.5 pb-1 text-sm">
            <label className="flex items-center gap-2"><input type="checkbox" checked={f.perishable} onChange={(e) => setF({ ...f, perishable: e.target.checked })} /> Périssable (DLC suivie)</label>
            <label className="flex items-center gap-2"><input type="checkbox" checked={f.is_draft} onChange={(e) => setF({ ...f, is_draft: e.target.checked })} /> Bière pression (perte appliquée)</label>
          </div>
        </div>

        <div>
          <p className="mb-2 text-sm font-semibold text-night/80">Conditionnements livrés</p>
          <div className="grid gap-2">
            {packs.map((p, i) => (
              <div key={i} className="grid grid-cols-[1fr_6rem_7rem_auto_auto] items-center gap-2">
                <Input value={p.name} placeholder="Carton de 24" onChange={(e) => setPacks((ps) => ps.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)))} aria-label={`Nom du conditionnement ${i + 1}`} />
                <Input inputMode="decimal" value={p.units} placeholder={f.unit} className="text-right" onChange={(e) => setPacks((ps) => ps.map((x, j) => (j === i ? { ...x, units: e.target.value } : x)))} aria-label={`Contenance du conditionnement ${i + 1}`} />
                <Input inputMode="decimal" value={p.price} placeholder="Prix €" className="text-right" onChange={(e) => setPacks((ps) => ps.map((x, j) => (j === i ? { ...x, price: e.target.value } : x)))} aria-label={`Prix du conditionnement ${i + 1}`} />
                <label className="flex items-center gap-1 text-sm"><input type="radio" name="defpack" checked={p.is_default} onChange={() => setPacks((ps) => ps.map((x, j) => ({ ...x, is_default: j === i })))} /> par défaut</label>
                <button onClick={() => setPacks((ps) => ps.filter((_, j) => j !== i))} className="h-11 rounded-xl px-3 text-steel ring-1 ring-mist" aria-label={`Retirer le conditionnement ${i + 1}`}>✕</button>
              </div>
            ))}
            <Button size="sm" variant="ghost" className="justify-self-start" onClick={() => setPacks((ps) => [...ps, { id: null, name: '', units: '', price: '', is_default: !ps.length }])}>Ajouter un conditionnement</Button>
          </div>
        </div>

        <div>
          <p className="mb-2 text-sm font-semibold text-night/80">Seuils par emplacement</p>
          <table className="w-full text-sm">
            <thead className="text-steel"><tr><th className="py-1 text-left font-medium">Emplacement</th><th className="py-1 text-right font-medium">Alerte sous</th><th className="py-1 text-right font-medium">Niveau cible</th></tr></thead>
            <tbody>
              {d.locations.map((l) => (
                <tr key={l.id}>
                  <td className="py-1">{l.name}</td>
                  <td className="py-1 text-right"><input inputMode="decimal" value={thr[l.id].alert} onChange={(e) => setThr((t) => ({ ...t, [l.id]: { ...t[l.id], alert: e.target.value } }))} className={cx(inputCls, 'h-9 w-24 text-right')} aria-label={`Seuil d'alerte ${l.name}`} /></td>
                  <td className="py-1 text-right"><input inputMode="decimal" value={thr[l.id].par} onChange={(e) => setThr((t) => ({ ...t, [l.id]: { ...t[l.id], par: e.target.value } }))} className={cx(inputCls, 'h-9 w-24 text-right')} aria-label={`Niveau cible ${l.name}`} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {err ? <ErrorNote>{err}</ErrorNote> : null}
      </div>
    </Modal>
  );
}

// ------------------------------------------------------------------ Catégories
function Categories({ d, clubId, editable, reload }: { d: Data; clubId: string; editable: boolean; reload: () => void }) {
  const [rows, setRows] = useState(() => d.categories.map((c) => ({ ...c })));
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const dirty = useMemo(() => JSON.stringify(rows) !== JSON.stringify(d.categories), [rows, d.categories]);
  const save = async () => {
    setBusy(true); setErr(null);
    try {
      const sb = supabase();
      for (const [i, r] of rows.entries()) {
        const row = { club_id: clubId, name: r.name.trim(), emoji: r.emoji || null, color: r.color, sort_order: i + 1, archived: r.archived };
        if (d.categories.some((c) => c.id === r.id)) await must(sb.from('categories').update(row).eq('id', r.id));
        else await must(sb.from('categories').insert(row));
      }
      reload();
    } catch (e) { setErr(e instanceof Error ? e.message : String(e)); } finally { setBusy(false); }
  };
  return (
    <div className="max-w-2xl">
      <ul className="divide-y divide-mist rounded-2xl bg-white ring-1 ring-mist">
        {rows.map((c, i) => (
          <li key={c.id} className={cx('flex items-center gap-2 px-3 py-2', c.archived && 'opacity-50')}>
            <input type="color" value={c.color} disabled={!editable} onChange={(e) => setRows((rs) => rs.map((x, j) => (j === i ? { ...x, color: e.target.value } : x)))} className="h-9 w-10 rounded" aria-label={`Couleur ${c.name}`} />
            <input value={c.emoji ?? ''} disabled={!editable} onChange={(e) => setRows((rs) => rs.map((x, j) => (j === i ? { ...x, emoji: e.target.value } : x)))} className={cx(inputCls, 'w-14 text-center')} aria-label={`Emoji ${c.name}`} />
            <input value={c.name} disabled={!editable} onChange={(e) => setRows((rs) => rs.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)))} className={inputCls} aria-label={`Nom de la catégorie ${i + 1}`} />
            {editable ? <>
              <button disabled={i === 0} onClick={() => setRows((rs) => { const a = [...rs]; [a[i - 1], a[i]] = [a[i], a[i - 1]]; return a; })} className="h-9 rounded-lg px-2 ring-1 ring-mist disabled:opacity-30" aria-label={`Monter ${c.name}`}>↑</button>
              <button onClick={() => setRows((rs) => rs.map((x, j) => (j === i ? { ...x, archived: !x.archived } : x)))} className="h-9 rounded-lg px-2 text-sm ring-1 ring-mist">{c.archived ? 'Restaurer' : 'Archiver'}</button>
            </> : null}
          </li>
        ))}
      </ul>
      {editable ? (
        <div className="mt-3 flex gap-2">
          <Button variant="ghost" onClick={() => setRows((rs) => [...rs, { id: uuid(), club_id: clubId, name: 'Nouvelle catégorie', emoji: null, color: '#1747c9', sort_order: rs.length + 1, archived: false }])}>Ajouter une catégorie</Button>
          <Button busy={busy} disabled={!dirty} onClick={save}>Enregistrer l&apos;ordre et les noms</Button>
        </div>
      ) : null}
      {err ? <div className="mt-3"><ErrorNote>{err}</ErrorNote></div> : null}
    </div>
  );
}
