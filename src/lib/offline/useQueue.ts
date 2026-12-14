'use client';
import { useEffect, useState } from 'react';
import { lastNetworkError, listOps, startAutoSync, subscribe, type Op } from './queue';

export interface QueueState { ops: Op[]; pending: number; failed: number; online: boolean }

/** État de la file : alimente l'indicateur « en ligne / X tickets en attente ». */
export function useQueue(): QueueState {
  const [ops, setOps] = useState<Op[]>([]);
  const [online, setOnline] = useState(true);
  useEffect(() => {
    startAutoSync();
    const refresh = () => {
      listOps().then(setOps);
      setOnline(navigator.onLine && !lastNetworkError);
    };
    refresh();
    const unsub = subscribe(refresh);
    const on = () => refresh();
    window.addEventListener('online', on);
    window.addEventListener('offline', on);
    const t = setInterval(refresh, 3000);
    return () => { unsub(); window.removeEventListener('online', on); window.removeEventListener('offline', on); clearInterval(t); };
  }, []);
  return {
    ops,
    pending: ops.filter((o) => o.status === 'pending').length,
    failed: ops.filter((o) => o.status === 'failed').length,
    online,
  };
}
