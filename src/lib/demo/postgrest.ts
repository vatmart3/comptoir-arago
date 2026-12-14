// Imitation de PostgREST (l'API /rest/v1 de Supabase) au-dessus d'une base Postgres locale.
// Couvre ce dont COMPTOIR se sert : lecture avec ressources imbriquées (y compris !inner et
// les indices de clé étrangère), filtres, tri, pagination et comptage, écritures (insert,
// upsert, update, delete) et appels de fonctions /rpc. Les requêtes s'exécutent sous le rôle
// et avec les « claims » de l'appelant : la sécurité RLS de la vraie base s'applique.

export interface Queryable {
  query<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<{ rows: T[] }>;
}

interface Fk { name: string; table: string; cols: string[]; ftable: string; fcols: string[] }
interface FnArg { name: string; type: string }
interface Fn { args: FnArg[]; nDefaults: number; retset: boolean; ret: 'void' | 'scalar' | 'composite' }
export interface Catalog { tables: Map<string, Set<string>>; fks: Fk[]; fns: Map<string, Fn[]> }

export class ApiError extends Error {
  constructor(public status: number, public code: string, message: string, public details: string | null = null, public hint: string | null = null) {
    super(message);
  }
}

export async function loadCatalog(q: Queryable): Promise<Catalog> {
  const { rows: t } = await q.query<{ relname: string; cols: string[] }>(`
    select c.relname, array_agg(a.attname::text order by a.attnum) as cols
    from pg_class c join pg_namespace n on n.oid = c.relnamespace
    join pg_attribute a on a.attrelid = c.oid and a.attnum > 0 and not a.attisdropped
    where n.nspname = 'public' and c.relkind in ('r', 'v', 'm', 'p') group by c.relname`);
  const { rows: f } = await q.query<Fk>(`
    select con.conname::text as name, cl.relname::text as table, fcl.relname::text as ftable,
      array(select a.attname::text from unnest(con.conkey) with ordinality k(n, i)
            join pg_attribute a on a.attrelid = con.conrelid and a.attnum = k.n order by k.i) as cols,
      array(select a.attname::text from unnest(con.confkey) with ordinality k(n, i)
            join pg_attribute a on a.attrelid = con.confrelid and a.attnum = k.n order by k.i) as fcols
    from pg_constraint con join pg_class cl on cl.oid = con.conrelid join pg_class fcl on fcl.oid = con.confrelid
    where con.contype = 'f' and cl.relnamespace = 'public'::regnamespace and fcl.relnamespace = 'public'::regnamespace`);
  const { rows: p } = await q.query<{ proname: string; retset: boolean; rettype: string; typtype: string; names: string[] | null; types: string[]; ndefaults: number }>(`
    select p.proname::text, p.proretset as retset, format_type(p.prorettype, null) as rettype, t.typtype::text,
      p.proargnames::text[] as names, p.pronargdefaults as ndefaults,
      array(select format_type(x, null) from unnest(p.proargtypes::oid[]) with ordinality u(x, i) order by u.i) as types
    from pg_proc p join pg_type t on t.oid = p.prorettype
    where p.pronamespace = 'public'::regnamespace and p.prokind = 'f'`);
  const fns = new Map<string, Fn[]>();
  for (const r of p) {
    const args = r.types.map((type, i) => ({ name: r.names?.[i] ?? `$${i + 1}`, type }));
    const ret = r.rettype === 'void' ? 'void' : r.typtype === 'c' || r.rettype === 'record' ? 'composite' : 'scalar';
    const list = fns.get(r.proname) ?? [];
    list.push({ args, nDefaults: r.ndefaults, retset: r.retset, ret });
    fns.set(r.proname, list);
  }
  return { tables: new Map(t.map((r) => [r.relname, new Set(r.cols)])), fks: f, fns };
}

// ------------------------------------------------------------------ analyse de la requête

type SelItem =
  | { kind: 'star' }
  | { kind: 'col'; name: string; alias?: string; cast?: string }
  | { kind: 'embed'; alias?: string; target: string; hint?: string; inner: boolean; items: SelItem[] };

/** Découpe au premier niveau (hors parenthèses et guillemets). */
function splitTop(s: string, sep = ','): string[] {
  const out: string[] = [];
  let depth = 0; let quoted = false; let cur = '';
  for (const ch of s) {
    if (ch === '"') quoted = !quoted;
    else if (!quoted && ch === '(') depth++;
    else if (!quoted && ch === ')') depth--;
    if (ch === sep && depth === 0 && !quoted) { out.push(cur); cur = ''; } else cur += ch;
  }
  out.push(cur);
  return out.map((x) => x.trim()).filter((x) => x !== '');
}

function parseSelect(s: string): SelItem[] {
  return splitTop(s.replace(/\s+(?=(?:[^"]*"[^"]*")*[^"]*$)/g, '')).map((tok): SelItem => {
    const paren = tok.indexOf('(');
    if (paren > 0 && tok.endsWith(')')) {
      let head = tok.slice(0, paren);
      let alias: string | undefined;
      const c = head.indexOf(':');
      if (c >= 0) { alias = head.slice(0, c); head = head.slice(c + 1); }
      const [target, ...hints] = head.split('!');
      let inner = false; let hint: string | undefined;
      for (const h of hints) { if (h === 'inner') inner = true; else if (h !== 'left') hint = h; }
      return { kind: 'embed', alias, target, hint, inner, items: parseSelect(tok.slice(paren + 1, -1)) };
    }
    if (tok === '*') return { kind: 'star' };
    let name = tok; let cast: string | undefined; let alias: string | undefined;
    const ci = name.indexOf('::');
    if (ci >= 0) { cast = name.slice(ci + 2); name = name.slice(0, ci); }
    const ai = name.indexOf(':');
    if (ai >= 0) { alias = name.slice(0, ai); name = name.slice(ai + 1); }
    return { kind: 'col', name: unquote(name), alias, cast };
  });
}

const unquote = (s: string) => (s.startsWith('"') && s.endsWith('"') ? s.slice(1, -1) : s);
const qi = (s: string) => `"${s.replace(/"/g, '""')}"`;
const CAST = /^[a-z_][a-z0-9_ ]*(\[\])?$/i;

interface PathOpts { filters: [string, string][]; logic: string[]; order?: string; limit?: number; offset?: number }

class Sql {
  params: string[] = [];
  private n = 0;
  constructor(private cat: Catalog) {}
  p(v: string): string { this.params.push(v); return `$${this.params.length}`; }
  alias(): string { return `_t${this.n++}`; }

  cols(table: string): Set<string> {
    const c = this.cat.tables.get(table);
    if (!c) throw new ApiError(404, '42P01', `relation "public.${table}" does not exist`);
    return c;
  }
  col(t: string, table: string, name: string): string {
    if (!this.cols(table).has(name)) throw new ApiError(400, '42703', `column ${table}.${name} does not exist`);
    return `${t}.${qi(name)}`;
  }

  /** Relation entre la table parente et une ressource imbriquée. */
  relation(table: string, target: string, hint?: string): { table: string; join: (child: string, parent: string) => string; many: boolean } {
    const fks = this.cat.fks;
    const on = (fk: Fk, childIsFk: boolean) => (child: string, parent: string) =>
      fk.cols.map((c, i) => (childIsFk ? `${child}.${qi(c)} = ${parent}.${qi(fk.fcols[i])}` : `${child}.${qi(fk.fcols[i])} = ${parent}.${qi(c)}`)).join(' and ');
    const matchHint = (fk: Fk) => !hint || fk.name === hint || (fk.cols.length === 1 && fk.cols[0] === hint);
    if (this.cat.tables.has(target)) {
      const toOne = fks.filter((fk) => fk.table === table && fk.ftable === target && matchHint(fk));
      const toMany = fks.filter((fk) => fk.table === target && fk.ftable === table && matchHint(fk));
      if (toOne.length) return { table: target, many: false, join: on(toOne[0], false) };
      if (toMany.length) return { table: target, many: true, join: on(toMany[0], true) };
    }
    // « alias:colonne(…) » : relation désignée par la colonne de clé étrangère
    const byCol = fks.find((fk) => fk.table === table && fk.cols.length === 1 && fk.cols[0] === target);
    if (byCol) return { table: byCol.ftable, many: false, join: on(byCol, false) };
    throw new ApiError(400, 'PGRST200', `Could not find a relationship between '${table}' and '${target}' in the schema cache`);
  }

  /** Une condition « colonne=op.valeur » (avec not. éventuel). */
  cond(t: string, table: string, col: string, opval: string): string {
    let s = opval; let neg = false;
    if (s.startsWith('not.')) { neg = true; s = s.slice(4); }
    const dot = s.indexOf('.');
    const op = dot < 0 ? s : s.slice(0, dot);
    const val = dot < 0 ? '' : s.slice(dot + 1);
    const c = this.col(t, table, col);
    let e: string;
    switch (op) {
      case 'eq': e = `${c} = ${this.p(val)}`; break;
      case 'neq': e = `${c} <> ${this.p(val)}`; break;
      case 'gt': e = `${c} > ${this.p(val)}`; break;
      case 'gte': e = `${c} >= ${this.p(val)}`; break;
      case 'lt': e = `${c} < ${this.p(val)}`; break;
      case 'lte': e = `${c} <= ${this.p(val)}`; break;
      case 'like': e = `${c}::text like ${this.p(val.replace(/\*/g, '%'))}`; break;
      case 'ilike': e = `${c}::text ilike ${this.p(val.replace(/\*/g, '%'))}`; break;
      case 'is': e = `${c} is ${({ null: 'null', true: 'true', false: 'false', unknown: 'unknown' } as Record<string, string>)[val.toLowerCase()] ?? 'null'}`; break;
      case 'in': {
        const items = splitTop(val.replace(/^\(/, '').replace(/\)$/, '')).map(unquote);
        e = items.length ? `${c} in (${items.map((i) => this.p(i)).join(', ')})` : 'false';
        break;
      }
      case 'cs': e = `${c} @> ${this.p(val)}`; break;
      case 'cd': e = `${c} <@ ${this.p(val)}`; break;
      case 'ov': e = `${c} && ${this.p(val)}`; break;
      default: throw new ApiError(400, 'PGRST100', `opérateur non pris en charge : ${op}`);
    }
    return neg ? `not (${e})` : e;
  }

  /** or=(a.eq.1,b.is.null) et and(...) imbriqués. */
  logic(t: string, table: string, expr: string, joiner: 'or' | 'and'): string {
    const inner = expr.replace(/^\(/, '').replace(/\)$/, '');
    const parts = splitTop(inner).map((part) => {
      let neg = false; let p = part;
      if (p.startsWith('not.')) { neg = true; p = p.slice(4); }
      const m = /^(and|or)(\(.*\))$/.exec(p);
      let e: string;
      if (m) e = this.logic(t, table, m[2], m[1] as 'or' | 'and');
      else {
        const dot = p.indexOf('.');
        e = this.cond(t, table, p.slice(0, dot), p.slice(dot + 1));
      }
      return neg ? `not (${e})` : e;
    });
    return `(${parts.join(` ${joiner} `)})`;
  }

  where(t: string, table: string, o: PathOpts | undefined): string[] {
    if (!o) return [];
    return [...o.filters.map(([col, v]) => this.cond(t, table, col, v)), ...o.logic.map((l) => {
      const neg = l.startsWith('not.');
      const s = neg ? l.slice(4) : l;
      const joiner = s.startsWith('and=') ? 'and' : 'or';
      const e = this.logic(t, table, s.slice(s.indexOf('=') + 1), joiner);
      return neg ? `not ${e}` : e;
    })];
  }

  orderBy(t: string, table: string, order: string | undefined): string {
    if (!order) return '';
    const terms = splitTop(order).map((term) => {
      const [col, ...mods] = term.split('.');
      let s = this.col(t, table, unquote(col));
      if (mods.includes('desc')) s += ' desc';
      if (mods.includes('nullsfirst')) s += ' nulls first';
      if (mods.includes('nullslast')) s += ' nulls last';
      return s;
    });
    return ` order by ${terms.join(', ')}`;
  }

  /** Liste de colonnes (ressources imbriquées comprises) et conditions !inner. */
  select(t: string, table: string, items: SelItem[], opts: Map<string, PathOpts>, path: string[]): { cols: string[]; inner: string[] } {
    const cols: string[] = []; const inner: string[] = [];
    for (const it of items) {
      if (it.kind === 'star') { this.cols(table); cols.push(`${t}.*`); continue; }
      if (it.kind === 'col') {
        if (it.cast && !CAST.test(it.cast)) throw new ApiError(400, 'PGRST100', `conversion invalide : ${it.cast}`);
        cols.push(`${this.col(t, table, it.name)}${it.cast ? `::${it.cast}` : ''} as ${qi(it.alias ?? it.name)}`);
        continue;
      }
      const rel = this.relation(table, it.target, it.hint);
      const name = it.alias ?? it.target;
      const childPath = [...path, name];
      const o = opts.get(childPath.join('.'));
      const c = this.alias();
      const sub = this.select(c, rel.table, it.items, opts, childPath);
      const conds = [rel.join(c, t), ...this.where(c, rel.table, o), ...sub.inner];
      const from = `from public.${qi(rel.table)} ${c} where ${conds.join(' and ')}`;
      const j = this.alias();
      let expr: string;
      if (rel.many) {
        const lim = o?.limit !== undefined ? ` limit ${o.limit}` : '';
        const off = o?.offset ? ` offset ${o.offset}` : '';
        expr = `coalesce((select json_agg(${j}) from (select ${sub.cols.join(', ')} ${from}${this.orderBy(c, rel.table, o?.order)}${lim}${off}) ${j}), '[]'::json)`;
        if (it.inner) inner.push(`exists (select 1 ${from})`);
      } else {
        expr = `(select row_to_json(${j}) from (select ${sub.cols.join(', ')} ${from} limit 1) ${j})`;
        if (it.inner) inner.push(`exists (select 1 ${from})`);
      }
      cols.push(`${expr} as ${qi(name)}`);
    }
    return { cols, inner };
  }
}

/** Range de la requête : options par chemin (filtres, tri, limites des ressources imbriquées). */
function readParams(sp: URLSearchParams): { select: SelItem[]; opts: Map<string, PathOpts>; onConflict?: string; columns?: string } {
  const opts = new Map<string, PathOpts>();
  const get = (path: string) => {
    let o = opts.get(path);
    if (!o) { o = { filters: [], logic: [] }; opts.set(path, o); }
    return o;
  };
  let select: SelItem[] = [{ kind: 'star' }];
  let onConflict: string | undefined; let columns: string | undefined;
  for (const [key, value] of sp) {
    if (key === 'select') { select = parseSelect(value); continue; }
    if (key === 'on_conflict') { onConflict = value; continue; }
    if (key === 'columns') { columns = value; continue; }
    const dot = key.lastIndexOf('.');
    const path = dot < 0 ? '' : key.slice(0, dot);
    const last = dot < 0 ? key : key.slice(dot + 1);
    const o = get(path);
    if (last === 'order') o.order = value;
    else if (last === 'limit') o.limit = Math.max(0, Number(value) | 0);
    else if (last === 'offset') o.offset = Math.max(0, Number(value) | 0);
    else if (last === 'or' || last === 'and') o.logic.push(`${last}=${value}`);
    else o.filters.push([last, value]);
  }
  // « not.or=(…) » arrive sous la clé « not.or » : chemin mal découpé, on corrige
  for (const [path, o] of [...opts]) {
    if (path.endsWith('.not') || path === 'not') {
      const real = path === 'not' ? '' : path.slice(0, -4);
      const target = get(real);
      o.logic.forEach((l) => target.logic.push(`not.${l}`));
      opts.delete(path);
    }
  }
  return { select, opts, onConflict, columns };
}

function prefer(h: Headers): Record<string, string> {
  const out: Record<string, string> = {};
  for (const part of (h.get('prefer') ?? '').split(',')) {
    const [k, v] = part.trim().split('=');
    if (k) out[k] = v ?? '';
  }
  return out;
}

export interface RestResult { status: number; body?: unknown; headers?: Record<string, string> }

/** Traite une requête /rest/v1/… et renvoie la réponse PostgREST correspondante. */
export async function handleRest(db: Queryable, cat: Catalog, method: string, url: URL, headers: Headers, rawBody: string): Promise<RestResult> {
  const path = url.pathname.replace(/^\/rest\/v1\/?/, '');
  const pref = prefer(headers);
  const wantsObject = (headers.get('accept') ?? '').includes('application/vnd.pgrst.object+json');
  const body = rawBody ? JSON.parse(rawBody) : undefined;

  if (path.startsWith('rpc/')) return rpc(db, cat, path.slice(4), method === 'GET' ? Object.fromEntries(url.searchParams) : body ?? {});

  const table = decodeURIComponent(path);
  const { select, opts, onConflict, columns } = readParams(url.searchParams);
  const q = new Sql(cat);
  const top = opts.get('');
  const t = '_t';
  q.cols(table);

  const shape = (rows: unknown[], status: number, count?: number, offset = 0): RestResult => {
    const h: Record<string, string> = {};
    if (count !== undefined || rows.length) {
      h['content-range'] = rows.length ? `${offset}-${offset + rows.length - 1}/${count ?? '*'}` : `*/${count ?? '*'}`;
    }
    if (wantsObject) {
      if (rows.length !== 1) {
        throw new ApiError(406, 'PGRST116', 'JSON object requested, multiple (or no) rows returned', `The result contains ${rows.length} rows`);
      }
      return { status, body: rows[0], headers: h };
    }
    return { status, body: rows, headers: h };
  };

  if (method === 'GET' || method === 'HEAD') {
    const sel = q.select(t, table, select, opts, []);
    const conds = [...q.where(t, table, top), ...sel.inner];
    const where = conds.length ? ` where ${conds.join(' and ')}` : '';
    const base = `select ${sel.cols.join(', ')} from public.${qi(table)} ${t}${where}`;
    const lim = top?.limit !== undefined ? ` limit ${top.limit}` : '';
    const off = top?.offset ? ` offset ${top.offset}` : '';
    let count: number | undefined;
    if (pref.count) {
      const { rows } = await db.query<{ n: number }>(`select count(*)::int as n from (${base}) _c`, q.params);
      count = rows[0].n;
    }
    if (method === 'HEAD') return { status: 200, headers: { 'content-range': `*/${count ?? '*'}` } };
    const { rows } = await db.query<{ body: unknown[] }>(
      `select coalesce(json_agg(_r), '[]'::json) as body from (${base}${q.orderBy(t, table, top?.order)}${lim}${off}) _r`, q.params);
    return shape(rows[0].body, 200, count, top?.offset ?? 0);
  }

  const representation = pref.return === 'representation';
  /** Écriture puis réponse ; « ctes » : CTE d'écriture supplémentaires, toutes au premier niveau. */
  const finish = async (cte: string, ctes = ''): Promise<RestResult> => {
    const cols = representation ? q.select(t, table, select, opts, []).cols.join(', ') : '1 as x';
    const { rows } = await db.query<{ body: unknown[] }>(
      `with ${ctes}_w as (${cte}) select coalesce(json_agg(_r), '[]'::json) as body from (select ${cols} from _w ${t}) _r`, q.params);
    const status = method === 'POST' ? 201 : representation ? 200 : 204;
    if (!representation) {
      return { status, headers: pref.count ? { 'content-range': `*/${rows[0].body.length}` } : {} };
    }
    return shape(rows[0].body, status, pref.count ? rows[0].body.length : undefined);
  };

  if (method === 'POST') {
    const rows: Record<string, unknown>[] = Array.isArray(body) ? body : [body ?? {}];
    if (!rows.length) return { status: 201, body: representation ? [] : undefined };
    const known = q.cols(table);
    const keys = columns ? columns.split(',').map((c) => unquote(c.trim())) : [...new Set(rows.flatMap((r) => Object.keys(r)))];
    keys.forEach((k) => { if (!known.has(k)) throw new ApiError(400, 'PGRST204', `Could not find the '${k}' column of '${table}' in the schema cache`); });
    // « missing=default » : une clé absente prend la valeur par défaut de la colonne
    const groups = new Map<string, Record<string, unknown>[]>();
    for (const r of rows) {
      const ks = pref.missing === 'default' ? keys.filter((k) => k in r) : keys;
      const g = ks.join(',');
      groups.set(g, [...(groups.get(g) ?? []), r]);
    }
    const parts = [...groups].map(([g, list]) => {
      const ks = g ? g.split(',') : [];
      const json = q.p(JSON.stringify(list));
      let sql = ks.length
        ? `insert into public.${qi(table)} (${ks.map(qi).join(', ')}) select ${ks.map(qi).join(', ')} from json_populate_recordset(null::public.${qi(table)}, ${json}::json)`
        : `insert into public.${qi(table)} default values`;
      if (onConflict) {
        const oc = onConflict.split(',').map((c) => unquote(c.trim()));
        const upd = ks.filter((k) => !oc.includes(k));
        sql += pref.resolution === 'ignore-duplicates' || !upd.length
          ? ` on conflict (${oc.map(qi).join(', ')}) do nothing`
          : ` on conflict (${oc.map(qi).join(', ')}) do update set ${upd.map((k) => `${qi(k)} = excluded.${qi(k)}`).join(', ')}`;
      } else if (pref.resolution === 'ignore-duplicates') sql += ' on conflict do nothing';
      return `${sql} returning *`;
    });
    if (parts.length === 1) return finish(parts[0]);
    // plusieurs formes de lignes : une insertion par forme, résultats réunis
    const ctes = parts.map((p, i) => `_i${i} as (${p}), `).join('');
    return finish(parts.map((_, i) => `select * from _i${i}`).join(' union all '), ctes);
  }

  if (method === 'PATCH') {
    const known = q.cols(table);
    const keys = Object.keys(body ?? {});
    keys.forEach((k) => { if (!known.has(k)) throw new ApiError(400, 'PGRST204', `Could not find the '${k}' column of '${table}' in the schema cache`); });
    if (!keys.length) return { status: representation ? 200 : 204, body: representation ? [] : undefined };
    const w = '_u';
    const conds = q.where(w, table, top);
    const json = q.p(JSON.stringify(body));
    return finish(`update public.${qi(table)} ${w} set ${keys.map((k) => `${qi(k)} = _v.${qi(k)}`).join(', ')}
      from json_populate_record(null::public.${qi(table)}, ${json}::json) _v${conds.length ? ` where ${conds.join(' and ')}` : ''} returning ${w}.*`);
  }

  if (method === 'DELETE') {
    const w = '_d';
    const conds = q.where(w, table, top);
    return finish(`delete from public.${qi(table)} ${w}${conds.length ? ` where ${conds.join(' and ')}` : ''} returning ${w}.*`);
  }

  throw new ApiError(405, 'PGRST117', `méthode non prise en charge : ${method}`);
}

async function rpc(db: Queryable, cat: Catalog, name: string, args: Record<string, unknown>): Promise<RestResult> {
  const candidates = cat.fns.get(name);
  if (!candidates) throw new ApiError(404, 'PGRST202', `Could not find the function public.${name} in the schema cache`);
  const given = Object.keys(args);
  const fn = candidates.find((f) => {
    const names = f.args.map((a) => a.name);
    const required = f.args.slice(0, f.args.length - f.nDefaults).map((a) => a.name);
    return given.every((g) => names.includes(g)) && required.every((r) => given.includes(r));
  });
  if (!fn) throw new ApiError(404, 'PGRST202', `Could not find the function public.${name}(${given.join(', ')}) in the schema cache`);

  const params = [JSON.stringify(args)];
  const a = (k: string) => `$1::jsonb -> ${lit(k)}`;
  const callArgs = fn.args.filter((x) => given.includes(x.name)).map((x) => {
    const ty = x.type;
    if (!CAST.test(ty.replace(/\s+/g, ' '))) throw new ApiError(400, 'PGRST100', `type non pris en charge : ${ty}`);
    let e: string;
    if (ty === 'json' || ty === 'jsonb') e = `(${a(x.name)})::${ty}`;
    else if (ty.endsWith('[]')) e = `(case when jsonb_typeof(${a(x.name)}) = 'array' then array(select jsonb_array_elements_text(${a(x.name)})) end)::${ty}`;
    else e = `($1::jsonb ->> ${lit(x.name)})::${ty}`;
    return `${qi(x.name)} => ${e}`;
  });
  const call = `public.${qi(name)}(${callArgs.join(', ')})`;
  let sql: string;
  if (fn.ret === 'void') sql = `select ${call} as body`;
  else if (fn.retset) sql = fn.ret === 'composite'
    ? `select coalesce(json_agg(_r), '[]'::json) as body from ${call} _r`
    : `select coalesce(json_agg(_r.v), '[]'::json) as body from ${call} as _r(v)`;
  else sql = fn.ret === 'composite' ? `select row_to_json(_r) as body from ${call} _r` : `select to_json(${call}) as body`;
  const { rows } = await db.query<{ body: unknown }>(sql, callArgs.length ? params : []);
  if (fn.ret === 'void') return { status: 204 };
  return { status: 200, body: rows[0]?.body ?? null };
}

const lit = (s: string) => `'${s.replace(/'/g, "''")}'`;
