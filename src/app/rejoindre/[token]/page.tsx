'use client';
import { useParams, useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { rpc, supabase } from '@/lib/supabase';
import { applyBrand, useSession } from '@/lib/session';
import { VolunteerLogin, type JoinResult } from '@/components/VolunteerLogin';
import { FullScreenMessage, Spinner } from '@/components/ui';
import type { ClubBrand } from '@/lib/types';

interface JoinInfo {
  register_session_id: string; status: string; event_status: string; register_name: string; location_name: string;
  event_name: string; event_opponent: string | null; club: ClubBrand;
}

/** Cible du QR code d'une caisse : prénom + PIN → connecté à CETTE caisse pour la soirée. */
export default function Rejoindre() {
  const { token } = useParams<{ token: string }>();
  const router = useRouter();
  const { refresh } = useSession();
  const [info, setInfo] = useState<JoinInfo | null | undefined>(undefined);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    rpc<JoinInfo | null>('join_info', { p_token: token })
      .then((i) => { setInfo(i); applyBrand(i?.club ?? null); })
      .catch((e) => setError(e.message));
  }, [token]);

  const join = async (name: string, pin: string): Promise<JoinResult> => {
    const sb = supabase();
    const { data } = await sb.auth.getSession();
    if (!data.session) {
      const { error } = await sb.auth.signInAnonymously();
      if (error) throw new Error("Impossible d'ouvrir une session : vérifiez la connexion.");
    }
    const r = await rpc<JoinResult>('join_register', { p_token: token, p_name: name, p_pin: pin, p_device_label: navigator.userAgent.slice(0, 80) });
    if (r.status === 'ok') {
      await refresh();
      router.replace('/caisse');
    }
    return r;
  };

  if (error) return <FullScreenMessage dark title="Connexion impossible"><p className="text-steel">{error}</p></FullScreenMessage>;
  if (info === undefined) return <FullScreenMessage dark title="COMPTOIR"><Spinner className="text-board" /></FullScreenMessage>;
  if (info === null) return <FullScreenMessage dark title="QR code inconnu"><p className="text-steel">Ce QR code n&apos;existe pas ou a été renouvelé. Demandez au responsable d&apos;afficher le QR code de votre caisse.</p></FullScreenMessage>;
  if (info.status !== 'ouverte' || info.event_status !== 'ouverte')
    return <FullScreenMessage dark title="Caisse fermée"><p className="text-steel">{info.register_name} n&apos;est pas ouverte pour le moment.</p></FullScreenMessage>;

  return (
    <VolunteerLogin
      brand={info.club}
      title={`${info.register_name}, ${info.location_name}`}
      subtitle={info.event_name}
      onJoin={join}
      onBack={() => router.push('/')}
    />
  );
}
