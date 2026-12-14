'use client';
import { useState } from 'react';
import { Badge, Notice, Section } from '@/components/gestion/kit';
import { Button, Input, Select, Spinner } from '@/components/ui';
import { uuid } from '@/lib/format';
import { supabase } from '@/lib/supabase';
import { must } from '@/lib/useClubRefs';
import { useLoad } from '@/lib/useLoad';
import type { Location, Register } from '@/lib/types';

interface Data {
  locations: Location[]; registers: Register[];
  stocked: Record<string, number>; // nombre d'articles non nuls par lieu
  openRegisters: Set<string>;
}

/** Lieux de stock (réserve, comptoirs) et caisses rattachées à un comptoir. */
export function LieuxCaisses({ clubId, editable }: { clubId: string; editable: boolean }) {
  const data = useLoad<Data>(async () => {
    const sb = supabase();
    const [locations, registers, levels, sessions] = await Promise.all([
      must<Location[]>(sb.from('locations').select('*').eq('club_id', clubId).order('sort_order').order('created_at')),
      must<Register[]>(sb.from('registers').select('*').eq('club_id', clubId).order('sort_order').order('created_at')),
      must<{ location_id: string; quantity: number }[]>(sb.from('stock_levels').select('location_id, quantity').eq('club_id', clubId)),
      must<{ register_id: string }[]>(sb.from('register_sessions').select('register_id').eq('club_id', clubId).eq('status', 'ouverte')),
    ]);
    const stocked: Record<string, number> = {};
    for (const l of levels) if (Math.abs(Number(l.quantity)) > 0.0001) stocked[l.location_id] = (stocked[l.location_id] ?? 0) + 1;
    return { locations, registers, stocked, openRegisters: new Set(sessions.map((s) => s.register_id)) };
  }, [clubId]);
  const [err, setErr] = useState<string | null>(null);
  const [showArchived, setShowArchived] = useState(false);

  const run = async (fn: () => PromiseLike<{ error: { message: string } | null }>) => {
    setErr(null);
    const { error } = await fn();
    if (error) setErr(error.message);
    await data.reload(true);
  };
  if (!data.data) return data.error ? <Notice tone="ko">{data.error}</Notice> : <Spinner />;
  const d = data.data;
  const activeLocs = d.locations.filter((l) => !l.archived);
  const counters = activeLocs.filter((l) => l.kind === 'comptoir');
  const reserves = activeLocs.filter((l) => l.kind === 'reserve');
  const locs = d.locations.filter((l) => showArchived || !l.archived);
  const regs = d.registers.filter((r) => showArchived || !r.archived);
  const nextOrder = (rows: { sort_order: number }[]) => Math.max(0, ...rows.map((r) => r.sort_order)) + 1;

  return (
    <>
      {err ? <div className="mb-4"><Notice tone="ko">{err}</Notice></div> : null}
      <label className="mb-4 flex items-center gap-2 text-sm text-steel">
        <input type="checkbox" checked={showArchived} onChange={(e) => setShowArchived(e.target.checked)} /> Afficher les éléments archivés
      </label>

      <Section title="Lieux de stock" aside="La réserve reçoit les livraisons ; chaque comptoir a son propre stock.">
        <ul className="divide-y divide-mist rounded-2xl bg-white ring-1 ring-mist">
          {locs.map((l) => {
            const n = d.stocked[l.id] ?? 0;
            const lastReserve = l.kind === 'reserve' && reserves.length <= 1;
            const block = n ? `Encore ${n} article${n > 1 ? 's' : ''} en stock : transférez-les d'abord.`
              : lastReserve ? 'Il faut au moins une réserve.'
              : d.registers.some((r) => !r.archived && r.location_id === l.id) ? 'Des caisses y sont rattachées : déplacez-les d\'abord.' : null;
            return (
              <Row key={l.id} name={l.name} archived={l.archived} editable={editable} label={`Nom du lieu ${l.name}`}
                badge={<Badge>{l.kind === 'reserve' ? 'Réserve' : 'Comptoir'}</Badge>}
                detail={n ? `${n} article${n > 1 ? 's' : ''} en stock` : 'Vide'}
                archiveBlock={block}
                onRename={(name) => run(() => supabase().from('locations').update({ name }).eq('id', l.id))}
                onArchive={(archived) => run(() => supabase().from('locations').update({ archived }).eq('id', l.id))} />
            );
          })}
        </ul>
        {editable ? <AddRow placeholder="Nom du nouveau comptoir (ex. Buvette tribune sud)" label="Ajouter un comptoir"
          onAdd={(name) => run(() => supabase().from('locations').insert({ id: uuid(), club_id: clubId, name, kind: 'comptoir', sort_order: nextOrder(d.locations) }))} /> : null}
      </Section>

      <Section title="Caisses" aside="Une caisse encaisse sur le stock du comptoir auquel elle est rattachée.">
        <ul className="divide-y divide-mist rounded-2xl bg-white ring-1 ring-mist">
          {regs.map((r) => (
            <Row key={r.id} name={r.name} archived={r.archived} editable={editable} label={`Nom de la caisse ${r.name}`}
              badge={d.openRegisters.has(r.id) ? <Badge tone="live">Ouverte</Badge> : null}
              detail={
                <Select value={r.location_id} disabled={!editable || r.archived || d.openRegisters.has(r.id)} className="h-9 w-52" aria-label={`Comptoir de ${r.name}`}
                  title={d.openRegisters.has(r.id) ? 'Clôturez la caisse avant de la déplacer' : undefined}
                  onChange={(e) => run(() => supabase().from('registers').update({ location_id: e.target.value }).eq('id', r.id))}>
                  {counters.concat(d.locations.filter((l) => l.id === r.location_id && (l.archived || l.kind !== 'comptoir'))).map((l) =>
                    <option key={l.id} value={l.id}>{l.name}</option>)}
                </Select>}
              archiveBlock={d.openRegisters.has(r.id) ? 'Cette caisse est ouverte : clôturez-la d\'abord.' : null}
              onRename={(name) => run(() => supabase().from('registers').update({ name }).eq('id', r.id))}
              onArchive={(archived) => run(() => supabase().from('registers').update({ archived }).eq('id', r.id))} />
          ))}
        </ul>
        {editable && counters.length ? <AddRow placeholder={`Nom de la nouvelle caisse (ex. Caisse ${d.registers.length + 1})`} label="Ajouter une caisse"
          onAdd={(name) => run(() => supabase().from('registers').insert({ id: uuid(), club_id: clubId, name, location_id: counters[0].id, sort_order: nextOrder(d.registers) }))} /> : null}
      </Section>
    </>
  );
}

function Row({ name, archived, editable, label, badge, detail, archiveBlock, onRename, onArchive }: {
  name: string; archived: boolean; editable: boolean; label: string; badge: React.ReactNode; detail: React.ReactNode;
  archiveBlock: string | null; onRename: (n: string) => Promise<void>; onArchive: (a: boolean) => Promise<void>;
}) {
  const [value, setValue] = useState(name);
  const [busy, setBusy] = useState(false);
  const [why, setWhy] = useState<string | null>(null);
  const dirty = value.trim() && value.trim() !== name;
  const act = async (fn: () => Promise<void>) => { setBusy(true); try { await fn(); } finally { setBusy(false); } };
  return (
    <li className="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3">
      <Input value={value} onChange={(e) => setValue(e.target.value)} disabled={!editable || archived} aria-label={label}
        className="h-10 max-w-72 font-semibold" onKeyDown={(e) => { if (e.key === 'Enter' && dirty) act(() => onRename(value.trim())); }} />
      {badge}
      {archived ? <Badge>Archivé</Badge> : null}
      <span className="text-sm text-steel">{detail}</span>
      {editable ? (
        <div className="ml-auto flex items-center gap-2">
          {dirty ? <Button size="sm" busy={busy} onClick={() => act(() => onRename(value.trim()))}>Enregistrer</Button> : null}
          {archived ? <Button size="sm" variant="ghost" onClick={() => act(() => onArchive(false))}>Restaurer</Button>
            : <Button size="sm" variant="ghost" onClick={() => (archiveBlock ? setWhy(archiveBlock) : act(() => onArchive(true)))}>Archiver</Button>}
        </div>
      ) : null}
      {why ? <p className="basis-full text-sm text-[#a85a00]" role="status">{why}</p> : null}
    </li>
  );
}

function AddRow({ placeholder, label, onAdd }: { placeholder: string; label: string; onAdd: (name: string) => Promise<void> }) {
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const add = async () => {
    if (!name.trim()) return;
    setBusy(true);
    try { await onAdd(name.trim()); setName(''); } finally { setBusy(false); }
  };
  return (
    <div className="mt-3 flex flex-wrap gap-2">
      <Input value={name} onChange={(e) => setName(e.target.value)} placeholder={placeholder} aria-label={placeholder} className="max-w-md"
        onKeyDown={(e) => { if (e.key === 'Enter') add(); }} />
      <Button variant="ghost" busy={busy} disabled={!name.trim()} onClick={add}>{label}</Button>
    </div>
  );
}
