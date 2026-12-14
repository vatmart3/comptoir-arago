'use client';
import { PageHeader } from '@/components/GestionShell';
import { BuvetteSettings, ClubIdentity, SettingsSection } from '@/components/reglages/ClubSettings';
import { LieuxCaisses } from '@/components/reglages/LieuxCaisses';
import { AlertRecipients, Suppliers, Tablets } from '@/components/reglages/OtherSettings';
import { Spinner } from '@/components/ui';
import { useSession } from '@/lib/session';

const SECTIONS = [
  { id: 'identite', label: 'Identité' },
  { id: 'buvette', label: 'Buvette' },
  { id: 'lieux', label: 'Lieux et caisses' },
  { id: 'fournisseurs', label: 'Fournisseurs' },
  { id: 'tablettes', label: 'Tablettes' },
  { id: 'alertes', label: 'Alertes' },
];

export default function ReglagesPage() {
  const { clubId, can } = useSession();
  if (!clubId) return <Spinner />;
  const editable = can('reglages');
  return (
    <>
      <PageHeader title="Réglages du club" sub="Identité, fonctionnement de la buvette, lieux, fournisseurs et alertes." />
      <nav aria-label="Rubriques des réglages" className="no-print mb-8 flex flex-wrap gap-x-4 gap-y-2 text-sm font-semibold">
        {SECTIONS.map((s) => <a key={s.id} href={`#${s.id}`} className="text-club hover:underline">{s.label}</a>)}
      </nav>

      <SettingsSection id="identite" title="Identité du club"><ClubIdentity clubId={clubId} editable={editable} /></SettingsSection>
      <SettingsSection id="buvette" title="Fonctionnement de la buvette"><BuvetteSettings clubId={clubId} editable={editable} /></SettingsSection>
      <div id="lieux" className="scroll-mt-20"><LieuxCaisses clubId={clubId} editable={editable} /></div>
      <SettingsSection id="fournisseurs" title="Fournisseurs" sub="Utilisés par les réceptions et la liste de commande.">
        <Suppliers clubId={clubId} editable={can('commandes') || can('receptions')} />
      </SettingsSection>
      <SettingsSection id="tablettes" title="Tablettes du club"><Tablets clubId={clubId} editable={editable} /></SettingsSection>
      <SettingsSection id="alertes" title="Qui est prévenu ?"><AlertRecipients clubId={clubId} editable={editable} /></SettingsSection>
    </>
  );
}
