'use client';
import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import { supabase } from '@/lib/supabase';
import { vibrate } from '@/lib/format';

/** Événement émis quand une demande est traitée sur cet appareil (mise à jour immédiate du bandeau). */
export const RESTOCK_CHANGED = 'comptoir:restock-changed';

interface Req { id: string; status: string; quantity: number | null; created_at: string; stock_items: { name: string; unit: string; emoji: string | null } | null; locations: { name: string } | null }

/** Bandeau temps réel : demandes de réappro en attente venant des comptoirs. */
export function RestockAlerts({ clubId }: { clubId: string }) {
  const [reqs, setReqs] = useState<Req[]>([]);
  const known = useRef<Set<string> | null>(null);

  useEffect(() => {
    const sb = supabase();
    let stop = false;
    const load = async () => {
      const { data } = await sb.from('restock_requests')
        .select('id,status,quantity,created_at,stock_items(name,unit,emoji),locations(name)')
        .eq('club_id', clubId).in('status', ['en_attente', 'en_cours']).order('created_at');
      if (stop || !data) return;
      const list = data as unknown as Req[];
      if (known.current) {
        const fresh = list.filter((r) => !known.current!.has(r.id));
        if (fresh.length) { vibrate([60, 40, 60]); beep(); }
      }
      known.current = new Set(list.map((r) => r.id));
      setReqs(list);
    };
    load();
    const ch = sb.channel(`restock-${clubId}`)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'restock_requests', filter: `club_id=eq.${clubId}` }, load)
      .subscribe();
    const t = setInterval(load, 20000); // filet de sécurité si le temps réel décroche
    window.addEventListener(RESTOCK_CHANGED, load); // demande traitée depuis cet écran
    return () => { stop = true; clearInterval(t); sb.removeChannel(ch); window.removeEventListener(RESTOCK_CHANGED, load); };
  }, [clubId]);

  const waiting = reqs.filter((r) => r.status === 'en_attente');
  if (!waiting.length) return null;
  return (
    <Link href="/gestion/transferts" className="no-print flex items-center gap-3 bg-board px-4 py-2 text-night">
      <span className="size-2.5 rounded-full bg-ko anim-pulse" aria-hidden />
      <span className="font-semibold">
        {waiting.length === 1 ? 'Il manque' : `${waiting.length} demandes :`}{' '}
        {waiting.slice(0, 3).map((r) => `${r.stock_items?.emoji ?? ''} ${r.stock_items?.name} pour ${r.locations?.name}`).join(', ')}
      </span>
      <span className="ml-auto text-sm underline">Traiter</span>
    </Link>
  );
}

function beep() {
  try {
    const Ctx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    const ctx = new Ctx();
    const o = ctx.createOscillator(); const g = ctx.createGain();
    o.frequency.value = 880; o.connect(g); g.connect(ctx.destination);
    g.gain.setValueAtTime(0.15, ctx.currentTime); g.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.35);
    o.start(); o.stop(ctx.currentTime + 0.35);
  } catch { /* son indisponible */ }
}
