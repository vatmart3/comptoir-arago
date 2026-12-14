'use client';
import { useEffect } from 'react';
import { DEMO } from '@/lib/demo/config';
import { DemoGate } from './demo/Demo';

/** Enregistre le service worker (hors ligne + installation PWA). */
export function AppShellClient() {
  useEffect(() => {
    if (!('serviceWorker' in navigator)) return;
    if (process.env.NODE_ENV !== 'production' && !localStorage.getItem('comptoir-sw-dev')) return;
    navigator.serviceWorker.register('/sw.js', { scope: '/', updateViaCache: 'none' }).catch(() => {});
  }, []);
  return DEMO ? <DemoGate /> : null;
}
