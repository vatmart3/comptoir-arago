'use client';
import { DEMO } from '@/lib/demo/config';
import { useEffect, useState } from 'react';
import { supabase } from '@/lib/supabase';

const KEY = process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY ?? '';
type State = 'hidden' | 'off' | 'on' | 'blocked' | 'busy' | 'error';

function keyBytes(b64: string) {
  const pad = '='.repeat((4 - (b64.length % 4)) % 4);
  const raw = atob((b64 + pad).replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(raw, (c) => c.charCodeAt(0));
}
const supported = () => typeof window !== 'undefined' && !!KEY && 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;

/** « Recevoir les alertes sur cet appareil » : abonnement Web Push du responsable. */
export function PushOptIn({ profileId }: { profileId: string }) {
  const [state, setState] = useState<State>('hidden');

  useEffect(() => {
    if (!supported()) return;
    let live = true;
    (async () => {
      if (Notification.permission === 'denied') { if (live) setState('blocked'); return; }
      const reg = await navigator.serviceWorker.getRegistration('/');
      const sub = await reg?.pushManager.getSubscription();
      if (live) setState(sub && Notification.permission === 'granted' ? 'on' : 'off');
    })().catch(() => live && setState('off'));
    return () => { live = false; };
  }, []);

  const enable = async () => {
    setState('busy');
    try {
      if ((await Notification.requestPermission()) !== 'granted') { setState('blocked'); return; }
      const reg = (await navigator.serviceWorker.getRegistration('/')) ?? (await navigator.serviceWorker.register('/sw.js', { scope: '/', updateViaCache: 'none' }));
      await navigator.serviceWorker.ready;
      const sub = (await reg.pushManager.getSubscription()) ?? (await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(KEY) }));
      const j = sub.toJSON() as { endpoint: string; keys: { p256dh: string; auth: string } };
      const { error } = await supabase().from('push_subscriptions')
        .upsert({ profile_id: profileId, endpoint: j.endpoint, p256dh: j.keys.p256dh, auth: j.keys.auth }, { onConflict: 'endpoint' });
      if (error) throw error;
      setState('on');
    } catch {
      setState('error');
    }
  };

  if (state === 'hidden' || DEMO) return null;
  if (state === 'on') return <p className="text-xs text-steel">Alertes activées sur cet appareil.</p>;
  if (state === 'blocked') return <p className="text-xs text-steel">Alertes bloquées : autorisez les notifications dans le navigateur.</p>;
  return (
    <button type="button" onClick={enable} disabled={state === 'busy'} className="self-start text-left text-sm text-board hover:underline disabled:opacity-60">
      {state === 'error' ? "Échec de l'activation des alertes : réessayer" : 'Recevoir les alertes sur cet appareil'}
    </button>
  );
}
