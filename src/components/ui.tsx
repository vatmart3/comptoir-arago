'use client';
import { cloneElement, forwardRef, isValidElement, useId } from 'react';
import type { ClubBrand } from '@/lib/types';

export function cx(...c: (string | false | null | undefined)[]) {
  return c.filter(Boolean).join(' ');
}

type BtnVariant = 'primary' | 'accent' | 'ghost' | 'danger' | 'dark' | 'ok';
const variants: Record<BtnVariant, string> = {
  primary: 'bg-club text-club-2 hover:brightness-110',
  accent: 'bg-board text-night hover:brightness-105',
  ghost: 'bg-transparent text-current ring-1 ring-current/25 hover:bg-current/5',
  danger: 'bg-ko text-white hover:brightness-110',
  dark: 'bg-night text-chalk hover:bg-night-2',
  ok: 'bg-ok text-night hover:brightness-105',
};

export const Button = forwardRef<HTMLButtonElement, React.ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: BtnVariant; size?: 'sm' | 'md' | 'lg'; busy?: boolean;
}>(function Button({ variant = 'primary', size = 'md', busy, className, children, disabled, ...rest }, ref) {
  return (
    <button
      ref={ref}
      disabled={disabled || busy}
      className={cx(
        'inline-flex items-center justify-center gap-2 rounded-xl font-semibold transition active:scale-[.97] disabled:opacity-45 disabled:pointer-events-none',
        size === 'sm' && 'h-9 px-3 text-sm',
        size === 'md' && 'h-11 px-4',
        size === 'lg' && 'h-14 px-6 text-lg',
        variants[variant],
        className,
      )}
      {...rest}
    >
      {busy ? <span className="size-4 rounded-full border-2 border-current border-r-transparent animate-spin" /> : null}
      {children}
    </button>
  );
});

/** Libellé + champ. Le libellé est relié au champ par un id (le nom accessible n'inclut pas les options d'un menu). */
export function Field({ label, hint, children, className }: { label: string; hint?: string; children: React.ReactNode; className?: string }) {
  const auto = useId();
  const hintId = `${auto}-hint`;
  const single = isValidElement<{ id?: string; 'aria-describedby'?: string }>(children)
    && (children.type === Input || children.type === Select || ['input', 'select', 'textarea'].includes(children.type as string));
  if (!single) {
    return (
      <label className={cx('flex flex-col gap-1.5', className)}>
        <span className="text-sm font-semibold text-night/80">{label}</span>
        {children}
        {hint ? <span className="text-xs text-steel">{hint}</span> : null}
      </label>
    );
  }
  const id = children.props.id ?? auto;
  return (
    <div className={cx('flex flex-col gap-1.5', className)}>
      <label htmlFor={id} className="text-sm font-semibold text-night/80">{label}</label>
      {cloneElement(children, { id, 'aria-describedby': hint ? hintId : children.props['aria-describedby'] })}
      {hint ? <span id={hintId} className="text-xs text-steel">{hint}</span> : null}
    </div>
  );
}

export const inputCls =
  'h-11 rounded-xl border border-mist bg-white px-3 text-night outline-none transition focus:border-club focus:ring-2 focus:ring-club/25';

/** Pleine largeur, sauf si une largeur explicite (w-…) est donnée */
const widthOr = (className?: string) => (/(^|\s)w-/.test(className ?? '') ? null : 'w-full');

export const Input = forwardRef<HTMLInputElement, React.InputHTMLAttributes<HTMLInputElement>>(function Input({ className, ...rest }, ref) {
  return <input ref={ref} className={cx(inputCls, widthOr(className), className)} {...rest} />;
});

export function Select({ className, ...rest }: React.SelectHTMLAttributes<HTMLSelectElement>) {
  return <select className={cx(inputCls, 'pr-8', widthOr(className), className)} {...rest} />;
}

/** Écusson du club : logo s'il existe, sinon monogramme aux couleurs du club */
export function ClubMark({ brand, size = 40 }: { brand: Pick<ClubBrand, 'name' | 'short_name' | 'logo_url' | 'color_primary' | 'color_secondary' | 'color_accent'> | null; size?: number }) {
  if (!brand) return <div style={{ width: size, height: size }} className="rounded-lg bg-night-3" />;
  if (brand.logo_url) {
    // eslint-disable-next-line @next/next/no-img-element
    return <img src={brand.logo_url} alt={brand.name} width={size} height={size} className="object-contain" style={{ width: size, height: size }} />;
  }
  return (
    <div
      aria-label={brand.name}
      className="grid place-items-center font-display font-extrabold leading-none"
      style={{
        width: size, height: size, borderRadius: size * 0.28,
        background: brand.color_primary, color: brand.color_secondary,
        boxShadow: `inset 0 -${Math.max(3, size * 0.1)}px 0 ${brand.color_accent}`,
        fontSize: size * 0.56,
      }}
    >
      {brand.short_name.slice(0, 1).toUpperCase()}
    </div>
  );
}

export function Spinner({ className }: { className?: string }) {
  return <span className={cx('inline-block size-6 rounded-full border-[3px] border-current border-r-transparent animate-spin', className)} />;
}

export function FullScreenMessage({ title, children, dark }: { title: string; children?: React.ReactNode; dark?: boolean }) {
  return (
    <main className={cx('min-h-dvh grid place-items-center p-6', dark ? 'bg-night text-chalk' : 'bg-chalk text-night')}>
      <div className="max-w-md text-center flex flex-col items-center gap-4">
        <h1 className="font-display text-4xl font-bold">{title}</h1>
        {children}
      </div>
    </main>
  );
}

export function ErrorNote({ children }: { children: React.ReactNode }) {
  if (!children) return null;
  return <p role="alert" className="rounded-xl bg-ko/10 px-3 py-2 text-sm font-medium text-ko">{children}</p>;
}
