'use client';
import { useMemo, useState } from 'react';
import { PageHeader } from '@/components/GestionShell';
import { Notice, Section } from '@/components/gestion/kit';
import { Button, ErrorNote, Input, Select, Spinner, cx } from '@/components/ui';
import { eur, qty } from '@/lib/format';
import { useSession } from '@/lib/session';
import { computeOrder, computeStock, loadStockData, whatsappNumber, type OrderLine, type StockData } from '@/lib/stockCalc';
import { supabase } from '@/lib/supabase';
import { must } from '@/lib/useClubRefs';
import { useLoad } from '@/lib/useLoad';
import type { EventRow, Supplier } from '@/lib/types';
import { DEMO } from '@/lib/demo/config';

interface Edit { packs?: string; off?: boolean }
interface Group { supplier: Supplier | null; lines: (OrderLine & { qty: number; manual: boolean })[] }

const n = (s: string) => Number(s.replace(',', '.'));
const fmtN = (v: number) => new Intl.NumberFormat('fr-FR', { maximumFractionDigits: 2 }).format(v);

export default function CommandePage() {
  const { clubId, membership, ctx } = useSession();
  const data = useLoad<{ d: StockData; next: EventRow | null }>(clubId ? async () => {
    const [d, next] = await Promise.all([
      loadStockData(clubId),
      must<EventRow | null>(supabase().from('events').select('*').eq('club_id', clubId).eq('status', 'prevue')
        .gte('starts_at', new Date().toISOString()).order('starts_at').limit(1).maybeSingle()),
    ]);
    return { d, next };
  } : null, [clubId]);
  const [coverage, setCoverage] = useState<string | null>(null);
  const [edits, setEdits] = useState<Record<string, Edit>>({});
  const [extra, setExtra] = useState<string[]>([]);
  const [copied, setCopied] = useState<string | null>(null);
  const [notify, setNotify] = useState<'busy' | 'done' | null>(null);
  const [notifyMsg, setNotifyMsg] = useState<{ tone: 'ok' | 'warn' | 'ko'; text: string } | null>(null);

  const cov = coverage != null && n(coverage) > 0 ? n(coverage) : Number(data.data?.d.settings?.order_coverage_matches ?? 2);
  const groups = useMemo<Group[]>(() => {
    if (!data.data) return [];
    const d = { ...data.data.d, settings: data.data.d.settings ? { ...data.data.d.settings, order_coverage_matches: cov } : null };
    const rows = computeStock(d);
    const auto = computeOrder(d, rows);
    const manual: OrderLine[] = extra.filter((id) => !auto.some((a) => a.row.item.id === id)).flatMap((id) => {
      const row = rows.find((r) => r.item.id === id);
      if (!row) return [];
      const packs = d.packagings.filter((p) => p.stock_item_id === id);
      const pack = packs.find((p) => p.is_default) ?? packs[0] ?? null;
      return [{ row, supplierId: row.item.default_supplier_id ?? pack?.supplier_id ?? null, pack, target: row.total, need: 0, packs: 1,
        unitPrice: pack ? Number(pack.default_price ?? Number(pack.units) * Number(row.item.avg_cost)) : Number(row.item.avg_cost), reason: 'ajouté à la main' }];
    });
    const all = [...auto, ...manual].map((l) => ({ ...l, manual: !auto.includes(l), qty: edits[l.row.item.id]?.packs != null ? n(edits[l.row.item.id].packs!) || 0 : l.packs }));
    const bySup = new Map<string, Group>();
    for (const l of all) {
      const key = l.supplierId ?? '';
      if (!bySup.has(key)) bySup.set(key, { supplier: d.suppliers.find((s) => s.id === l.supplierId) ?? null, lines: [] });
      bySup.get(key)!.lines.push(l);
    }
    return [...bySup.values()].sort((a, b) => (a.supplier?.name ?? 'zzz').localeCompare(b.supplier?.name ?? 'zzz'));
  }, [data.data, cov, edits, extra]);

  if (data.error) return <><PageHeader title="Liste de commande" /><ErrorNote>{data.error}</ErrorNote></>;
  if (!data.data || !membership) return <><PageHeader title="Liste de commande" /><Spinner /></>;
  const { d, next } = data.data;
  const included = (g: Group) => g.lines.filter((l) => !edits[l.row.item.id]?.off && l.qty > 0);
  const total = groups.reduce((s, g) => s + included(g).reduce((t, l) => t + l.qty * l.unitPrice, 0), 0);
  const forWhat = next
    ? `Pour le match du ${new Date(next.starts_at).toLocaleDateString('fr-FR', { weekday: 'long', day: 'numeric', month: 'long' })}`
    : `Pour les ${fmtN(cov)} prochains matchs`;
  const me = ctx?.profile?.display_name ?? membership.display_name;
  const packLabel = (l: OrderLine) => (l.pack ? l.pack.name : l.row.item.unit === 'unité' ? 'unité' : l.row.item.unit);

  const message = (g: Group) => {
    const lines = included(g).map((l) => `- ${l.row.item.name} : ${fmtN(l.qty)} × ${packLabel(l)}`);
    const hello = g.supplier?.contact_name ? `Bonjour ${g.supplier.contact_name},` : 'Bonjour,';
    return [hello, '', `Voici notre commande pour la buvette${next ? `, pour le match du ${new Date(next.starts_at).toLocaleDateString('fr-FR', { weekday: 'long', day: 'numeric', month: 'long' })}` : ''} :`,
      ...lines, '', 'Merci de nous confirmer la livraison.', `${me}, ${membership.club.name}`].join('\n');
  };
  const copy = async (key: string, text: string) => {
    try { await navigator.clipboard.writeText(text); setCopied(key); setTimeout(() => setCopied(null), 2500); } catch { window.prompt('Copiez le message :', text); }
  };
  const pdf = async (gs: Group[]) => {
    const { orderListPdf } = await import('@/lib/pdf/orderList');
    const doc = orderListPdf(gs.filter((g) => included(g).length).map((g) => ({
      supplier: g.supplier?.name ?? 'Sans fournisseur', contact: g.supplier?.contact_name, phone: g.supplier?.phone, email: g.supplier?.email,
      lines: included(g).map((l) => ({ item: l.row.item.name, pack: packLabel(l), qty: l.qty, unitPrice: l.unitPrice })),
    })), membership.club, { forWhat, by: me });
    const name = gs.length === 1 ? (gs[0].supplier?.name ?? 'sans-fournisseur') : 'liste';
    doc.save(`commande-${name.toLowerCase().normalize('NFD').replace(/[^a-z0-9]+/g, '-')}-${new Date().toISOString().slice(0, 10)}.pdf`);
  };
  const warn = async () => {
    setNotify('busy'); setNotifyMsg(null);
    if (DEMO) { setNotify(null); setNotifyMsg({ tone: 'warn', text: "En mode démo, aucune notification n'est envoyée." }); return; }
    try {
      const token = (await supabase().auth.getSession()).data.session?.access_token;
      const count = groups.reduce((t, g) => t + included(g).length, 0);
      const r = await fetch('/api/notify', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ kind: 'order_list', club_id: clubId, items: count, total }) });
      const res = await r.json();
      if (!r.ok) throw new Error(res.error ?? `Erreur ${r.status}`);
      const n = res.sent.push + res.sent.email;
      setNotify('done');
      setNotifyMsg(n ? { tone: 'ok', text: `Envoyé : ${res.sent.push} notification${res.sent.push > 1 ? 's' : ''}, ${res.sent.email} e-mail${res.sent.email > 1 ? 's' : ''}.` }
        : { tone: 'warn', text: res.recipients.push + res.recipients.email ? `Rien n'a été envoyé : ${res.skipped.join(', ')}.` : "Personne n'est inscrit aux alertes « liste de commande ». Choisissez les destinataires dans Équipe et rôles." });
    } catch (e) { setNotify(null); setNotifyMsg({ tone: 'ko', text: e instanceof Error ? e.message : String(e) }); }
  };
  const setEdit = (id: string, e: Edit) => setEdits((x) => ({ ...x, [id]: { ...x[id], ...e } }));
  const listed = new Set(groups.flatMap((g) => g.lines.map((l) => l.row.item.id)));

  return (
    <>
      <PageHeader title="Liste de commande"
        sub="Calculée à partir du stock et de la consommation moyenne des 3 derniers matchs. Ajustez, puis envoyez à chaque fournisseur."
        actions={groups.length ? <div className="flex flex-wrap gap-2">
          <Button variant="ghost" busy={notify === 'busy'} onClick={warn}>{notify === 'done' ? 'Responsables prévenus' : 'Prévenir les responsables'}</Button>
          <Button onClick={() => pdf(groups)}>Tout en PDF</Button>
        </div> : null} />
      {notifyMsg ? <div className="mb-6"><Notice tone={notifyMsg.tone}>{notifyMsg.text}</Notice></div> : null}

      <div className="mb-8 flex flex-wrap items-end gap-x-8 gap-y-3">
        <label className="flex items-center gap-2">
          <span className="text-steel">Couvrir</span>
          <Input inputMode="decimal" value={coverage ?? fmtN(cov)} onChange={(e) => setCoverage(e.target.value)} className="h-10 w-20 text-right" aria-label="Nombre de matchs à couvrir" />
          <span className="text-steel">matchs</span>
        </label>
        <p className="text-steel">{forWhat}.</p>
        <p className="ml-auto font-display text-3xl font-bold tabular-nums">{eur(total)} <span className="font-body text-base font-normal text-steel">estimés</span></p>
      </div>

      {!groups.length ? <Notice tone="ok">Rien à commander : le stock couvre les {fmtN(cov)} prochains matchs et reste au-dessus des seuils.</Notice> : null}

      {groups.map((g) => {
        const key = g.supplier?.id ?? 'none';
        const inc = included(g);
        const sub = inc.reduce((t, l) => t + l.qty * l.unitPrice, 0);
        const wa = whatsappNumber(g.supplier?.phone);
        return (
          <Section key={key} title={g.supplier?.name ?? 'Sans fournisseur'}
            aside={g.supplier ? [g.supplier.contact_name, g.supplier.phone, g.supplier.lead_time_days ? `livre en ${g.supplier.lead_time_days} j` : null].filter(Boolean).join(', ') : 'Associez un fournisseur habituel aux articles dans le catalogue'}>
            <div className="relative overflow-x-auto rounded-2xl bg-white ring-1 ring-mist">
              <table className="w-full min-w-[760px] table-fixed text-left">
                <colgroup><col className="w-10" /><col /><col className="w-28" /><col className="w-28" /><col className="w-56" /><col className="w-24" /><col className="w-28" /></colgroup>
                <thead className="text-sm text-steel"><tr>
                  <th className="py-2 pl-4" /><th className="px-3 py-2 font-medium">Article</th>
                  <th className="px-3 py-2 text-right font-medium">En stock</th><th className="px-3 py-2 text-right font-medium">Visé</th>
                  <th className="px-3 py-2 font-medium">Commande</th><th className="px-3 py-2 text-right font-medium">Prix</th><th className="px-4 py-2 text-right font-medium">Total</th>
                </tr></thead>
                <tbody className="divide-y divide-mist">
                  {g.lines.map((l) => {
                    const off = edits[l.row.item.id]?.off;
                    return (
                      <tr key={l.row.item.id} className={cx(off && 'opacity-45')}>
                        <td className="py-2.5 pl-4"><input type="checkbox" checked={!off} onChange={(e) => setEdit(l.row.item.id, { off: !e.target.checked })} aria-label={`Commander ${l.row.item.name}`} className="size-4" /></td>
                        <td className="px-3 py-2.5">
                          <p className="font-semibold"><span className="mr-1.5" aria-hidden>{l.row.item.emoji}</span>{l.row.item.name}</p>
                          <p className="truncate text-sm text-steel" title={l.reason}>{l.reason}</p>
                        </td>
                        <td className={cx('px-3 py-2.5 text-right tabular-nums', l.row.total <= 0 && 'font-semibold text-ko')}>{qty(l.row.total, l.row.item.unit)}</td>
                        <td className="px-3 py-2.5 text-right tabular-nums text-steel">{l.manual ? '—' : qty(Math.ceil(l.target - 1e-9), l.row.item.unit)}</td>
                        <td className="px-3 py-2.5">
                          <div className="flex items-center gap-2">
                            <Input inputMode="decimal" value={edits[l.row.item.id]?.packs ?? String(l.packs)} disabled={off} className="h-9 w-16 shrink-0 text-right"
                              onChange={(e) => setEdit(l.row.item.id, { packs: e.target.value })} aria-label={`Quantité ${l.row.item.name}`} />
                            <span className="truncate text-sm">× {packLabel(l)}</span>
                          </div>
                          {l.pack ? <p className="mt-0.5 text-xs text-steel">= {qty(l.qty * Number(l.pack.units), l.row.item.unit)}</p> : null}
                        </td>
                        <td className="px-3 py-2.5 text-right tabular-nums text-steel">{eur(l.unitPrice)}</td>
                        <td className="px-4 py-2.5 text-right font-semibold tabular-nums">{off ? '—' : eur(l.qty * l.unitPrice)}</td>
                      </tr>
                    );
                  })}
                </tbody>
                <tfoot><tr className="border-t-2 border-night"><td colSpan={6} className="px-3 py-2.5 text-right font-semibold">Total {g.supplier?.name ?? ''}</td>
                  <td className="px-4 py-2.5 text-right font-display text-xl font-bold tabular-nums">{eur(sub)}</td></tr></tfoot>
              </table>
            </div>
            <div className="mt-3 flex flex-wrap items-center gap-2">
              {wa ? (
                <a href={`https://wa.me/${wa}?text=${encodeURIComponent(message(g))}`} target="_blank" rel="noopener noreferrer"
                  aria-disabled={!inc.length} className={cx('inline-flex h-11 items-center gap-2 rounded-xl bg-[#1f8f4e] px-4 font-semibold text-white hover:brightness-110', !inc.length && 'pointer-events-none opacity-40')}>
                  Envoyer par WhatsApp
                </a>
              ) : null}
              <Button variant="ghost" disabled={!inc.length} onClick={() => copy(key, message(g))}>{copied === key ? 'Message copié' : 'Copier le message'}</Button>
              <Button variant="ghost" disabled={!inc.length} onClick={() => pdf([g])}>PDF</Button>
              {!wa && g.supplier ? <span className="text-sm text-steel">Ajoutez le téléphone du fournisseur pour envoyer par WhatsApp.</span> : null}
            </div>
          </Section>
        );
      })}

      <div className="flex flex-wrap items-center gap-2">
        <Select value="" onChange={(e) => e.target.value && setExtra((x) => [...x, e.target.value])} className="w-72" aria-label="Ajouter un article à la commande">
          <option value="">Ajouter un article…</option>
          {d.items.filter((i) => !listed.has(i.id)).map((i) => <option key={i.id} value={i.id}>{i.name}</option>)}
        </Select>
      </div>
    </>
  );
}
