-- =====================================================================
-- COMPTOIR — accès : contexte utilisateur, connexion bénévoles QR + PIN,
-- tablette du club, gestion de l'équipe.
-- =====================================================================

-- Contexte complet de l'utilisateur courant (appelé au démarrage de l'appli)
create or replace function public.my_context()
returns jsonb language sql stable security definer set search_path = public, pg_temp as $$
  with prof as (
    select p.* from public.profiles p where p.id = app.current_profile_id()
  ), ds as (
    select * from app.current_device_session() where id is not null
  )
  select jsonb_build_object(
    'auth_user_id', auth.uid(),
    'profile', (select jsonb_build_object('id', id, 'display_name', display_name, 'email', email, 'linked', auth_user_id is not null) from prof),
    'memberships', coalesce((
      select jsonb_agg(jsonb_build_object(
        'membership_id', m.id, 'club_id', m.club_id, 'display_name', m.display_name,
        'role', jsonb_build_object('id', r.id, 'name', r.name, 'permissions', r.permissions),
        'club', jsonb_build_object('id', c.id, 'name', c.name, 'short_name', c.short_name, 'slug', c.slug,
                                   'color_primary', c.color_primary, 'color_secondary', c.color_secondary,
                                   'color_accent', c.color_accent, 'logo_url', c.logo_url)
      ) order by c.name)
      from public.memberships m
      join public.roles r on r.id = m.role_id
      join public.clubs c on c.id = m.club_id
      join public.profiles p on p.id = m.profile_id
      where p.auth_user_id = auth.uid() and m.active
    ), '[]'::jsonb),
    'device_session', (
      select jsonb_build_object(
        'id', ds.id, 'club_id', ds.club_id, 'register_session_id', ds.register_session_id,
        'event_id', ds.event_id, 'register_id', ds.register_id, 'location_id', ds.location_id,
        'profile_id', ds.profile_id, 'membership_id', ds.membership_id, 'via', ds.via, 'expires_at', ds.expires_at,
        'display_name', m.display_name,
        'permissions', r.permissions,
        'register_name', rg.name, 'location_name', l.name, 'event_name', e.name, 'event_opponent', e.opponent,
        'club', jsonb_build_object('id', c.id, 'name', c.name, 'short_name', c.short_name,
                                   'color_primary', c.color_primary, 'color_secondary', c.color_secondary,
                                   'color_accent', c.color_accent, 'logo_url', c.logo_url)
      )
      from ds
      join public.memberships m on m.id = ds.membership_id
      join public.roles r on r.id = m.role_id
      join public.registers rg on rg.id = ds.register_id
      join public.locations l on l.id = ds.location_id
      join public.events e on e.id = ds.event_id
      join public.clubs c on c.id = ds.club_id
    )
  )
$$;

-- Crée le profil d'un compte e-mail à sa première connexion (rattachement par e-mail invité)
create or replace function public.ensure_profile()
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_uid uuid := auth.uid();
  v_email text := lower(coalesce(auth.jwt()->>'email', ''));
  v_p public.profiles;
begin
  if v_uid is null then raise exception 'Non authentifié'; end if;
  if coalesce((auth.jwt()->>'is_anonymous')::boolean, false) then return null; end if;
  select * into v_p from public.profiles where auth_user_id = v_uid;
  if found then return to_jsonb(v_p); end if;
  -- profil pré-créé par un admin avec cet e-mail ?
  select * into v_p from public.profiles where auth_user_id is null and lower(email) = v_email and v_email <> '' limit 1;
  if found then
    update public.profiles set auth_user_id = v_uid where id = v_p.id returning * into v_p;
    return to_jsonb(v_p);
  end if;
  insert into public.profiles (auth_user_id, display_name, email)
  values (v_uid, coalesce(nullif(split_part(v_email, '@', 1), ''), 'Utilisateur'), nullif(v_email, ''))
  returning * into v_p;
  return to_jsonb(v_p);
end $$;

-- ---------------------------------------------------------------------
-- PIN
-- ---------------------------------------------------------------------
create or replace function app.check_pin_format(p_pin text)
returns void language plpgsql immutable as $$
begin
  if p_pin is null or p_pin !~ '^[0-9]{4}$' then raise exception 'Le PIN doit comporter 4 chiffres'; end if;
end $$;

create or replace function app.set_pin(p_membership uuid, p_pin text)
returns void language plpgsql security definer set search_path = public, extensions, pg_temp as $$
begin
  perform app.check_pin_format(p_pin);
  insert into public.member_pins (membership_id, pin_hash) values (p_membership, extensions.crypt(p_pin, extensions.gen_salt('bf', 8)))
  on conflict (membership_id) do update set pin_hash = excluded.pin_hash, updated_at = now();
end $$;

create or replace function app.pin_ok(p_membership uuid, p_pin text)
returns boolean language sql stable security definer set search_path = public, extensions, pg_temp as $$
  select exists (select 1 from public.member_pins where membership_id = p_membership
                 and pin_hash = extensions.crypt(p_pin, pin_hash))
$$;

create or replace function public.set_member_pin(p_membership_id uuid, p_pin text)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare v_m public.memberships;
begin
  select * into v_m from public.memberships where id = p_membership_id;
  if not found then raise exception 'Membre introuvable'; end if;
  if not (app.has_perm(v_m.club_id, 'equipe')
          or v_m.profile_id = (select id from public.profiles where auth_user_id = auth.uid())) then
    raise exception 'Permission refusée' using errcode = '42501';
  end if;
  perform app.set_pin(v_m.id, p_pin);
  perform app.audit(v_m.club_id, 'pin', 'memberships', v_m.id::text, jsonb_build_object('membre', v_m.display_name));
  return jsonb_build_object('status', 'ok');
end $$;

-- Vue d'ensemble de l'équipe : qui a un compte e-mail, qui a un PIN, dernière caisse tenue
create or replace function public.team_overview(p_club_id uuid)
returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  perform app.require_perm(p_club_id, 'equipe');
  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'membership_id', m.id, 'profile_id', m.profile_id, 'display_name', m.display_name, 'active', m.active,
      'role_id', m.role_id, 'email', p.email, 'linked', p.auth_user_id is not null,
      'has_pin', exists (select 1 from public.member_pins mp where mp.membership_id = m.id),
      'last_register_at', (select max(ds.created_at) from public.device_sessions ds where ds.membership_id = m.id),
      'created_at', m.created_at
    ) order by m.active desc, lower(m.display_name))
    from public.memberships m join public.profiles p on p.id = m.profile_id
    where m.club_id = p_club_id), '[]'::jsonb);
end $$;

-- Ajout d'un bénévole (sans compte) par un responsable
create or replace function public.create_volunteer(p_club_id uuid, p_display_name text, p_pin text, p_role_id uuid default null)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare v_profile uuid; v_role uuid; v_m uuid;
begin
  perform app.require_perm(p_club_id, 'equipe');
  if coalesce(length(trim(p_display_name)), 0) < 2 then raise exception 'Prénom trop court'; end if;
  perform app.check_pin_format(p_pin);
  v_role := coalesce(p_role_id, (select id from public.roles where club_id = p_club_id and is_volunteer_default limit 1));
  insert into public.profiles (display_name) values (trim(p_display_name)) returning id into v_profile;
  insert into public.memberships (club_id, profile_id, role_id, display_name)
  values (p_club_id, v_profile, v_role, trim(p_display_name)) returning id into v_m;
  perform app.set_pin(v_m, p_pin);
  return jsonb_build_object('status', 'ok', 'membership_id', v_m, 'profile_id', v_profile);
end $$;

-- ---------------------------------------------------------------------
-- Connexion d'un appareil à une caisse
-- ---------------------------------------------------------------------
create or replace function app.attach_device(p_rs public.register_sessions, p_name text, p_pin text,
                                             p_device_label text, p_via text, p_tablet uuid)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_uid uuid := auth.uid();
  v_name text := trim(coalesce(p_name, ''));
  v_m public.memberships;
  v_settings public.settings;
  v_failures integer;
  v_profile uuid;
  v_ds uuid;
  v_created boolean := false;
begin
  if v_uid is null then raise exception 'Non authentifié' using errcode = '28000'; end if;
  if length(v_name) < 2 then raise exception 'Tapez votre prénom'; end if;
  perform app.check_pin_format(p_pin);
  if p_rs.status <> 'ouverte' or not exists (select 1 from public.events where id = p_rs.event_id and status = 'ouverte') then
    raise exception 'Cette caisse n''est pas ouverte';
  end if;

  -- Anti force brute : 6 échecs en 10 min par prénom et par caisse
  select count(*) into v_failures from public.join_attempts
  where register_session_id = p_rs.id and lower(display_name) = lower(v_name) and not success
    and created_at > now() - interval '10 minutes';
  if v_failures >= 6 then raise exception 'Trop de tentatives : patientez 10 minutes ou demandez au responsable.'; end if;

  select * into v_settings from public.settings where club_id = p_rs.club_id;
  select * into v_m from public.memberships where club_id = p_rs.club_id and lower(display_name) = lower(v_name);

  if not found then
    if not coalesce(v_settings.allow_volunteer_self_signup, false) then
      -- on RETOURNE l'erreur (au lieu de lever une exception) pour que la tentative reste enregistrée
      insert into public.join_attempts (register_session_id, tablet_id, auth_user_id, display_name, success)
      values (p_rs.id, p_tablet, v_uid, v_name, false);
      return jsonb_build_object('status', 'error', 'message', 'Prénom inconnu : demandez au responsable de vous ajouter.');
    end if;
    -- Première fois : on crée le bénévole avec ce PIN (zéro friction)
    insert into public.profiles (display_name) values (v_name) returning id into v_profile;
    insert into public.memberships (club_id, profile_id, role_id, display_name)
    values (p_rs.club_id, v_profile,
            (select id from public.roles where club_id = p_rs.club_id and is_volunteer_default order by sort_order limit 1),
            v_name)
    returning * into v_m;
    perform app.set_pin(v_m.id, p_pin);
    v_created := true;
  else
    if not v_m.active then raise exception 'Ce compte est désactivé'; end if;
    if not exists (select 1 from public.member_pins where membership_id = v_m.id) then
      perform app.set_pin(v_m.id, p_pin);  -- premier PIN choisi par le bénévole
    elsif not app.pin_ok(v_m.id, p_pin) then
      insert into public.join_attempts (register_session_id, tablet_id, auth_user_id, display_name, success)
      values (p_rs.id, p_tablet, v_uid, v_name, false);
      return jsonb_build_object('status', 'error', 'message', 'PIN incorrect',
                                'remaining', greatest(0, 5 - v_failures));
    end if;
  end if;

  if not app.membership_has_perm(v_m.id, 'caisse') then raise exception 'Ce rôle ne permet pas d''encaisser'; end if;

  insert into public.join_attempts (register_session_id, tablet_id, auth_user_id, display_name, success)
  values (p_rs.id, p_tablet, v_uid, v_name, true);

  -- Un appareil = une caisse à la fois
  update public.device_sessions set revoked_at = now() where auth_user_id = v_uid and revoked_at is null;
  insert into public.device_sessions (club_id, auth_user_id, profile_id, membership_id, register_session_id, event_id,
                                      register_id, location_id, device_label, via)
  values (p_rs.club_id, v_uid, v_m.profile_id, v_m.id, p_rs.id, p_rs.event_id, p_rs.register_id, p_rs.location_id,
          p_device_label, p_via)
  returning id into v_ds;
  if p_tablet is not null then update public.tablet_devices set last_used_at = now() where id = p_tablet; end if;
  return jsonb_build_object('status', 'ok', 'device_session_id', v_ds, 'created', v_created, 'display_name', v_m.display_name);
end $$;

-- Infos publiques d'un QR code (avant connexion)
create or replace function public.join_info(p_token text)
returns jsonb language sql stable security definer set search_path = public, pg_temp as $$
  select jsonb_build_object(
    'register_session_id', rs.id, 'status', rs.status, 'event_status', e.status,
    'register_name', r.name, 'location_name', l.name, 'event_name', e.name, 'event_opponent', e.opponent,
    'club', jsonb_build_object('name', c.name, 'short_name', c.short_name, 'color_primary', c.color_primary,
                               'color_secondary', c.color_secondary, 'color_accent', c.color_accent, 'logo_url', c.logo_url))
  from public.register_sessions rs
  join public.registers r on r.id = rs.register_id
  join public.locations l on l.id = rs.location_id
  join public.events e on e.id = rs.event_id
  join public.clubs c on c.id = rs.club_id
  where rs.join_token = p_token
$$;

create or replace function public.join_register(p_token text, p_name text, p_pin text, p_device_label text default null)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare v_rs public.register_sessions;
begin
  select * into v_rs from public.register_sessions where join_token = p_token;
  if not found then raise exception 'QR code inconnu ou expiré'; end if;
  return app.attach_device(v_rs, p_name, p_pin, p_device_label, 'qr', null);
end $$;

-- Un admin/responsable connecté par e-mail encaisse lui-même
create or replace function public.member_open_caisse(p_register_session_id uuid, p_device_label text default null)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare v_rs public.register_sessions; v_m public.memberships; v_ds uuid;
begin
  select * into v_rs from public.register_sessions where id = p_register_session_id and status = 'ouverte';
  if not found then raise exception 'Caisse non ouverte'; end if;
  perform app.require_perm(v_rs.club_id, 'caisse');
  select m.* into v_m from public.memberships m join public.profiles p on p.id = m.profile_id
  where p.auth_user_id = auth.uid() and m.club_id = v_rs.club_id;
  update public.device_sessions set revoked_at = now() where auth_user_id = auth.uid() and revoked_at is null;
  insert into public.device_sessions (club_id, auth_user_id, profile_id, membership_id, register_session_id, event_id,
                                      register_id, location_id, device_label, via)
  values (v_rs.club_id, auth.uid(), v_m.profile_id, v_m.id, v_rs.id, v_rs.event_id, v_rs.register_id, v_rs.location_id,
          p_device_label, 'membre')
  returning id into v_ds;
  return jsonb_build_object('status', 'ok', 'device_session_id', v_ds);
end $$;

create or replace function public.leave_caisse()
returns void language sql security definer set search_path = public, pg_temp as $$
  update public.device_sessions set revoked_at = now() where auth_user_id = auth.uid() and revoked_at is null
$$;

-- ---------------------------------------------------------------------
-- Tablette du club
-- ---------------------------------------------------------------------
create or replace function public.pair_tablet(p_club_id uuid, p_label text)
returns text language plpgsql security definer set search_path = public, extensions, pg_temp as $$
declare v_token text := encode(extensions.gen_random_bytes(24), 'hex');
begin
  if not (app.has_perm(p_club_id, 'reglages') or app.has_perm(p_club_id, 'soirees')) then
    raise exception 'Permission refusée' using errcode = '42501';
  end if;
  insert into public.tablet_devices (club_id, label, token_hash, created_by)
  values (p_club_id, coalesce(nullif(trim(p_label), ''), 'Tablette'), encode(extensions.digest(v_token, 'sha256'), 'hex'),
          app.current_profile_id());
  return v_token;
end $$;

create or replace function app.tablet_from_token(p_token text)
returns public.tablet_devices language sql stable security definer set search_path = public, extensions, pg_temp as $$
  select * from public.tablet_devices
  where token_hash = encode(extensions.digest(coalesce(p_token, ''), 'sha256'), 'hex') and revoked_at is null
$$;

create or replace function public.tablet_info(p_token text)
returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
declare v_t public.tablet_devices;
begin
  v_t := app.tablet_from_token(p_token);
  if v_t.id is null then raise exception 'Tablette non reconnue : associez-la depuis les réglages.'; end if;
  return jsonb_build_object(
    'tablet', jsonb_build_object('id', v_t.id, 'label', v_t.label),
    'club', (select jsonb_build_object('name', name, 'short_name', short_name, 'color_primary', color_primary,
                                       'color_secondary', color_secondary, 'color_accent', color_accent, 'logo_url', logo_url)
             from public.clubs where id = v_t.club_id),
    'registers', coalesce((
      select jsonb_agg(jsonb_build_object('register_session_id', rs.id, 'register_name', r.name,
                                          'location_name', l.name, 'event_name', e.name) order by r.sort_order, r.name)
      from public.register_sessions rs
      join public.registers r on r.id = rs.register_id
      join public.locations l on l.id = rs.location_id
      join public.events e on e.id = rs.event_id
      where rs.club_id = v_t.club_id and rs.status = 'ouverte' and e.status = 'ouverte'), '[]'::jsonb),
    'volunteers', coalesce((
      select jsonb_agg(m.display_name order by m.display_name)
      from public.memberships m
      where m.club_id = v_t.club_id and m.active and app.membership_has_perm(m.id, 'caisse')), '[]'::jsonb)
  );
end $$;

create or replace function public.tablet_join(p_token text, p_register_session_id uuid, p_name text, p_pin text)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare v_t public.tablet_devices; v_rs public.register_sessions;
begin
  v_t := app.tablet_from_token(p_token);
  if v_t.id is null then raise exception 'Tablette non reconnue'; end if;
  select * into v_rs from public.register_sessions where id = p_register_session_id and club_id = v_t.club_id;
  if not found then raise exception 'Caisse inconnue'; end if;
  return app.attach_device(v_rs, p_name, p_pin, v_t.label, 'tablette', v_t.id);
end $$;

create or replace function public.revoke_tablet(p_tablet_id uuid)
returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare v_club uuid;
begin
  select club_id into v_club from public.tablet_devices where id = p_tablet_id;
  perform app.require_perm(v_club, 'reglages');
  update public.tablet_devices set revoked_at = now() where id = p_tablet_id;
end $$;

