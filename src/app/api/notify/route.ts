// Notifications aux responsables : push (Web Push) et e-mail (Resend).
// Le contenu est toujours construit ici, à partir de la base : un appelant ne peut pas envoyer de texte libre.
//   { kind: 'restock', request_id }                      → « Il manque … » (une seule fois par demande)
//   { kind: 'order_list', club_id, items, total }        → « Liste de commande prête »
// Sans clés configurées (VAPID_*, RESEND_API_KEY), la route répond sans rien envoyer.
import { createClient } from '@supabase/supabase-js';
import * as webpush from 'web-push';

export const runtime = 'nodejs';

const URL_ = process.env.NEXT_PUBLIC_SUPABASE_URL!;
const ANON = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!;
const SERVICE = process.env.SUPABASE_SERVICE_ROLE_KEY;

interface Ctx {
  memberships: { club_id: string; role: { permissions: string[] } }[];
  device_session: { club_id: string } | null;
}
type Payload = { title: string; body: string; url: string; tag: string };

const json = (status: number, body: unknown) => Response.json(body, { status });
const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]!));

export async function POST(req: Request) {
  if (!SERVICE) return json(503, { error: 'SUPABASE_SERVICE_ROLE_KEY manquante côté serveur' });
  const token = req.headers.get('authorization')?.replace(/^Bearer\s+/i, '');
  if (!token) return json(401, { error: 'Non connecté' });
  let input: { kind?: string; request_id?: string; club_id?: string; items?: number; total?: number };
  try { input = await req.json(); } catch { return json(400, { error: 'JSON invalide' }); }

  // Qui appelle ? (contexte calculé par la base avec le jeton de l'appelant)
  const asUser = createClient(URL_, ANON, { auth: { persistSession: false }, global: { headers: { Authorization: `Bearer ${token}` } } });
  const { data: ctx, error: ctxErr } = await asUser.rpc('my_context');
  if (ctxErr || !ctx) return json(401, { error: 'Session invalide' });
  const me = ctx as Ctx;
  const memberOf = (club: string, perm?: string) =>
    me.memberships.some((m) => m.club_id === club && (!perm || m.role.permissions.includes(perm))) || (!perm && me.device_session?.club_id === club);

  const admin = createClient(URL_, SERVICE, { auth: { persistSession: false } });
  let clubId: string;
  let flag: 'on_restock' | 'on_order_list';
  let payload: Payload;

  if (input.kind === 'restock' && input.request_id) {
    const { data: r } = await admin.from('restock_requests')
      .select('id, club_id, status, quantity, created_at, notified_at, stock_items(name, unit, emoji), locations(name)')
      .eq('id', input.request_id).maybeSingle();
    if (!r) return json(404, { error: 'Demande introuvable' });
    if (!memberOf(r.club_id)) return json(403, { error: 'Permission refusée' });
    if (r.notified_at || r.status !== 'en_attente' || Date.now() - new Date(r.created_at).getTime() > 10 * 60_000) {
      return json(200, { sent: { push: 0, email: 0 }, skipped: 'déjà notifiée, traitée ou trop ancienne' });
    }
    await admin.from('restock_requests').update({ notified_at: new Date().toISOString() }).eq('id', r.id).is('notified_at', null);
    const item = r.stock_items as unknown as { name: string; unit: string; emoji: string | null } | null;
    const loc = r.locations as unknown as { name: string } | null;
    clubId = r.club_id; flag = 'on_restock';
    payload = {
      title: `Il manque ${item?.name ?? 'un article'}`,
      body: `${loc?.name ?? 'Un comptoir'}${r.quantity ? ` demande ${Number(r.quantity)} ${item?.unit === 'unité' ? '' : item?.unit ?? ''}`.trimEnd() : ' en manque'}.`,
      url: '/gestion/transferts', tag: `restock-${r.id}`,
    };
  } else if (input.kind === 'order_list' && input.club_id) {
    if (!memberOf(input.club_id, 'commandes')) return json(403, { error: 'Permission refusée' });
    const items = Math.max(0, Math.round(Number(input.items) || 0));
    const total = Math.max(0, Number(input.total) || 0);
    clubId = input.club_id; flag = 'on_order_list';
    payload = {
      title: 'Liste de commande prête',
      body: `${items} article${items > 1 ? 's' : ''} à commander, environ ${new Intl.NumberFormat('fr-FR', { style: 'currency', currency: 'EUR' }).format(total)}.`,
      url: '/gestion/commande', tag: `order-${clubId}`,
    };
  } else {
    return json(400, { error: 'Requête inconnue' });
  }

  // Destinataires choisis par le club
  const { data: recips } = await admin.from('notification_recipients')
    .select('by_push, by_email, memberships!inner(active, profile_id, profiles(email))')
    .eq('club_id', clubId).eq(flag, true);
  const rows = (recips ?? []) as unknown as { by_push: boolean; by_email: boolean; memberships: { active: boolean; profile_id: string; profiles: { email: string | null } | null } }[];
  const active = rows.filter((r) => r.memberships?.active);
  const pushProfiles = active.filter((r) => r.by_push).map((r) => r.memberships.profile_id);
  const emails = [...new Set(active.filter((r) => r.by_email && r.memberships.profiles?.email).map((r) => r.memberships.profiles!.email!))];

  const sent = { push: 0, email: 0 };
  const skipped: string[] = [];
  const origin = process.env.NEXT_PUBLIC_SITE_URL ?? new URL(req.url).origin;

  // Push
  const vapidPublic = process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY, vapidPrivate = process.env.VAPID_PRIVATE_KEY;
  if (pushProfiles.length && vapidPublic && vapidPrivate) {
    webpush.setVapidDetails(process.env.VAPID_SUBJECT ?? 'mailto:contact@example.com', vapidPublic, vapidPrivate);
    const { data: subs } = await admin.from('push_subscriptions').select('id, endpoint, p256dh, auth').in('profile_id', pushProfiles);
    await Promise.all((subs ?? []).map(async (s) => {
      try {
        await webpush.sendNotification({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, JSON.stringify(payload), { TTL: 600, urgency: 'high' });
        sent.push++;
      } catch (e) {
        const code = (e as { statusCode?: number }).statusCode;
        if (code === 404 || code === 410) await admin.from('push_subscriptions').delete().eq('id', s.id); // abonnement expiré
        else console.warn('[notify] push refusé', code ?? '', (e as Error).message);
      }
    }));
  } else if (pushProfiles.length) skipped.push('push non configuré (clés VAPID)');

  // E-mail
  const resend = process.env.RESEND_API_KEY, from = process.env.NOTIFY_FROM_EMAIL;
  if (emails.length && resend && from) {
    const r = await fetch('https://api.resend.com/emails', {
      method: 'POST', headers: { Authorization: `Bearer ${resend}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        from, to: emails, subject: payload.title,
        text: `${payload.body}\n\n${origin}${payload.url}`,
        html: `<p style="font-size:16px"><strong>${esc(payload.title)}</strong></p><p>${esc(payload.body)}</p><p><a href="${origin}${payload.url}">Ouvrir Comptoir</a></p>`,
      }),
    });
    if (r.ok) sent.email = emails.length; else skipped.push(`e-mail refusé (${r.status})`);
  } else if (emails.length) skipped.push('e-mail non configuré (RESEND_API_KEY, NOTIFY_FROM_EMAIL)');

  return json(200, { sent, recipients: { push: pushProfiles.length, email: emails.length }, skipped });
}
