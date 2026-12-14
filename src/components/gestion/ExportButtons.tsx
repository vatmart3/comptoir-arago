'use client';
import { useState } from 'react';
import { Button } from '../ui';
import { exportSheets, type AnySheet } from '@/lib/export';

/** Deux boutons « CSV » et « Excel » qui construisent le fichier à la demande. */
export function ExportButtons({ label, build, disabled, hideLabel }: {
  label: string; disabled?: boolean; hideLabel?: boolean;
  build: () => Promise<{ basename: string; sheets: AnySheet[] }>;
}) {
  const [busy, setBusy] = useState<'csv' | 'xlsx' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const run = async (format: 'csv' | 'xlsx') => {
    setBusy(format); setError(null);
    try {
      const { basename, sheets } = await build();
      exportSheets(format, basename, sheets);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally { setBusy(null); }
  };
  return (
    <div role="group" aria-label={label} className="flex flex-wrap items-center gap-2">
      <span className={hideLabel ? 'sr-only' : 'text-sm text-steel'}>{label}</span>
      <Button size="sm" variant="ghost" busy={busy === 'csv'} disabled={disabled || !!busy} onClick={() => run('csv')}>CSV</Button>
      <Button size="sm" variant="ghost" busy={busy === 'xlsx'} disabled={disabled || !!busy} onClick={() => run('xlsx')}>Excel</Button>
      {error ? <span role="alert" className="basis-full text-sm text-[#a3241a]">{error}</span> : null}
    </div>
  );
}
