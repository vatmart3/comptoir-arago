'use client';
import { useCallback, useEffect, useRef, useState } from 'react';

/** Charge une donnée asynchrone avec état (chargement / erreur / rechargement). */
export function useLoad<T>(fn: (() => Promise<T>) | null, deps: unknown[]) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const fnRef = useRef(fn);
  useEffect(() => { fnRef.current = fn; });
  const seq = useRef(0);

  const reload = useCallback(async (quiet = false) => {
    const f = fnRef.current;
    if (!f) return;
    const n = ++seq.current;
    if (!quiet) setLoading(true);
    try {
      const d = await f();
      if (n === seq.current) { setData(d); setError(null); }
    } catch (e) {
      if (n === seq.current) setError(e instanceof Error ? e.message : String(e));
    } finally {
      if (n === seq.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    void reload();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);

  return { data, error, loading, reload, setData };
}
