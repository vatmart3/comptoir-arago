'use client';
import { useMemo, useState } from 'react';
import { PageHeader } from '@/components/GestionShell';
import { Badge, Modal, Notice, Section } from '@/components/gestion/kit';
import { Button, ErrorNote, Field, Input, Select, Spinner, cx } from '@/components/ui';
import { dateShort, permissionLabels } from '@/lib/format';
import { useSession } from '@/lib/session';
import { rpc, supabase } from '@/lib/supabase';
import { must } from '@/lib/useClubRefs';
import { useLoad } from '@/lib/useLoad';
import { DEMO } from '@/lib/demo/config';

interface Member {
  membership_id: string; profile_id: string; display_name: string; active: boolean; role_id: string;
  email: string | null; linked: boolean; has_pin: boolean; last_register_at: string | null; created_at: string;
}
interface Role {
  id: string; name: string; description: string | null; permissions: string[]; is_system: boolean;
  is_volunteer_default: boolean; sort_order: number;
}

const PERM_GROUPS: { title: string; perms: string[] }[] = [
  { title: 'À la caisse', perms: ['caisse', 'reappro_demander', 'casse_signaler', 'offerts'] },
  { title: 'Soirées et stock', perms: ['soirees', 'receptions', 'transferts', 'inventaires', 'stock_voir', 'commandes'] },
  { title: 'Gestion du club', perms: ['bilans', 'catalogue', 'equipe', 'reglages'] },
];
const PIN_RE = /^\d{4}$/;

export default function EquipePage() {
  const { clubId, can, membership } = useSession();
  const [tab, setTab] = useState<'membres' | 'roles'>('membres');
  const data = useLoad<{ members: Member[]; roles: Role[] }>(clubId && can('equipe') ? async () => {
    const [members, roles] = await Promise.all([
      rpc<Member[]>('team_overview', { p_club_id: clubId }),
      must<Role[]>(supabase().from('roles').select('*').eq('club_id', clubId).order('sort_order').order('name')),
    ]);
    return { members, roles };
  } : null, [clubId]);

  if (!can('equipe')) return <><PageHeader title="Équipe et rôles" /><Notice tone="warn">Votre rôle ne permet pas de gérer l&apos;équipe.</Notice></>;
  return (
    <>
      <PageHeader title="Équipe et rôles" sub="Qui peut encaisser, gérer le stock ou administrer le club." />
      <div role="tablist" aria-label="Rubriques" className="mb-6 flex gap-1 border-b border-mist">
        {([['membres', 'Membres'], ['roles', 'Rôles et permissions']] as const).map(([id, label]) => (
          <button key={id} role="tab" aria-selected={tab === id} onClick={() => setTab(id)}
            className={cx('-mb-px border-b-2 px-3 py-2 font-semibold', tab === id ? 'border-club text-night' : 'border-transparent text-steel hover:text-night')}>
            {label}
          </button>
        ))}
      </div>
      {data.error ? <ErrorNote>{data.error}</ErrorNote> : !data.data ? <Spinner /> : tab === 'membres'
        ? <Members clubId={clubId!} me={membership?.membership_id} members={data.data.members} roles={data.data.roles} reload={() => data.reload(true)} />
        : <Roles clubId={clubId!} members={data.data.members} roles={data.data.roles} reload={() => data.reload(true)} />}
    </>
  );
}

// ---------------------------------------------------------------- membres
function Members({ clubId, me, members, roles, reload }: { clubId: string; me?: string; members: Member[]; roles: Role[]; reload: () => void }) {
  const [adding, setAdding] = useState<'benevole' | 'compte' | null>(null);
  const [pinFor, setPinFor] = useState<Member | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [showInactive, setShowInactive] = useState(false);
  const roleById = useMemo(() => new Map(roles.map((r) => [r.id, r])), [roles]);

  const update = async (m: Member, patch: Partial<Pick<Member, 'role_id' | 'active'>>) => {
    setError(null);
    const { error: e } = await supabase().from('memberships').update(patch).eq('id', m.membership_id);
    if (e) setError(e.message.includes('administrateur') ? 'Le club doit garder au moins un administrateur actif.' : e.message);
    reload();
  };

  const active = members.filter((m) => m.active);
  const inactive = members.filter((m) => !m.active);
  const accounts = active.filter((m) => m.email || m.linked);
  const volunteers = active.filter((m) => !m.email && !m.linked);

  const row = (m: Member) => {
    const role = roleById.get(m.role_id);
    return (
      <li key={m.membership_id} className="flex flex-wrap items-center gap-x-4 gap-y-2 py-3">
        <div className="min-w-0 flex-1 basis-56">
          <p className="font-semibold">
            {m.display_name}{m.membership_id === me ? <span className="font-normal text-steel"> (vous)</span> : null}
          </p>
          <p className="flex flex-wrap gap-x-3 text-sm text-steel">
            {m.email ? <span>{m.email}</span> : null}
            {m.has_pin ? <span>PIN défini</span> : <span className="text-[#8a4b00]">Pas encore de PIN</span>}
            {m.last_register_at ? <span>dernière caisse le {dateShort(m.last_register_at)}</span> : null}
          </p>
        </div>
        <div className="w-52">
          <Select aria-label={`Rôle de ${m.display_name}`} value={m.role_id} disabled={!m.active}
            onChange={(e) => update(m, { role_id: e.target.value })}>
            {roles.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
          </Select>
        </div>
        <div className="flex gap-2 sm:w-60 sm:justify-end">
          {m.active && role?.permissions.includes('caisse') ? (
            <Button size="sm" variant="ghost" onClick={() => setPinFor(m)}>{m.has_pin ? 'Changer le PIN' : 'Définir le PIN'}</Button>
          ) : null}
          {m.membership_id !== me ? (
            <Button size="sm" variant="ghost" onClick={() => update(m, { active: !m.active })}>{m.active ? 'Désactiver' : 'Réactiver'}</Button>
          ) : null}
        </div>
      </li>
    );
  };

  return (
    <>
      {error ? <div className="mb-4"><Notice tone="ko">{error}</Notice></div> : null}
      <Section title="Bénévoles" aside={<Button size="sm" onClick={() => setAdding('benevole')}>Ajouter un bénévole</Button>}>
        <p className="mb-2 text-sm text-steel">
          Ils se connectent à une caisse avec leur prénom et leur PIN à 4 chiffres, en scannant le QR code de la caisse ou sur la tablette du club.
        </p>
        {volunteers.length ? <ul className="divide-y divide-mist">{volunteers.map(row)}</ul> : <p className="text-steel">Aucun bénévole pour l&apos;instant.</p>}
      </Section>
      <Section title="Comptes de gestion" aside={<Button size="sm" onClick={() => setAdding('compte')}>Ajouter un responsable</Button>}>
        <p className="mb-2 text-sm text-steel">Ils se connectent avec leur e-mail et leur mot de passe, et peuvent aussi encaisser avec un PIN.</p>
        <ul className="divide-y divide-mist">{accounts.map(row)}</ul>
      </Section>
      {inactive.length ? (
        <Section title="Membres désactivés" aside={
          <button type="button" className="font-semibold text-club hover:underline" onClick={() => setShowInactive((v) => !v)}>
            {showInactive ? 'Masquer' : `Afficher (${inactive.length})`}
          </button>}>
          {showInactive ? <ul className="divide-y divide-mist opacity-80">{inactive.map(row)}</ul> : null}
        </Section>
      ) : null}

      {adding === 'benevole' ? <AddVolunteer clubId={clubId} roles={roles} onClose={() => setAdding(null)} onDone={() => { setAdding(null); reload(); }} /> : null}
      {adding === 'compte' ? <InviteAccount clubId={clubId} roles={roles} onClose={() => setAdding(null)} onDone={reload} /> : null}
      {pinFor ? <PinDialog member={pinFor} onClose={() => setPinFor(null)} onDone={() => { setPinFor(null); reload(); }} /> : null}
    </>
  );
}

function PinInput({ value, onChange, label }: { value: string; onChange: (v: string) => void; label: string }) {
  return (
    <Field label={label} hint="4 chiffres">
      <Input inputMode="numeric" autoComplete="off" maxLength={4} value={value} className="w-32 text-center font-display text-2xl tracking-[.4em]"
        onChange={(e) => onChange(e.target.value.replace(/\D/g, '').slice(0, 4))} />
    </Field>
  );
}

function AddVolunteer({ clubId, roles, onClose, onDone }: { clubId: string; roles: Role[]; onClose: () => void; onDone: () => void }) {
  const [name, setName] = useState('');
  const [pin, setPin] = useState('');
  const [roleId, setRoleId] = useState(roles.find((r) => r.is_volunteer_default)?.id ?? roles[roles.length - 1]?.id ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const ok = name.trim().length >= 2 && PIN_RE.test(pin) && roleId;
  const submit = async () => {
    setBusy(true); setError(null);
    try {
      await rpc('create_volunteer', { p_club_id: clubId, p_display_name: name.trim(), p_pin: pin, p_role_id: roleId });
      onDone();
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      setError(/memberships_club_name_uq|duplicate/.test(msg) ? `Le prénom « ${name.trim()} » est déjà utilisé : ajoutez une initiale (ex. « ${name.trim()} B. »).` : msg);
    } finally { setBusy(false); }
  };
  return (
    <Modal open onClose={onClose} title="Ajouter un bénévole"
      footer={<><Button variant="ghost" onClick={onClose}>Annuler</Button><Button busy={busy} disabled={!ok} onClick={submit}>Ajouter le bénévole</Button></>}>
      <div className="flex flex-col gap-4">
        <Field label="Prénom" hint="Tel qu'il le tapera à la caisse. Ajoutez une initiale en cas d'homonyme.">
          <Input value={name} onChange={(e) => setName(e.target.value)} autoFocus />
        </Field>
        <PinInput label="PIN" value={pin} onChange={setPin} />
        <Field label="Rôle">
          <Select value={roleId} onChange={(e) => setRoleId(e.target.value)}>
            {roles.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
          </Select>
        </Field>
        <p className="text-sm text-steel">Vous pouvez aussi laisser les bénévoles s&apos;inscrire seuls à leur première connexion (Réglages du club).</p>
        {error ? <ErrorNote>{error}</ErrorNote> : null}
      </div>
    </Modal>
  );
}

function InviteAccount({ clubId, roles, onClose, onDone }: { clubId: string; roles: Role[]; onClose: () => void; onDone: () => void }) {
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [roleId, setRoleId] = useState(roles.find((r) => !r.is_system && !r.is_volunteer_default)?.id ?? roles[0]?.id ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<{ existed: boolean } | null>(null);
  const ok = name.trim().length >= 2 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim()) && password.length >= 8 && roleId;
  const submit = async () => {
    setBusy(true); setError(null);
    try {
      const token = (await supabase().auth.getSession()).data.session?.access_token;
      if (DEMO) {
        const r = await import('@/lib/demo/server').then((m) => m.demoInvite(token, { club_id: clubId!, display_name: name, email, role_id: roleId, password }));
        setDone({ existed: r.account_existed }); onDone(); return;
      }
      const res = await fetch('/api/equipe/inviter', {
        method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
        body: JSON.stringify({ club_id: clubId, display_name: name.trim(), email: email.trim(), role_id: roleId, password }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error ?? `Erreur ${res.status}`);
      setDone({ existed: !!body.account_existed });
      onDone();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally { setBusy(false); }
  };
  if (done) {
    return (
      <Modal open onClose={onClose} title="Responsable ajouté" footer={<Button onClick={onClose}>Terminé</Button>}>
        {done.existed ? (
          <p>{name.trim()} avait déjà un compte COMPTOIR : il ou elle se connecte avec son mot de passe habituel et retrouve votre club.</p>
        ) : (
          <div className="flex flex-col gap-3">
            <p>Transmettez ces informations à {name.trim()} :</p>
            <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 rounded-xl bg-mist/60 px-4 py-3">
              <dt className="text-steel">Adresse</dt><dd className="font-semibold">{typeof window !== 'undefined' ? `${location.origin}/connexion` : '/connexion'}</dd>
              <dt className="text-steel">E-mail</dt><dd className="font-semibold">{email.trim()}</dd>
              <dt className="text-steel">Mot de passe</dt><dd className="font-semibold">{password}</dd>
            </dl>
            <p className="text-sm text-steel">Il ou elle pourra le changer avec « Mot de passe oublié » sur l&apos;écran de connexion.</p>
          </div>
        )}
      </Modal>
    );
  }
  return (
    <Modal open onClose={onClose} title="Ajouter un responsable"
      footer={<><Button variant="ghost" onClick={onClose}>Annuler</Button><Button busy={busy} disabled={!ok} onClick={submit}>Créer l&apos;accès</Button></>}>
      <div className="flex flex-col gap-4">
        <Field label="Prénom"><Input value={name} onChange={(e) => setName(e.target.value)} autoFocus /></Field>
        <Field label="E-mail"><Input type="email" autoComplete="off" value={email} onChange={(e) => setEmail(e.target.value)} /></Field>
        <Field label="Mot de passe provisoire" hint="8 caractères minimum. Ignoré si l'adresse a déjà un compte.">
          <Input autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} />
        </Field>
        <Field label="Rôle">
          <Select value={roleId} onChange={(e) => setRoleId(e.target.value)}>
            {roles.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
          </Select>
        </Field>
        {error ? <ErrorNote>{error}</ErrorNote> : null}
      </div>
    </Modal>
  );
}

function PinDialog({ member, onClose, onDone }: { member: Member; onClose: () => void; onDone: () => void }) {
  const [pin, setPin] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submit = async () => {
    setBusy(true); setError(null);
    try { await rpc('set_member_pin', { p_membership_id: member.membership_id, p_pin: pin }); onDone(); }
    catch (e) { setError(e instanceof Error ? e.message : String(e)); }
    finally { setBusy(false); }
  };
  return (
    <Modal open onClose={onClose} title={`PIN de ${member.display_name}`}
      footer={<><Button variant="ghost" onClick={onClose}>Annuler</Button><Button busy={busy} disabled={!PIN_RE.test(pin)} onClick={submit}>Enregistrer le PIN</Button></>}>
      <PinInput label="Nouveau PIN" value={pin} onChange={setPin} />
      <p className="mt-3 text-sm text-steel">Communiquez-le de vive voix. L&apos;ancien PIN ne fonctionnera plus.</p>
      {error ? <div className="mt-3"><ErrorNote>{error}</ErrorNote></div> : null}
    </Modal>
  );
}

// ---------------------------------------------------------------- rôles
function Roles({ clubId, members, roles, reload }: { clubId: string; members: Member[]; roles: Role[]; reload: () => void }) {
  const [editing, setEditing] = useState<Role | 'new' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const count = (id: string) => members.filter((m) => m.active && m.role_id === id).length;

  const makeDefault = async (r: Role) => {
    setError(null);
    const sb = supabase();
    const a = await sb.from('roles').update({ is_volunteer_default: false }).eq('club_id', clubId).neq('id', r.id);
    const b = a.error ? a : await sb.from('roles').update({ is_volunteer_default: true }).eq('id', r.id);
    if (b.error) setError(b.error.message);
    reload();
  };
  const remove = async (r: Role) => {
    if (!confirm(`Supprimer le rôle « ${r.name} » ?`)) return;
    setError(null);
    const { error: e } = await supabase().from('roles').delete().eq('id', r.id);
    if (e) setError(/foreign key|memberships/.test(e.message) ? 'Des membres (même désactivés) ont encore ce rôle : changez-leur de rôle d\'abord.' : e.message);
    reload();
  };

  return (
    <>
      {error ? <div className="mb-4"><Notice tone="ko">{error}</Notice></div> : null}
      <Section title="Rôles" aside={<Button size="sm" onClick={() => setEditing('new')}>Nouveau rôle</Button>}>
        <ul className="divide-y divide-mist">
          {roles.map((r) => (
            <li key={r.id} className="flex flex-wrap items-start justify-between gap-x-6 gap-y-3 py-4">
              <div className="min-w-0 flex-1 basis-72">
                <p className="flex flex-wrap items-center gap-2">
                  <span className="font-display text-2xl font-bold leading-none">{r.name}</span>
                  {r.is_system ? <Badge>Tous les droits</Badge> : null}
                  {r.is_volunteer_default ? <Badge tone="ok">Nouveaux bénévoles</Badge> : null}
                  <span className="text-sm text-steel">{count(r.id)} membre{count(r.id) > 1 ? 's' : ''}</span>
                </p>
                {r.description ? <p className="mt-1 text-sm text-steel">{r.description}</p> : null}
                <p className="mt-2 text-sm">{r.permissions.map((p) => permissionLabels[p] ?? p).join(', ') || 'Aucune permission'}</p>
              </div>
              {!r.is_system ? (
                <div className="flex flex-wrap gap-2">
                  {!r.is_volunteer_default && r.permissions.includes('caisse') ? (
                    <Button size="sm" variant="ghost" onClick={() => makeDefault(r)}>Rôle des nouveaux bénévoles</Button>
                  ) : null}
                  <Button size="sm" variant="ghost" onClick={() => setEditing(r)}>Modifier</Button>
                  {!r.is_volunteer_default ? <Button size="sm" variant="ghost" onClick={() => remove(r)}>Supprimer</Button> : null}
                </div>
              ) : null}
            </li>
          ))}
        </ul>
      </Section>
      {editing ? <RoleDialog clubId={clubId} role={editing === 'new' ? null : editing} nextOrder={roles.length}
        onClose={() => setEditing(null)} onDone={() => { setEditing(null); reload(); }} /> : null}
    </>
  );
}

function RoleDialog({ clubId, role, nextOrder, onClose, onDone }: { clubId: string; role: Role | null; nextOrder: number; onClose: () => void; onDone: () => void }) {
  const [name, setName] = useState(role?.name ?? '');
  const [description, setDescription] = useState(role?.description ?? '');
  const [perms, setPerms] = useState<string[]>(role?.permissions ?? ['caisse']);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const toggle = (p: string) => setPerms((x) => (x.includes(p) ? x.filter((y) => y !== p) : [...x, p]));
  const submit = async () => {
    setBusy(true); setError(null);
    const row = { name: name.trim(), description: description.trim() || null, permissions: perms };
    const sb = supabase();
    const { error: e } = role
      ? await sb.from('roles').update(row).eq('id', role.id)
      : await sb.from('roles').insert({ ...row, club_id: clubId, sort_order: nextOrder });
    setBusy(false);
    if (e) setError(/roles_club_id_name_key|duplicate/.test(e.message) ? 'Un rôle porte déjà ce nom.' : e.message);
    else onDone();
  };
  return (
    <Modal open onClose={onClose} title={role ? `Rôle « ${role.name} »` : 'Nouveau rôle'} wide
      footer={<><Button variant="ghost" onClick={onClose}>Annuler</Button><Button busy={busy} disabled={name.trim().length < 2} onClick={submit}>Enregistrer le rôle</Button></>}>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Nom du rôle"><Input value={name} onChange={(e) => setName(e.target.value)} autoFocus /></Field>
        <Field label="Description"><Input value={description} onChange={(e) => setDescription(e.target.value)} placeholder="Ex. : trésorier, chef de buvette" /></Field>
      </div>
      <div className="mt-5 grid gap-5 sm:grid-cols-3">
        {PERM_GROUPS.map((g) => (
          <fieldset key={g.title}>
            <legend className="mb-2 font-semibold">{g.title}</legend>
            <div className="flex flex-col gap-2">
              {g.perms.map((p) => (
                <label key={p} className="flex items-start gap-2 text-sm">
                  <input type="checkbox" className="mt-0.5 size-4 accent-[var(--club-primary)]" checked={perms.includes(p)} onChange={() => toggle(p)} />
                  <span>{permissionLabels[p] ?? p}</span>
                </label>
              ))}
            </div>
          </fieldset>
        ))}
      </div>
      {perms.includes('equipe') ? (
        <div className="mt-4"><Notice tone="warn">« Utilisateurs et rôles » permet de modifier tous les rôles, y compris le sien : réservez-le au bureau.</Notice></div>
      ) : null}
      {error ? <div className="mt-3"><ErrorNote>{error}</ErrorNote></div> : null}
    </Modal>
  );
}
