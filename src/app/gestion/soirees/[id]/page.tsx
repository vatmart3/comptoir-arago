'use client';
import { useParams, useRouter } from 'next/navigation';
import { useEffect } from 'react';
import { Live } from '@/components/soiree/Live';
import { Opening } from '@/components/soiree/Opening';
import { ErrorNote, Spinner } from '@/components/ui';
import { supabase } from '@/lib/supabase';
import { must } from '@/lib/useClubRefs';
import { useLoad } from '@/lib/useLoad';
import type { EventRow } from '@/lib/types';

export default function SoireePage() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const ev = useLoad<EventRow>(() => must(supabase().from('events').select('*').eq('id', id).single()), [id]);

  useEffect(() => {
    if (ev.data?.status === 'cloturee') router.replace(`/gestion/soirees/${id}/bilan`);
  }, [ev.data?.status, id, router]);

  if (ev.error) return <ErrorNote>{ev.error}</ErrorNote>;
  if (!ev.data || ev.data.status === 'cloturee') return <Spinner />;
  if (ev.data.status === 'prevue') return <Opening event={ev.data} onOpened={() => ev.reload()} />;
  return <Live event={ev.data} onClosed={() => router.replace(`/gestion/soirees/${id}/bilan`)} />;
}
