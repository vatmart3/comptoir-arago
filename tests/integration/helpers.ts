import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import pg from 'pg';
import crypto from 'node:crypto';

export const URL = process.env.NEXT_PUBLIC_SUPABASE_URL ?? 'http://127.0.0.1:54321';
const secret = process.env.JWT_SECRET ?? 'super-secret-jwt-token-with-at-least-32-characters-long';

function sign(payload: object) {
  const b64 = (o: object) => Buffer.from(JSON.stringify(o)).toString('base64url');
  const data = `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64(payload)}`;
  return `${data}.${crypto.createHmac('sha256', secret).update(data).digest('base64url')}`;
}
export const ANON_KEY = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ?? sign({ iss: 'supabase-demo', role: 'anon', exp: 2000000000 });
export const SERVICE_KEY = sign({ iss: 'supabase-demo', role: 'service_role', exp: 2000000000 });

export function client(): SupabaseClient {
  return createClient(URL, ANON_KEY, { auth: { persistSession: false, autoRefreshToken: false } });
}

export async function signIn(email: string, password = 'comptoir-demo') {
  const c = client();
  const { error } = await c.auth.signInWithPassword({ email, password });
  if (error) throw error;
  return c;
}

export async function anon() {
  const c = client();
  const { error } = await c.auth.signInAnonymously();
  if (error) throw error;
  return c;
}

export const db = new pg.Pool({
  host: process.env.PGHOST ?? '127.0.0.1',
  user: 'postgres',
  password: process.env.PGPASSWORD ?? 'postgres',
  database: process.env.DB_NAME ?? 'comptoir',
});

export async function q<T = Record<string, unknown>>(sql: string, params: unknown[] = []) {
  const r = await db.query(sql, params);
  return r.rows as T[];
}

export async function rpc<T = unknown>(c: SupabaseClient, fn: string, args: Record<string, unknown> = {}) {
  const { data, error } = await c.rpc(fn, args);
  if (error) throw new Error(`${fn}: ${error.message}`);
  return data as T;
}

export const uuid = () => crypto.randomUUID();
