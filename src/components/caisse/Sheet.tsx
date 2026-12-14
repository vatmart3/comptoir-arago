'use client';
import { useEffect } from 'react';
import { cx } from '../ui';

/** Feuille modale (bas d'écran sur téléphone, centrée sur tablette). */
export function Sheet({ open, onClose, title, children, wide }: {
  open: boolean; onClose: () => void; title: string; children: React.ReactNode; wide?: boolean;
}) {
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);
  if (!open) return null;
  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center sm:items-center" role="dialog" aria-modal aria-label={title}>
      <button className="absolute inset-0 bg-black/60" onClick={onClose} aria-label="Fermer la fenêtre" tabIndex={-1} />
      <div className={cx(
        'anim-sheet relative w-full max-h-[92dvh] overflow-auto rounded-t-3xl bg-night-2 p-5 text-chalk ring-1 ring-white/10 sm:rounded-3xl',
        wide ? 'sm:max-w-2xl' : 'sm:max-w-md',
      )}>
        <div className="mb-4 flex items-center justify-between gap-3">
          <h2 className="font-display text-3xl font-bold">{title}</h2>
          <button onClick={onClose} className="h-10 rounded-xl px-3 text-sm ring-1 ring-white/20">Fermer</button>
        </div>
        {children}
      </div>
    </div>
  );
}

export function BigChoice({ children, onClick, tone = 'default', className, disabled }: {
  children: React.ReactNode; onClick: () => void; tone?: 'default' | 'accent' | 'danger' | 'ok'; className?: string; disabled?: boolean;
}) {
  return (
    <button
      onClick={onClick}
      disabled={disabled}
      className={cx(
        'min-h-16 rounded-2xl px-4 py-3 font-display text-2xl font-bold transition active:scale-[.97] disabled:opacity-35',
        tone === 'default' && 'bg-white/8 ring-1 ring-white/10 active:bg-white/15',
        tone === 'accent' && 'bg-board text-night',
        tone === 'danger' && 'bg-ko text-white',
        tone === 'ok' && 'bg-ok text-night',
        className,
      )}
    >
      {children}
    </button>
  );
}
