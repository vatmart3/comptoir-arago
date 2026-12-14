-- =====================================================================
-- COMPTOIR — seed de développement / démonstration
-- Crée le club l'Arago (Sète), deux comptes de démo et 3 soirées passées.
--   admin@comptoir.demo / comptoir-demo   (Admin — MJAGENCY)
--   resp@comptoir.demo  / comptoir-demo   (Responsable buvette)
--   Bénévoles : Léa, Hugo, Manon, Yanis, Chloé, Nathan, Inès, Théo, Camille — PIN 1234
-- En production, utilisez plutôt : npm run club:create (voir README).
-- =====================================================================

do $$
declare
  v_club uuid;
  v_admin_uid uuid := '00000000-0000-4000-8000-00000000a001';
  v_resp_uid uuid := '00000000-0000-4000-8000-00000000a002';
  v_admin_profile uuid;
  v_resp_profile uuid;
  u record;
begin
  -- Comptes Supabase Auth de démonstration
  for u in select * from (values (v_admin_uid, 'admin@comptoir.demo'), (v_resp_uid, 'resp@comptoir.demo')) as x(id, email) loop
    insert into auth.users (instance_id, id, aud, role, email, encrypted_password, email_confirmed_at,
                            raw_app_meta_data, raw_user_meta_data, created_at, updated_at,
                            confirmation_token, recovery_token, email_change_token_new, email_change)
    values ('00000000-0000-0000-0000-000000000000', u.id, 'authenticated', 'authenticated', u.email,
            extensions.crypt('comptoir-demo', extensions.gen_salt('bf')), now(),
            '{"provider":"email","providers":["email"]}', '{}', now(), now(), '', '', '', '')
    on conflict (id) do nothing;
    insert into auth.identities (id, user_id, provider_id, identity_data, provider, last_sign_in_at, created_at, updated_at)
    values (gen_random_uuid(), u.id, u.id::text, jsonb_build_object('sub', u.id::text, 'email', u.email, 'email_verified', true),
            'email', now(), now(), now())
    on conflict do nothing;
  end loop;

  v_club := app.bootstrap_club('Arago de Sète', 'Arago', 'arago-sete', 'Sète');

  insert into public.profiles (auth_user_id, display_name, email) values (v_admin_uid, 'MJAGENCY', 'admin@comptoir.demo')
  returning id into v_admin_profile;
  insert into public.profiles (auth_user_id, display_name, email) values (v_resp_uid, 'Sandrine', 'resp@comptoir.demo')
  returning id into v_resp_profile;
  perform app.add_member(v_club, v_admin_profile, 'Admin', 'MJAGENCY', '0000');
  perform app.add_member(v_club, v_resp_profile, 'Responsable', 'Sandrine', '2580');

  -- Destinataires des alertes de réappro et de la liste de commande
  insert into public.notification_recipients (club_id, membership_id, by_push, by_email)
  select v_club, m.id, true, true from public.memberships m where m.profile_id = v_resp_profile;

  perform app.generate_demo_data(v_club);
end $$;
