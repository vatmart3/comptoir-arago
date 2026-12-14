// Ajout d'un membre qui se connecte par e-mail (responsable, trésorier…).
//   { club_id, display_name, email, role_id, password }
// Crée le compte avec un mot de passe provisoire choisi par l'administrateur (il le transmet de vive voix ;
// la personne le change ensuite avec « Mot de passe oublié »). Si l'adresse a déjà un compte COMPTOIR
// (membre d'un autre club, par exemple), on la rattache sans toucher à son mot de passe.
import { createClient } from '@supabase/supabase-js';

export const runtime = 'nodejs';

const URL_ = process.env.NEXT_PUBLIC_SUPABASE_URL!;
const ANON = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!;
const SERVICE = process.env.SUPABASE_SERVICE_ROLE_KEY;

const json = (status: number, body: unknown) => Response.json(body, { status });

export async function POST(req: Request) {
  if (!SERVICE) return json(503, { error: 'SUPABASE_SERVICE_ROLE_KEY manquante côté serveur' });
  const token = req.headers.get('authorization')?.replace(/^Bearer\s+/i, '');
  if (!token) return json(401, { error: 'Non connecté' });
  let input: { club_id?: string; display_name?: string; email?: string; role_id?: string; password?: string };
  try { input = await req.json(); } catch { return json(400, { error: 'JSON invalide' }); }

  const clubId = String(input.club_id ?? '');
  const name = String(input.display_name ?? '').trim();
  const email = String(input.email ?? '').trim().toLowerCase();
  const password = String(input.password ?? '');
  if (name.length < 2) return json(400, { error: 'Prénom trop court' });
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return json(400, { error: 'Adresse e-mail invalide' });

  // L'appelant doit avoir la permission « équipe » sur ce club
  const asUser = createClient(URL_, ANON, { auth: { persistSession: false }, global: { headers: { Authorization: `Bearer ${token}` } } });
  const { data: ctx, error: ctxErr } = await asUser.rpc('my_context');
  if (ctxErr || !ctx) return json(401, { error: 'Session invalide' });
  const allowed = (ctx as { memberships: { club_id: string; role: { permissions: string[] } }[] }).memberships
    .some((m) => m.club_id === clubId && m.role.permissions.includes('equipe'));
  if (!allowed) return json(403, { error: 'Permission refusée' });

  const admin = createClient(URL_, SERVICE, { auth: { persistSession: false } });
  const { data: role } = await admin.from('roles').select('id').eq('club_id', clubId).eq('id', input.role_id ?? '').maybeSingle();
  if (!role) return json(400, { error: 'Rôle inconnu' });

  // Profil existant pour cette adresse ?
  const { data: existing } = await admin.from('profiles').select('id, auth_user_id').ilike('email', email).limit(1).maybeSingle();
  let profileId = existing?.id as string | undefined;
  let accountExisted = !!existing;

  if (!profileId) {
    if (password.length < 8) return json(400, { error: 'Mot de passe provisoire : 8 caractères minimum' });
    const { data: created, error } = await admin.auth.admin.createUser({ email, password, email_confirm: true, user_metadata: { display_name: name } });
    let authId: string | null = created?.user?.id ?? null;
    if (error) {
      // compte déjà présent côté authentification : le profil sera rattaché à sa prochaine connexion
      if (!/already|registered|exists/i.test(error.message)) return json(400, { error: error.message });
      authId = null; accountExisted = true;
    }
    const { data: p, error: pErr } = await admin.from('profiles').insert({ auth_user_id: authId, display_name: name, email }).select('id').single();
    if (pErr) return json(400, { error: pErr.message });
    profileId = p.id;
  }

  const { data: m, error: mErr } = await admin.from('memberships')
    .insert({ club_id: clubId, profile_id: profileId, role_id: role.id, display_name: name }).select('id').single();
  if (mErr) {
    if (/memberships_club_name_uq/.test(mErr.message)) return json(409, { error: `Le prénom « ${name} » est déjà utilisé dans l'équipe : ajoutez une initiale.` });
    if (/memberships_club_id_profile_id_key/.test(mErr.message)) return json(409, { error: 'Cette personne fait déjà partie de l\'équipe.' });
    return json(400, { error: mErr.message });
  }
  return json(200, { status: 'ok', membership_id: m.id, account_existed: accountExisted });
}
