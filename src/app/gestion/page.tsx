'use client';
import { PageHeader } from '@/components/GestionShell';
import { useSession } from '@/lib/session';

export default function TableauDeBord() {
  const { membership } = useSession();
  return <PageHeader title="Tableau de bord" sub={membership?.club.name} />;
}
