-- =====================================================================
-- COMPTOIR — identité, permissions, RLS, immuabilité, audit
-- =====================================================================

-- ---------------------------------------------------------------------
-- Identité courante
-- ---------------------------------------------------------------------

-- Session d'appareil (caisse) VALIDE de l'utilisateur courant :
-- non révoquée, non expirée, caisse et soirée toujours ouvertes.
create or replace function app.current_device_session()
returns public.device_sessions
language sql stable security definer set search_path = public, pg_temp as $$
  select ds.*
  from public.device_sessions ds
  join public.register_sessions rs on rs.id = ds.register_session_id
  join public.events e on e.id = ds.event_id
  where ds.auth_user_id = auth.uid()
    and ds.revoked_at is null
    and ds.expires_at > now()
    and rs.status = 'ouverte'
    and e.status = 'ouverte'
  order by ds.created_at desc
  limit 1
$$;

-- Profil courant : compte lié (admin/responsable) sinon bénévole via session d'appareil
create or replace function app.current_profile_id()
returns uuid
language sql stable security definer set search_path = public, pg_temp as $$
  select coalesce(
    (select p.id from public.profiles p where p.auth_user_id = auth.uid()),
    (select (app.current_device_session()).profile_id)
  )
$$;

-- Clubs accessibles : adhésions actives d'un compte lié + club de la session d'appareil valide
create or replace function app.my_club_ids()
returns uuid[]
language sql stable security definer set search_path = public, pg_temp as $$
  select coalesce(array_agg(distinct club_id), '{}') from (
    select m.club_id
    from public.memberships m
    join public.profiles p on p.id = m.profile_id
    where p.auth_user_id = auth.uid() and m.active
    union all
    select (app.current_device_session()).club_id
  ) s where club_id is not null
$$;

-- Clubs où l'utilisateur courant détient une permission donnée
create or replace function app.clubs_with_perm(p_perm text)
returns uuid[]
language sql stable security definer set search_path = public, pg_temp as $$
  select coalesce(array_agg(distinct club_id), '{}') from (
    -- compte lié
    select m.club_id
    from public.memberships m
    join public.profiles p on p.id = m.profile_id
    join public.roles r on r.id = m.role_id
    where p.auth_user_id = auth.uid() and m.active and p_perm = any(r.permissions)
    union all
    -- bénévole connecté à une caisse : permissions de son rôle
    select m.club_id
    from public.memberships m
    join public.roles r on r.id = m.role_id
    where m.id = (app.current_device_session()).membership_id
      and m.active and p_perm = any(r.permissions)
  ) s
$$;

create or replace function app.has_perm(p_club uuid, p_perm text)
returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select p_club = any(app.clubs_with_perm(p_perm))
$$;

create or replace function app.is_member(p_club uuid)
returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select p_club = any(app.my_club_ids())
$$;

create or replace function app.require_perm(p_club uuid, p_perm text)
returns void
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  if p_club is null or not app.has_perm(p_club, p_perm) then
    raise exception 'Permission refusée (%)', p_perm using errcode = '42501';
  end if;
end $$;

grant usage on schema app to anon, authenticated, service_role;
grant execute on all functions in schema app to authenticated, service_role;

-- ---------------------------------------------------------------------
-- Immuabilité : stock_movements, ticket_lines, audit_log
-- ---------------------------------------------------------------------
create or replace function app.forbid_change()
returns trigger language plpgsql as $$
begin
  raise exception 'La table % est en ajout seul : pour corriger, ajoutez un mouvement inverse avec un motif.', tg_table_name
    using errcode = '42501';
end $$;

create trigger stock_movements_immutable before update or delete on public.stock_movements
  for each row execute function app.forbid_change();
create trigger stock_movements_no_truncate before truncate on public.stock_movements
  for each statement execute function app.forbid_change();
create trigger ticket_lines_immutable before update or delete on public.ticket_lines
  for each row execute function app.forbid_change();
create trigger audit_log_immutable before update or delete on public.audit_log
  for each row execute function app.forbid_change();

-- Les écritures sur ces tables passent exclusivement par les fonctions RPC (security definer)
revoke insert, update, delete, truncate on
  public.stock_movements, public.tickets, public.ticket_lines, public.client_ops,
  public.receptions, public.reception_lines, public.transfers, public.transfer_lines,
  public.restock_requests, public.inventory_counts, public.inventory_count_lines,
  public.register_sessions, public.device_sessions, public.tablet_devices, public.join_attempts,
  public.member_pins, public.audit_log
from anon, authenticated;
revoke all on public.member_pins, public.join_attempts, public.client_ops from anon, authenticated;
revoke all on all tables in schema public from anon;
grant select on public.clubs to anon; -- filtré par RLS (aucune ligne visible pour anon)

-- ---------------------------------------------------------------------
-- Audit générique
-- ---------------------------------------------------------------------
create or replace function app.audit(p_club uuid, p_action text, p_entity text, p_entity_id text, p_details jsonb)
returns void language sql security definer set search_path = public, pg_temp as $$
  insert into public.audit_log (club_id, profile_id, action, entity, entity_id, details)
  values (p_club, app.current_profile_id(), p_action, p_entity, p_entity_id, p_details)
$$;

create or replace function app.audit_trigger()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_old jsonb := case when tg_op <> 'INSERT' then to_jsonb(old) end;
  v_new jsonb := case when tg_op <> 'DELETE' then to_jsonb(new) end;
  v_diff jsonb;
  v_club uuid;
  v_id text;
begin
  v_club := coalesce((v_new->>'club_id')::uuid, (v_old->>'club_id')::uuid);
  if tg_table_name = 'clubs' then v_club := coalesce((v_new->>'id')::uuid, (v_old->>'id')::uuid); end if;
  v_id := coalesce(v_new->>'id', v_old->>'id', v_new->>'club_id');
  if tg_op = 'UPDATE' then
    select jsonb_object_agg(k, jsonb_build_object('avant', v_old->k, 'apres', v_new->k))
      into v_diff
    from jsonb_object_keys(v_new) k
    where v_new->k is distinct from v_old->k and k not in ('updated_at', 'avg_cost');
    if v_diff is null then return new; end if;
  elsif tg_op = 'INSERT' then
    v_diff := v_new;
  else
    v_diff := v_old;
  end if;
  insert into public.audit_log (club_id, profile_id, action, entity, entity_id, details)
  values (v_club, app.current_profile_id(), lower(tg_op), tg_table_name, v_id, v_diff);
  return coalesce(new, old);
end $$;

create trigger audit_sale_items after insert or update or delete on public.sale_items for each row execute function app.audit_trigger();
create trigger audit_stock_items after insert or update or delete on public.stock_items for each row execute function app.audit_trigger();
create trigger audit_recipes after insert or update or delete on public.recipes for each row execute function app.audit_trigger();
create trigger audit_memberships after insert or update or delete on public.memberships for each row execute function app.audit_trigger();
create trigger audit_roles after insert or update or delete on public.roles for each row execute function app.audit_trigger();
create trigger audit_settings after update on public.settings for each row execute function app.audit_trigger();
create trigger audit_locations after insert or update or delete on public.locations for each row execute function app.audit_trigger();
create trigger audit_registers after insert or update or delete on public.registers for each row execute function app.audit_trigger();
create trigger audit_clubs after update on public.clubs for each row execute function app.audit_trigger();
create trigger audit_events after insert or update or delete on public.events for each row execute function app.audit_trigger();

-- ---------------------------------------------------------------------
-- Garde-fous sur les tables de configuration
-- ---------------------------------------------------------------------
-- Le rôle Admin (système) garde toujours toutes les permissions et ne peut être supprimé
create or replace function app.protect_system_role()
returns trigger language plpgsql as $$
begin
  if tg_op = 'DELETE' then
    if old.is_system then raise exception 'Le rôle % ne peut pas être supprimé', old.name; end if;
    return old;
  end if;
  if new.is_system then new.permissions := app.all_permissions(); end if;
  return new;
end $$;
create trigger roles_protect before insert or update or delete on public.roles
  for each row execute function app.protect_system_role();

-- Le club garde toujours au moins un administrateur actif (sinon plus personne ne peut gérer l'équipe).
-- Désactiver un membre ferme aussi ses caisses en cours sur ses appareils.
create or replace function app.memberships_guard()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
declare v_club uuid := coalesce(new.club_id, old.club_id);
begin
  if tg_op = 'UPDATE' and old.active and not new.active then
    update public.device_sessions set revoked_at = now() where membership_id = new.id and revoked_at is null;
  end if;
  if exists (select 1 from public.clubs where id = v_club)
     and not exists (select 1 from public.memberships m join public.roles r on r.id = m.role_id
                     where m.club_id = v_club and m.active and r.is_system) then
    raise exception 'Le club doit garder au moins un administrateur actif';
  end if;
  return null;
end $$;
create trigger memberships_guard after update or delete on public.memberships
  for each row execute function app.memberships_guard();

-- Interdit de supprimer un emplacement qui a des mouvements (on l'archive)
create or replace function app.protect_location_delete()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if exists (select 1 from public.stock_movements where location_id = old.id) then
    raise exception 'Cet emplacement a un historique de stock : archivez-le au lieu de le supprimer.';
  end if;
  return old;
end $$;
create trigger locations_protect_delete before delete on public.locations
  for each row execute function app.protect_location_delete();

create or replace function app.touch_updated_at()
returns trigger language plpgsql as $$ begin new.updated_at := now(); return new; end $$;
create trigger settings_touch before update on public.settings for each row execute function app.touch_updated_at();
create trigger restock_touch before update on public.restock_requests for each row execute function app.touch_updated_at();

-- ---------------------------------------------------------------------
-- Row Level Security
-- ---------------------------------------------------------------------
alter table public.clubs enable row level security;
alter table public.settings enable row level security;
alter table public.profiles enable row level security;
alter table public.roles enable row level security;
alter table public.memberships enable row level security;
alter table public.member_pins enable row level security;
alter table public.locations enable row level security;
alter table public.registers enable row level security;
alter table public.categories enable row level security;
alter table public.suppliers enable row level security;
alter table public.stock_items enable row level security;
alter table public.stock_item_locations enable row level security;
alter table public.packagings enable row level security;
alter table public.sale_items enable row level security;
alter table public.recipes enable row level security;
alter table public.events enable row level security;
alter table public.register_sessions enable row level security;
alter table public.device_sessions enable row level security;
alter table public.tablet_devices enable row level security;
alter table public.join_attempts enable row level security;
alter table public.tickets enable row level security;
alter table public.ticket_lines enable row level security;
alter table public.receptions enable row level security;
alter table public.reception_lines enable row level security;
alter table public.transfers enable row level security;
alter table public.transfer_lines enable row level security;
alter table public.restock_requests enable row level security;
alter table public.inventory_counts enable row level security;
alter table public.inventory_count_lines enable row level security;
alter table public.stock_movements enable row level security;
alter table public.client_ops enable row level security;
alter table public.notification_recipients enable row level security;
alter table public.push_subscriptions enable row level security;
alter table public.audit_log enable row level security;

-- Clubs / réglages
create policy clubs_select on public.clubs for select to authenticated
  using (array[id] <@ (select app.my_club_ids()));
create policy clubs_update on public.clubs for update to authenticated
  using (array[id] <@ (select app.clubs_with_perm('reglages')))
  with check (array[id] <@ (select app.clubs_with_perm('reglages')));

create policy settings_select on public.settings for select to authenticated
  using (array[club_id] <@ (select app.my_club_ids()));
create policy settings_update on public.settings for update to authenticated
  using (array[club_id] <@ (select app.clubs_with_perm('reglages')))
  with check (array[club_id] <@ (select app.clubs_with_perm('reglages')));

-- Profils : soi-même, ou membres d'un club commun
create policy profiles_select on public.profiles for select to authenticated
  using (
    auth_user_id = auth.uid()
    or id = (select app.current_profile_id())
    or exists (select 1 from public.memberships m
               where m.profile_id = profiles.id and array[m.club_id] <@ (select app.my_club_ids()))
  );
create policy profiles_update_self on public.profiles for update to authenticated
  using (auth_user_id = auth.uid()) with check (auth_user_id = auth.uid());
create policy profiles_update_team on public.profiles for update to authenticated
  using (exists (select 1 from public.memberships m
                 where m.profile_id = profiles.id and array[m.club_id] <@ (select app.clubs_with_perm('equipe'))));

-- Rôles & adhésions
create policy roles_select on public.roles for select to authenticated
  using (array[club_id] <@ (select app.my_club_ids()));
create policy roles_write on public.roles for all to authenticated
  using (array[club_id] <@ (select app.clubs_with_perm('equipe')))
  with check (array[club_id] <@ (select app.clubs_with_perm('equipe')));

create policy memberships_select on public.memberships for select to authenticated
  using (array[club_id] <@ (select app.my_club_ids()));
create policy memberships_write on public.memberships for all to authenticated
  using (array[club_id] <@ (select app.clubs_with_perm('equipe')))
  with check (array[club_id] <@ (select app.clubs_with_perm('equipe')));
-- (member_pins : aucune politique → inaccessible hors RPC)

-- Catalogue & configuration : lecture membres, écriture selon permission
create policy locations_select on public.locations for select to authenticated using (array[club_id] <@ (select app.my_club_ids()));
create policy locations_write on public.locations for all to authenticated
  using (array[club_id] <@ (select app.clubs_with_perm('reglages'))) with check (array[club_id] <@ (select app.clubs_with_perm('reglages')));

create policy registers_select on public.registers for select to authenticated using (array[club_id] <@ (select app.my_club_ids()));
create policy registers_write on public.registers for all to authenticated
  using (array[club_id] <@ (select app.clubs_with_perm('reglages'))) with check (array[club_id] <@ (select app.clubs_with_perm('reglages')));

create policy categories_select on public.categories for select to authenticated using (array[club_id] <@ (select app.my_club_ids()));
create policy categories_write on public.categories for all to authenticated
  using (array[club_id] <@ (select app.clubs_with_perm('catalogue'))) with check (array[club_id] <@ (select app.clubs_with_perm('catalogue')));

create policy sale_items_select on public.sale_items for select to authenticated using (array[club_id] <@ (select app.my_club_ids()));
create policy sale_items_write on public.sale_items for all to authenticated
  using (array[club_id] <@ (select app.clubs_with_perm('catalogue'))) with check (array[club_id] <@ (select app.clubs_with_perm('catalogue')));

create policy recipes_select on public.recipes for select to authenticated using (array[club_id] <@ (select app.my_club_ids()));
create policy recipes_write on public.recipes for all to authenticated
  using (array[club_id] <@ (select app.clubs_with_perm('catalogue'))) with check (array[club_id] <@ (select app.clubs_with_perm('catalogue')));

create policy stock_items_select on public.stock_items for select to authenticated using (array[club_id] <@ (select app.my_club_ids()));
create policy stock_items_write on public.stock_items for all to authenticated
  using (array[club_id] <@ (select app.clubs_with_perm('catalogue'))) with check (array[club_id] <@ (select app.clubs_with_perm('catalogue')));

create policy sil_select on public.stock_item_locations for select to authenticated using (array[club_id] <@ (select app.my_club_ids()));
create policy sil_write on public.stock_item_locations for all to authenticated
  using (club_id = any((select app.clubs_with_perm('catalogue')) || (select app.clubs_with_perm('inventaires'))))
  with check (club_id = any((select app.clubs_with_perm('catalogue')) || (select app.clubs_with_perm('inventaires'))));

create policy packagings_select on public.packagings for select to authenticated using (array[club_id] <@ (select app.my_club_ids()));
create policy packagings_write on public.packagings for all to authenticated
  using (club_id = any((select app.clubs_with_perm('catalogue')) || (select app.clubs_with_perm('receptions'))))
  with check (club_id = any((select app.clubs_with_perm('catalogue')) || (select app.clubs_with_perm('receptions'))));

create policy suppliers_select on public.suppliers for select to authenticated using (array[club_id] <@ (select app.my_club_ids()));
create policy suppliers_write on public.suppliers for all to authenticated
  using (club_id = any((select app.clubs_with_perm('commandes')) || (select app.clubs_with_perm('receptions'))))
  with check (club_id = any((select app.clubs_with_perm('commandes')) || (select app.clubs_with_perm('receptions'))));

-- Soirées
create policy events_select on public.events for select to authenticated using (array[club_id] <@ (select app.my_club_ids()));
create policy events_insert on public.events for insert to authenticated
  with check (array[club_id] <@ (select app.clubs_with_perm('soirees')) and status = 'prevue');
create policy events_update on public.events for update to authenticated
  using (array[club_id] <@ (select app.clubs_with_perm('soirees')))
  with check (array[club_id] <@ (select app.clubs_with_perm('soirees')));
create policy events_delete on public.events for delete to authenticated
  using (array[club_id] <@ (select app.clubs_with_perm('soirees')) and status = 'prevue');

create policy register_sessions_select on public.register_sessions for select to authenticated
  using (
    club_id = any((select app.clubs_with_perm('soirees')) || (select app.clubs_with_perm('bilans')))
    or id = ((select app.current_device_session())).register_session_id
  );

create policy device_sessions_select on public.device_sessions for select to authenticated
  using (auth_user_id = auth.uid() or array[club_id] <@ (select app.clubs_with_perm('soirees')));

create policy tablet_devices_select on public.tablet_devices for select to authenticated
  using (array[club_id] <@ (select app.clubs_with_perm('reglages')));

-- Tickets : responsables / bilans, ou la caisse de la session courante
create policy tickets_select on public.tickets for select to authenticated
  using (
    club_id = any((select app.clubs_with_perm('soirees')) || (select app.clubs_with_perm('bilans')))
    or register_session_id = ((select app.current_device_session())).register_session_id
  );
create policy ticket_lines_select on public.ticket_lines for select to authenticated
  using (
    club_id = any((select app.clubs_with_perm('soirees')) || (select app.clubs_with_perm('bilans')))
    or exists (select 1 from public.tickets t where t.id = ticket_lines.ticket_id
               and t.register_session_id = ((select app.current_device_session())).register_session_id)
  );

-- Stock : tout membre lit (les boutons de caisse affichent le stock du comptoir)
create policy stock_movements_select on public.stock_movements for select to authenticated
  using (array[club_id] <@ (select app.my_club_ids()));

create policy receptions_select on public.receptions for select to authenticated
  using (club_id = any((select app.clubs_with_perm('receptions')) || (select app.clubs_with_perm('stock_voir')) || (select app.clubs_with_perm('bilans'))));
create policy reception_lines_select on public.reception_lines for select to authenticated
  using (array[club_id] <@ (select app.my_club_ids()));

create policy transfers_select on public.transfers for select to authenticated using (array[club_id] <@ (select app.my_club_ids()));
create policy transfer_lines_select on public.transfer_lines for select to authenticated using (array[club_id] <@ (select app.my_club_ids()));
create policy restock_requests_select on public.restock_requests for select to authenticated using (array[club_id] <@ (select app.my_club_ids()));

create policy inventory_counts_select on public.inventory_counts for select to authenticated
  using (club_id = any((select app.clubs_with_perm('inventaires')) || (select app.clubs_with_perm('stock_voir')) || (select app.clubs_with_perm('bilans'))));
create policy inventory_count_lines_select on public.inventory_count_lines for select to authenticated
  using (club_id = any((select app.clubs_with_perm('inventaires')) || (select app.clubs_with_perm('stock_voir')) || (select app.clubs_with_perm('bilans'))));

-- Notifications
create policy notif_recipients_select on public.notification_recipients for select to authenticated
  using (array[club_id] <@ (select app.my_club_ids()));
create policy notif_recipients_write on public.notification_recipients for all to authenticated
  using (array[club_id] <@ (select app.clubs_with_perm('reglages'))) with check (array[club_id] <@ (select app.clubs_with_perm('reglages')));

create policy push_own on public.push_subscriptions for all to authenticated
  using (profile_id = (select app.current_profile_id()))
  with check (profile_id = (select app.current_profile_id()));

-- Audit : lecture pour les gestionnaires
create policy audit_select on public.audit_log for select to authenticated
  using (club_id = any((select app.clubs_with_perm('equipe')) || (select app.clubs_with_perm('reglages')) || (select app.clubs_with_perm('bilans'))));
