const enc = (o: unknown) => {
  const bytes = new TextEncoder().encode(JSON.stringify(o));
  let s = '';
  bytes.forEach((b) => { s += String.fromCharCode(b); });
  return btoa(s).replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');
};
const dec = (s: string) => {
  const bin = atob(s.replace(/-/g, '+').replace(/_/g, '/'));
  return JSON.parse(new TextDecoder().decode(Uint8Array.from(bin, (c) => c.charCodeAt(0))));
};

export type Claims = { sub?: string; role: string; email?: string; is_anonymous?: boolean; exp?: number; [k: string]: unknown };

/** Jeton au format JWT, non signé : la démo tourne entièrement sur l'appareil. */
export function makeToken(claims: Claims): string {
  return `${enc({ alg: 'HS256', typ: 'JWT' })}.${enc(claims)}.demo`;
}

export function readToken(token: string | null | undefined): Claims {
  try {
    const c = dec(String(token).split('.')[1]) as Claims;
    if (c.exp && c.exp * 1000 < Date.now()) return { role: 'anon' };
    return c.role === 'authenticated' || c.role === 'anon' ? c : { role: 'anon' };
  } catch {
    return { role: 'anon' };
  }
}
