'use client';
import { useState } from 'react';
import { Badge, Modal, Notice } from '@/components/gestion/kit';
import { Button, ErrorNote, Field, Input, Spinner } from '@/components/ui';
import { dateShort, time } from '@/lib/format';
import { rpc, supabase } from '@/lib/supabase';
import { must } from '@/lib/useClubRefs';
import { useLoad } from '@/lib/useLoad';
import type { Supplier } from '@/lib/types';

// ---------------------------------------------------------------- fournisseurs
export function Suppliers({ clubId, editable }: { clubId: string; editable: boolean }) {
  const data = useLoad<Supplier[]>(() => must<Supplier[]>(supabase().from('suppliers').select('*').eq('club_id', clubId).order('name')), [clubId]);
  const [editing, setEditing] = useState<Supplier | 'new' | null>(null);
  const [err, setErr] = useState<string | null>(null);
  if (data.error) return <ErrorNote>{data.error}</ErrorNote>;
  if (!data.data) return <Spinner />;
  const archive = async (s: Supplier) => {
    setErr(null);
    const { error } = await supabase().from('suppliers').update({ archived: !s.archived }).eq('id', s.id);
    if (error) setErr(error.message);
    data.reload(true);
  };
  const list = [...data.data].sort((a, b) => Number(a.archived) - Number(b.archived));
  return (
    <>
      {err ? <div className="mb-3"><Notice tone="ko">{err}</Notice></div> : null}
      <ul className="divide-y divide-mist">
        {list.map((s) => (
          <li key={s.id} className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2 py-3">
            <div className="min-w-0">
              <p className="font-semibold">{s.name} {s.archived ? <Badge>Archivé</Badge> : null}</p>
              <p className="flex flex-wrap gap-x-3 text-sm text-steel">
                {s.contact_name ? <span>{s.contact_name}</span> : null}
                {s.phone ? <a className="text-club hover:underline" href={`tel:${s.phone.replace(/\s/g, '')}`}>{s.phone}</a> : <span className="text-[#8a4b00]">Pas de téléphone (WhatsApp impossible)</span>}
                {s.email ? <span>{s.email}</span> : null}
                <span>livre en {s.lead_time_days} j</span>
              </p>
            </div>
            {editable ? (
              <div className="flex gap-2">
                <Button size="sm" variant="ghost" onClick={() => setEditing(s)}>Modifier</Button>
                <Button size="sm" variant="ghost" onClick={() => archive(s)}>{s.archived ? 'Réactiver' : 'Archiver'}</Button>
              </div>
            ) : null}
          </li>
        ))}
      </ul>
      {editable ? <div className="mt-3"><Button size="sm" variant="ghost" onClick={() => setEditing('new')}>Ajouter un fournisseur</Button></div> : null}
      {editing ? <SupplierDialog clubId={clubId} supplier={editing === 'new' ? null : editing} onClose={() => setEditing(null)} onDone={() => { setEditing(null); data.reload(true); }} /> : null}
    </>
  );
}

function SupplierDialog({ clubId, supplier, onClose, onDone }: { clubId: string; supplier: Supplier | null; onClose: () => void; onDone: () => void }) {
  const [f, setF] = useState({
    name: supplier?.name ?? '', contact_name: supplier?.contact_name ?? '', phone: supplier?.phone ?? '',
    email: supplier?.email ?? '', lead_time_days: String(supplier?.lead_time_days ?? 2), notes: supplier?.notes ?? '',
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const set = (k: keyof typeof f, v: string) => setF((x) => ({ ...x, [k]: v }));
  const lead = Number(f.lead_time_days);
  const ok = f.name.trim().length >= 2 && Number.isInteger(lead) && lead >= 0;
  const submit = async () => {
    setBusy(true); setError(null);
    const row = {
      name: f.name.trim(), contact_name: f.contact_name.trim() || null, phone: f.phone.trim() || null,
      email: f.email.trim() || null, lead_time_days: lead, notes: f.notes.trim() || null,
    };
    const sb = supabase();
    const { error: e } = supplier ? await sb.from('suppliers').update(row).eq('id', supplier.id) : await sb.from('suppliers').insert({ ...row, club_id: clubId });
    setBusy(false);
    if (e) setError(e.message); else onDone();
  };
  return (
    <Modal open onClose={onClose} title={supplier ? supplier.name : 'Nouveau fournisseur'}
      footer={<><Button variant="ghost" onClick={onClose}>Annuler</Button><Button busy={busy} disabled={!ok} onClick={submit}>Enregistrer le fournisseur</Button></>}>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Nom" className="sm:col-span-2"><Input value={f.name} onChange={(e) => set('name', e.target.value)} autoFocus /></Field>
        <Field label="Contact"><Input value={f.contact_name} onChange={(e) => set('contact_name', e.target.value)} placeholder="Prénom du commercial" /></Field>
        <Field label="Téléphone" hint="Pour envoyer la commande par WhatsApp"><Input type="tel" value={f.phone} onChange={(e) => set('phone', e.target.value)} /></Field>
        <Field label="E-mail"><Input type="email" value={f.email} onChange={(e) => set('email', e.target.value)} /></Field>
        <Field label="Délai de livraison" hint="En jours">
          <Input inputMode="numeric" className="w-24" value={f.lead_time_days} onChange={(e) => set('lead_time_days', e.target.value)} />
        </Field>
        <Field label="Notes" className="sm:col-span-2"><Input value={f.notes} onChange={(e) => set('notes', e.target.value)} placeholder="Jour de livraison, minimum de commande…" /></Field>
      </div>
      {error ? <div className="mt-3"><ErrorNote>{error}</ErrorNote></div> : null}
    </Modal>
  );
}

// ---------------------------------------------------------------- tablettes
interface Tablet { id: string; label: string; created_at: string; last_used_at: string | null; revoked_at: string | null }

export function Tablets({ clubId, editable }: { clubId: string; editable: boolean }) {
  const data = useLoad<Tablet[]>(() => must<Tablet[]>(supabase().from('tablet_devices')
    .select('id, label, created_at, last_used_at, revoked_at').eq('club_id', clubId).order('created_at', { ascending: false })), [clubId]);
  const [err, setErr] = useState<string | null>(null);
  if (data.error) return <ErrorNote>{data.error}</ErrorNote>;
  if (!data.data) return <Spinner />;
  const revoke = async (t: Tablet) => {
    if (!confirm(`Dissocier « ${t.label} » ? Elle ne pourra plus ouvrir de caisse sans être associée de nouveau.`)) return;
    setErr(null);
    try { await rpc('revoke_tablet', { p_tablet_id: t.id }); } catch (e) { setErr(e instanceof Error ? e.message : String(e)); }
    data.reload(true);
  };
  const active = data.data.filter((t) => !t.revoked_at);
  return (
    <>
      <p className="mb-2 text-sm text-steel">
        Pour associer une tablette, ouvrez <span className="font-semibold text-night">/tablette</span> sur la tablette, connectez-vous une fois avec un compte responsable, puis choisissez « Associer ».
        Les bénévoles s&apos;y connectent ensuite avec leur prénom et leur PIN.
      </p>
      {err ? <div className="mb-3"><Notice tone="ko">{err}</Notice></div> : null}
      {active.length ? (
        <ul className="divide-y divide-mist">
          {active.map((t) => (
            <li key={t.id} className="flex flex-wrap items-center justify-between gap-3 py-3">
              <div>
                <p className="font-semibold">{t.label}</p>
                <p className="text-sm text-steel">
                  Associée le {dateShort(t.created_at)}{t.last_used_at ? `, dernière caisse le ${dateShort(t.last_used_at)} à ${time(t.last_used_at)}` : ', jamais utilisée'}
                </p>
              </div>
              {editable ? <Button size="sm" variant="ghost" onClick={() => revoke(t)}>Dissocier</Button> : null}
            </li>
          ))}
        </ul>
      ) : <p className="text-steel">Aucune tablette associée.</p>}
    </>
  );
}

// ---------------------------------------------------------------- destinataires des alertes
interface Manager { id: string; display_name: string; active: boolean; profiles: { email: string | null; auth_user_id: string | null } | null; roles: { name: string; permissions: string[] } | null }
interface Recipient { id: string; membership_id: string; on_restock: boolean; on_order_list: boolean; by_push: boolean; by_email: boolean }
type Flag = 'on_restock' | 'on_order_list' | 'by_push' | 'by_email';

export function AlertRecipients({ clubId, editable }: { clubId: string; editable: boolean }) {
  const data = useLoad<{ managers: Manager[]; recipients: Recipient[] }>(async () => {
    const sb = supabase();
    const [members, recipients] = await Promise.all([
      must<Manager[]>(sb.from('memberships').select('id, display_name, active, profiles(email, auth_user_id), roles(name, permissions)').eq('club_id', clubId).eq('active', true).order('display_name')),
      must<Recipient[]>(sb.from('notification_recipients').select('*').eq('club_id', clubId)),
    ]);
    // les alertes vont aux personnes qui peuvent agir : transferts ou commandes, avec un compte
    const managers = members.filter((m) => m.profiles?.auth_user_id && m.roles?.permissions.some((p) => p === 'transferts' || p === 'commandes'));
    return { managers, recipients };
  }, [clubId]);
  const [err, setErr] = useState<string | null>(null);
  if (data.error) return <ErrorNote>{data.error}</ErrorNote>;
  if (!data.data) return <Spinner />;
  const { managers, recipients } = data.data;
  const byMember = new Map(recipients.map((r) => [r.membership_id, r]));

  const run = async (p: PromiseLike<{ error: { message: string } | null }>) => {
    setErr(null);
    const { error } = await p;
    if (error) setErr(error.message);
    data.reload(true);
  };
  const toggle = (m: Manager, on: boolean) => {
    const sb = supabase().from('notification_recipients');
    return run(on ? sb.insert({ club_id: clubId, membership_id: m.id }) : sb.delete().eq('club_id', clubId).eq('membership_id', m.id));
  };
  const flag = (r: Recipient, k: Flag, v: boolean) => run(supabase().from('notification_recipients').update({ [k]: v }).eq('id', r.id));

  const box = (r: Recipient, k: Flag, label: string) => (
    <label className="flex items-center gap-2 text-sm">
      <input type="checkbox" className="size-4 accent-[var(--club-primary)]" disabled={!editable} checked={r[k]} onChange={(e) => flag(r, k, e.target.checked)} />
      {label}
    </label>
  );

  return (
    <>
      <p className="mb-2 text-sm text-steel">
        « Il manque… » à un comptoir et « liste de commande prête » : qui est prévenu, et comment. Les notifications arrivent sur les appareils où la personne les a activées ;
        l&apos;e-mail demande une clé d&apos;envoi configurée sur le serveur.
      </p>
      {err ? <div className="mb-3"><Notice tone="ko">{err}</Notice></div> : null}
      {managers.length ? (
        <ul className="divide-y divide-mist">
          {managers.map((m) => {
            const r = byMember.get(m.id);
            return (
              <li key={m.id} className="flex flex-wrap items-center gap-x-6 gap-y-2 py-3">
                <label className="flex min-w-48 flex-1 items-center gap-3">
                  <input type="checkbox" className="size-4 accent-[var(--club-primary)]" disabled={!editable} checked={!!r}
                    onChange={(e) => toggle(m, e.target.checked)} aria-label={`Prévenir ${m.display_name}`} />
                  <span>
                    <span className="font-semibold">{m.display_name}</span>
                    <span className="block text-sm text-steel">{m.roles?.name}{m.profiles?.email ? `, ${m.profiles.email}` : ''}</span>
                  </span>
                </label>
                {r ? (
                  <div className="flex flex-wrap gap-x-5 gap-y-2">
                    {box(r, 'on_restock', 'Réappro')}
                    {box(r, 'on_order_list', 'Commande')}
                    {box(r, 'by_push', 'Notification')}
                    {box(r, 'by_email', 'E-mail')}
                  </div>
                ) : <span className="text-sm text-steel">Pas prévenu</span>}
              </li>
            );
          })}
        </ul>
      ) : <p className="text-steel">Aucun responsable avec un compte : ajoutez-en dans Équipe et rôles.</p>}
    </>
  );
}
