'use client';
import { useState } from 'react';
import { Notice, Section } from '@/components/gestion/kit';
import { Button, ClubMark, ErrorNote, Field, Input, Select, Spinner } from '@/components/ui';
import { compressImage } from '@/lib/image';
import { paletteFromImage, type Palette } from '@/lib/palette';
import { applyBrand, useSession } from '@/lib/session';
import { supabase } from '@/lib/supabase';
import { must } from '@/lib/useClubRefs';
import { useLoad } from '@/lib/useLoad';
import type { Settings } from '@/lib/types';
import { DEMO } from '@/lib/demo/config';

interface Club { id: string; name: string; short_name: string; city: string | null; color_primary: string; color_secondary: string; color_accent: string; logo_url: string | null }

const MONTHS = ['janvier', 'février', 'mars', 'avril', 'mai', 'juin', 'juillet', 'août', 'septembre', 'octobre', 'novembre', 'décembre'];
const HEX = /^#[0-9a-fA-F]{6}$/;

// contraste WCAG entre deux couleurs hexadécimales
function luminance(hex: string) {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
export function contrast(a: string, b: string) {
  if (!HEX.test(a) || !HEX.test(b)) return 21;
  const [x, y] = [luminance(a), luminance(b)].sort((p, q) => q - p);
  return (x + 0.05) / (y + 0.05);
}

/** Nom, ville, couleurs et logo du club. */
export function ClubIdentity({ clubId, editable }: { clubId: string; editable: boolean }) {
  const { refresh } = useSession();
  const data = useLoad<Club>(() => must<Club>(supabase().from('clubs')
    .select('id, name, short_name, city, color_primary, color_secondary, color_accent, logo_url').eq('id', clubId).single()), [clubId]);
  if (data.error) return <ErrorNote>{data.error}</ErrorNote>;
  if (!data.data) return <Spinner />;
  return <IdentityForm key={data.data.id} club={data.data} editable={editable} onSaved={async () => { await data.reload(true); await refresh(); }} />;
}

function IdentityForm({ club, editable, onSaved }: { club: Club; editable: boolean; onSaved: () => Promise<void> }) {
  const [f, setF] = useState(club);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ tone: 'ok' | 'ko'; text: string } | null>(null);
  const [suggested, setSuggested] = useState<Palette | null>(null);
  const set = <K extends keyof Club>(k: K, v: Club[K]) => { setF((x) => ({ ...x, [k]: v })); setMsg(null); };
  const ratio = contrast(f.color_primary, f.color_secondary);
  const valid = f.name.trim().length >= 2 && f.short_name.trim().length >= 1 && [f.color_primary, f.color_secondary, f.color_accent].every((c) => HEX.test(c));
  const dirty = JSON.stringify(f) !== JSON.stringify(club);

  const save = async () => {
    setBusy(true); setMsg(null);
    const { error } = await supabase().from('clubs').update({
      name: f.name.trim(), short_name: f.short_name.trim(), city: f.city?.trim() || null,
      color_primary: f.color_primary.toUpperCase(), color_secondary: f.color_secondary.toUpperCase(), color_accent: f.color_accent.toUpperCase(),
      logo_url: f.logo_url,
    }).eq('id', club.id);
    setBusy(false);
    if (error) { setMsg({ tone: 'ko', text: error.message }); return; }
    applyBrand(f);
    setMsg({ tone: 'ok', text: 'Identité du club enregistrée.' });
    await onSaved();
  };

  const upload = async (file: File | undefined) => {
    if (!file) return;
    setBusy(true); setMsg(null);
    // palette tirée du logo, proposée même si l'envoi échoue
    paletteFromImage(file).then(setSuggested);
    try {
      const isSvg = file.type === 'image/svg+xml';
      const blob = isSvg ? file : await compressImage(file, 512, 0.9);
      const path = `${club.id}/logo-${Date.now()}.${isSvg ? 'svg' : 'jpg'}`;
      if (DEMO) {
        // démo : pas de stockage de fichiers, le logo est gardé dans la fiche du club
        set('logo_url', await new Promise<string>((ok, ko) => { const r = new FileReader(); r.onload = () => ok(String(r.result)); r.onerror = () => ko(r.error); r.readAsDataURL(blob); }));
        return;
      }
      const sb = supabase();
      const { error } = await sb.storage.from('logos').upload(path, blob, { contentType: isSvg ? 'image/svg+xml' : 'image/jpeg', upsert: true });
      if (error) throw error;
      set('logo_url', sb.storage.from('logos').getPublicUrl(path).data.publicUrl);
    } catch (e) {
      setMsg({ tone: 'ko', text: `Le logo n'a pas pu être envoyé (${e instanceof Error ? e.message : String(e)}). Réessayez avec une image PNG ou JPEG.` });
    } finally { setBusy(false); }
  };

  const color = (k: 'color_primary' | 'color_secondary' | 'color_accent', label: string, hint: string) => (
    <Field label={label} hint={hint}>
      <div className="flex items-center gap-2">
        <input type="color" aria-label={`${label} (nuancier)`} value={HEX.test(f[k]) ? f[k] : '#000000'} disabled={!editable}
          onChange={(e) => set(k, e.target.value.toUpperCase())} className="h-11 w-12 shrink-0 cursor-pointer rounded-lg border border-mist bg-white p-1" />
        <Input aria-label={label} value={f[k]} disabled={!editable} onChange={(e) => set(k, e.target.value.trim())} className="w-28 font-mono uppercase" maxLength={7} />
      </div>
    </Field>
  );

  return (
    <div className="grid gap-8 lg:grid-cols-[1fr_300px]">
      <div className="flex flex-col gap-4">
        <div className="grid gap-4 sm:grid-cols-[2fr_1fr_1fr]">
          <Field label="Nom du club"><Input value={f.name} disabled={!editable} onChange={(e) => set('name', e.target.value)} /></Field>
          <Field label="Nom court" hint="Sur les tickets et l'icône"><Input value={f.short_name} maxLength={16} disabled={!editable} onChange={(e) => set('short_name', e.target.value)} /></Field>
          <Field label="Ville"><Input value={f.city ?? ''} disabled={!editable} onChange={(e) => set('city', e.target.value)} /></Field>
        </div>
        <div className="grid gap-4 sm:grid-cols-3">
          {color('color_primary', 'Couleur principale', 'Boutons, en-têtes')}
          {color('color_secondary', 'Couleur du texte', 'Texte posé sur la couleur principale')}
          {color('color_accent', "Couleur d'accent", 'Liserés, mises en avant')}
        </div>
        {ratio < 4.5 ? (
          <Notice tone="warn">Le texte se lira mal sur la couleur principale (contraste {ratio.toFixed(1).replace('.', ',')} : 1, il faut au moins 4,5). Éclaircissez ou foncez l&apos;une des deux.</Notice>
        ) : null}
        <div className="flex flex-wrap items-center gap-3">
          <span className="font-semibold">Logo</span>
          {editable ? (
            <label className="inline-flex h-9 cursor-pointer items-center rounded-xl px-3 text-sm font-semibold ring-1 ring-current/25 hover:bg-current/5">
              {f.logo_url ? 'Remplacer le logo' : 'Ajouter un logo'}
              <input type="file" accept="image/png,image/jpeg,image/webp,image/svg+xml" className="sr-only" onChange={(e) => upload(e.target.files?.[0])} />
            </label>
          ) : null}
          {editable && f.logo_url ? <Button size="sm" variant="ghost" onClick={() => set('logo_url', null)}>Retirer le logo</Button> : null}
          <span className="text-sm text-steel">PNG carré conseillé, fond transparent.</span>
        </div>
        {suggested && editable ? (
          <div className="flex flex-wrap items-center gap-3 rounded-xl bg-mist/60 px-4 py-3">
            <span className="text-sm">Couleurs du logo</span>
            <span className="flex gap-1.5" aria-hidden>
              {[suggested.primary, suggested.secondary, suggested.accent].map((c, i) => (
                <span key={i} className="size-7 rounded-md ring-1 ring-night/15" style={{ background: c }} />
              ))}
            </span>
            <Button size="sm" variant="ghost" onClick={() => {
              setF((x) => ({ ...x, color_primary: suggested.primary, color_secondary: suggested.secondary, color_accent: suggested.accent }));
              setSuggested(null);
            }}>Utiliser ces couleurs</Button>
          </div>
        ) : null}
        {msg ? <Notice tone={msg.tone}>{msg.text}</Notice> : null}
        {editable ? (
          <div><Button busy={busy} disabled={!valid || !dirty} onClick={save}>Enregistrer l&apos;identité</Button></div>
        ) : null}
      </div>

      <div aria-label="Aperçu" className="self-start overflow-hidden rounded-2xl ring-1 ring-mist">
        <div className="flex items-center gap-3 bg-night p-4 text-chalk">
          <ClubMark brand={f} size={44} />
          <div className="min-w-0">
            <p className="font-display text-2xl font-extrabold leading-none">COMPTOIR</p>
            <p className="truncate text-xs text-steel">{f.name}</p>
          </div>
        </div>
        <div className="flex flex-col gap-3 bg-white p-4">
          <p className="text-sm text-steel">Aperçu</p>
          <span className="rounded-xl px-4 py-2.5 text-center font-semibold" style={{ background: f.color_primary, color: f.color_secondary }}>Encaisser 12,50 €</span>
          <span className="h-1.5 rounded-full" style={{ background: f.color_accent }} />
        </div>
      </div>
    </div>
  );
}

/** Paramètres de fonctionnement de la buvette. */
export function BuvetteSettings({ clubId, editable }: { clubId: string; editable: boolean }) {
  const data = useLoad<Settings>(() => must<Settings>(supabase().from('settings').select('*').eq('club_id', clubId).single()), [clubId]);
  if (data.error) return <ErrorNote>{data.error}</ErrorNote>;
  if (!data.data) return <Spinner />;
  return <SettingsForm key={data.data.club_id} s={data.data} editable={editable} onSaved={() => data.reload(true)} />;
}

function SettingsForm({ s, editable, onSaved }: { s: Settings; editable: boolean; onSaved: () => void }) {
  const [f, setF] = useState({
    draft_loss_pct: String(s.draft_loss_pct), cancel_window_minutes: String(s.cancel_window_minutes),
    dlc_alert_days: String(s.dlc_alert_days), order_coverage_matches: String(s.order_coverage_matches),
    season_start_month: String(s.season_start_month), cash_shortcuts: s.cash_shortcuts.join(', '),
    allow_volunteer_self_signup: s.allow_volunteer_self_signup,
  });
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ tone: 'ok' | 'ko'; text: string } | null>(null);
  const set = (k: keyof typeof f, v: string | boolean) => { setF((x) => ({ ...x, [k]: v })); setMsg(null); };
  const n = (v: string) => Number(v.replace(',', '.'));
  const shortcuts = f.cash_shortcuts.split(/[\s,;]+/).filter(Boolean).map(Number);

  const problems: string[] = [];
  if (!(n(f.draft_loss_pct) >= 0 && n(f.draft_loss_pct) < 50)) problems.push('La perte pression doit être comprise entre 0 et 49 %.');
  if (!(Number.isInteger(n(f.cancel_window_minutes)) && n(f.cancel_window_minutes) >= 0 && n(f.cancel_window_minutes) <= 60)) problems.push("Le délai d'annulation doit être un nombre entier de minutes entre 0 et 60.");
  if (!(Number.isInteger(n(f.dlc_alert_days)) && n(f.dlc_alert_days) >= 0)) problems.push("L'alerte DLC doit être un nombre entier de jours.");
  if (!(n(f.order_coverage_matches) > 0 && n(f.order_coverage_matches) < 100)) problems.push('La couverture de commande doit être positive.');
  if (!shortcuts.length || shortcuts.some((x) => !Number.isInteger(x) || x <= 0 || x > 500)) problems.push('Billets rapides : des montants entiers en euros, séparés par des virgules (ex. 5, 10, 20, 50).');

  const save = async () => {
    setBusy(true); setMsg(null);
    const { error } = await supabase().from('settings').update({
      draft_loss_pct: n(f.draft_loss_pct), cancel_window_minutes: n(f.cancel_window_minutes), dlc_alert_days: n(f.dlc_alert_days),
      order_coverage_matches: n(f.order_coverage_matches), season_start_month: Number(f.season_start_month),
      cash_shortcuts: [...new Set(shortcuts)].sort((a, b) => a - b), allow_volunteer_self_signup: f.allow_volunteer_self_signup,
      updated_at: new Date().toISOString(),
    }).eq('club_id', s.club_id);
    setBusy(false);
    if (error) setMsg({ tone: 'ko', text: error.message });
    else { setMsg({ tone: 'ok', text: 'Réglages enregistrés.' }); onSaved(); }
  };

  const num = (k: keyof typeof f, label: string, hint: string, suffix: string) => (
    <Field label={label} hint={hint}>
      <div className="flex items-center gap-2">
        <Input aria-label={label} inputMode="decimal" className="w-24 text-right" disabled={!editable} value={String(f[k])} onChange={(e) => set(k, e.target.value)} />
        <span className="text-steel">{suffix}</span>
      </div>
    </Field>
  );

  return (
    <div className="flex flex-col gap-5">
      <div className="grid gap-x-6 gap-y-5 sm:grid-cols-2 xl:grid-cols-3">
        {num('draft_loss_pct', 'Perte pression', 'Mousse et purges, ajoutées à chaque bière tirée', '%')}
        {num('cancel_window_minutes', "Délai pour annuler un ticket", 'Au-delà, seul un responsable peut annuler', 'min')}
        {num('dlc_alert_days', 'Alerte date limite (DLC)', 'Prévenir avant la date de péremption', 'jours')}
        {num('order_coverage_matches', 'Liste de commande', 'Stock visé après livraison', 'matchs')}
        <Field label="Début de saison" hint="Pour les totaux « saison » du tableau de bord">
          <Select value={f.season_start_month} disabled={!editable} onChange={(e) => set('season_start_month', e.target.value)}>
            {MONTHS.map((m, i) => <option key={m} value={i + 1}>{m}</option>)}
          </Select>
        </Field>
        <Field label="Billets rapides à la caisse" hint="Montants proposés pour rendre la monnaie">
          <Input disabled={!editable} value={f.cash_shortcuts} onChange={(e) => set('cash_shortcuts', e.target.value)} />
        </Field>
      </div>
      <label className="flex items-start gap-3">
        <input type="checkbox" className="mt-1 size-4 accent-[var(--club-primary)]" disabled={!editable}
          checked={f.allow_volunteer_self_signup} onChange={(e) => set('allow_volunteer_self_signup', e.target.checked)} />
        <span>
          <span className="font-semibold">Inscription libre des bénévoles</span>
          <span className="block text-sm text-steel">Un prénom inconnu peut rejoindre une caisse ouverte en choisissant son PIN. Sinon, ajoutez chaque bénévole dans Équipe et rôles.</span>
        </span>
      </label>
      {problems.length ? <Notice tone="warn">{problems.join(' ')}</Notice> : null}
      {msg ? <Notice tone={msg.tone}>{msg.text}</Notice> : null}
      {editable ? <div><Button busy={busy} disabled={problems.length > 0} onClick={save}>Enregistrer les réglages</Button></div> : null}
    </div>
  );
}

export function SettingsSection({ id, title, sub, children }: { id: string; title: string; sub?: string; children: React.ReactNode }) {
  return (
    <div id={id} className="scroll-mt-20">
      <Section title={title} aside={sub}>{children}</Section>
    </div>
  );
}
