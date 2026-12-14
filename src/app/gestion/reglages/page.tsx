'use client';
import { PageHeader } from '@/components/GestionShell';
import { LieuxCaisses } from '@/components/reglages/LieuxCaisses';
import { Spinner } from '@/components/ui';
import { useSession } from '@/lib/session';

export default function ReglagesPage() {
  const { clubId, can } = useSession();
  if (!clubId) return <Spinner />;
  return (
    <>
      <PageHeader title="Réglages du club" sub="Lieux de stock, caisses et paramètres de la buvette." />
      <LieuxCaisses clubId={clubId} editable={can('reglages')} />
    </>
  );
}
