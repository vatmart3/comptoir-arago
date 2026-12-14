-- =====================================================================
-- COMPTOIR — opérations métier (RPC). Toute écriture de stock passe ici.
-- =====================================================================

-- ---------------------------------------------------------------------
-- Utilitaires internes
-- ---------------------------------------------------------------------
create or replace function app.item_level(p_item uuid, p_location uuid)
returns numeric language sql stable security definer set search_path = public, pg_temp as $$
  select coalesce(sum(quantity), 0) from public.stock_movements
  where stock_item_id = p_item and location_id = p_location
$$;

create or replace function app.item_total(p_item uuid)
returns numeric language sql stable security definer set search_path = public, pg_temp as $$
  select coalesce(sum(quantity), 0) from public.stock_movements where stock_item_id = p_item
$$;

create or replace function app.membership_has_perm(p_membership uuid, p_perm text)
returns boolean language sql stable security definer set search_path = public, pg_temp as $$
  select exists (select 1 from public.memberships m join public.roles r on r.id = m.role_id
                 where m.id = p_membership and m.active and p_perm = any(r.permissions))
$$;

create or replace function app.draft_rate(p_club uuid)
returns numeric language sql stable security definer set search_path = public, pg_temp as $$
  select coalesce((select draft_loss_pct from public.settings where club_id = p_club), 0) / 100.0
$$;

-- Résout qui envoie une opération de caisse (session d'appareil, même expirée depuis peu,
-- pour que les tickets hors ligne se synchronisent après la clôture) ou responsable.
create or replace function app.resolve_register_actor(p_rs uuid, p_client_at timestamptz, p_perm text)
returns table (profile_id uuid, membership_id uuid, via_device boolean)
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare
  v_ds public.device_sessions;
  v_club uuid;
begin
  if auth.uid() is null then
    raise exception 'Non authentifié' using errcode = '28000';
  end if;
  select club_id into v_club from public.register_sessions where id = p_rs;
  if v_club is null then raise exception 'Caisse inconnue'; end if;

  select * into v_ds from public.device_sessions ds
  where ds.auth_user_id = auth.uid() and ds.register_session_id = p_rs
  order by ds.created_at desc limit 1;

  if found then
    -- Tolérance : une opération faite AVANT la fin de session reste acceptée (hors ligne)
    if v_ds.revoked_at is not null and p_client_at > v_ds.revoked_at + interval '5 minutes' then
      raise exception 'Session de caisse terminée' using errcode = '42501';
    end if;
    if not app.membership_has_perm(v_ds.membership_id, p_perm) then
      raise exception 'Permission refusée (%)', p_perm using errcode = '42501';
    end if;
    return query select v_ds.profile_id, v_ds.membership_id, true;
    return;
  end if;

  if app.has_perm(v_club, 'soirees') then
    return query select app.current_profile_id(), null::uuid, false;
    return;
  end if;
  raise exception 'Permission refusée' using errcode = '42501';
end $$;

-- ---------------------------------------------------------------------
-- Tickets
-- ---------------------------------------------------------------------
-- Cœur : insère un ticket + lignes + mouvements. Idempotent sur l'id du ticket.
create or replace function app.insert_ticket(p jsonb, p_rs public.register_sessions, p_profile uuid, p_late boolean)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_id uuid := (p->>'id')::uuid;
  v_kind text := coalesce(p->>'kind', 'vente');
  v_pay text := nullif(p->>'payment_method', '');
  v_offert text := nullif(p->>'offert_category', '');
  v_at timestamptz := least(coalesce((p->>'client_created_at')::timestamptz, now()), now() + interval '2 minutes');
  v_inserted uuid;
  v_mtype text;
  v_rate numeric := app.draft_rate(p_rs.club_id);
  v_line record;
  v_si public.sale_items;
  v_price numeric;
  v_unit_cost numeric;
  v_total numeric := 0;
  v_cost numeric := 0;
  v_cash numeric := nullif(p->>'cash_given', '')::numeric;
begin
  if v_id is null then raise exception 'Identifiant de ticket manquant'; end if;
  if jsonb_array_length(coalesce(p->'lines', '[]'::jsonb)) = 0 then raise exception 'Ticket vide'; end if;

  insert into public.tickets (id, club_id, event_id, register_session_id, register_id, location_id, profile_id,
                              device_id, kind, payment_method, offert_category, cash_given, late_sync,
                              client_created_at, status)
  values (v_id, p_rs.club_id, p_rs.event_id, p_rs.id, p_rs.register_id, p_rs.location_id, p_profile,
          p->>'device_id', v_kind, case when v_kind = 'vente' then v_pay end,
          case when v_kind = 'offert' then coalesce(v_offert, 'invite') end,
          case when v_pay = 'especes' then v_cash end, p_late, v_at, 'valide')
  on conflict (id) do nothing
  returning id into v_inserted;

  if v_inserted is null then
    return jsonb_build_object('status', 'duplicate', 'id', v_id);
  end if;

  v_mtype := case
    when v_kind = 'vente' then 'vente'
    when v_offert = 'benevole' then 'conso_benevoles'
    when v_offert = 'joueur' then 'conso_joueurs'
    else 'offert' end;

  for v_line in
    select * from jsonb_to_recordset(p->'lines') as x(sale_item_id uuid, quantity integer, unit_price numeric, forced boolean)
  loop
    if coalesce(v_line.quantity, 0) <= 0 then continue; end if;
    select * into v_si from public.sale_items where id = v_line.sale_item_id and club_id = p_rs.club_id;
    if not found then raise exception 'Article inconnu : %', v_line.sale_item_id; end if;
    v_price := coalesce(v_line.unit_price, v_si.price);

    -- Coût réel d'une unité vendue (nomenclature × CMP, perte pression incluse pour la pression)
    select coalesce(sum(r.quantity * si.avg_cost * case when si.is_draft and v_rate > 0 then 1 / (1 - v_rate) else 1 end), 0)
      into v_unit_cost
    from public.recipes r join public.stock_items si on si.id = r.stock_item_id
    where r.sale_item_id = v_si.id;

    insert into public.ticket_lines (club_id, ticket_id, sale_item_id, name, quantity, unit_price, line_total, unit_cost, forced)
    values (p_rs.club_id, v_id, v_si.id, v_si.name, v_line.quantity, v_price, round(v_price * v_line.quantity, 2),
            round(v_unit_cost, 4), coalesce(v_line.forced, false));

    -- Décompte du stock du comptoir selon la nomenclature
    insert into public.stock_movements (club_id, stock_item_id, location_id, quantity, type, reason, unit_cost,
                                        profile_id, device_id, event_id, register_id, ticket_id, occurred_at)
    select p_rs.club_id, r.stock_item_id, p_rs.location_id, -(r.quantity * v_line.quantity), v_mtype,
           v_si.name, si.avg_cost, p_profile, p->>'device_id', p_rs.event_id, p_rs.register_id, v_id, v_at
    from public.recipes r join public.stock_items si on si.id = r.stock_item_id
    where r.sale_item_id = v_si.id;

    -- Perte pression (mousse) : x % par fût, imputée au volume tiré
    if v_rate > 0 then
      insert into public.stock_movements (club_id, stock_item_id, location_id, quantity, type, reason, unit_cost,
                                          profile_id, device_id, event_id, register_id, ticket_id, occurred_at)
      select p_rs.club_id, r.stock_item_id, p_rs.location_id,
             -round(r.quantity * v_line.quantity * v_rate / (1 - v_rate), 4), 'perte_pression',
             'Mousse (' || round(v_rate * 100, 1) || ' %)', si.avg_cost, p_profile, p->>'device_id',
             p_rs.event_id, p_rs.register_id, v_id, v_at
      from public.recipes r join public.stock_items si on si.id = r.stock_item_id
      where r.sale_item_id = v_si.id and si.is_draft;
    end if;

    v_total := v_total + round(v_price * v_line.quantity, 2);
    v_cost := v_cost + v_unit_cost * v_line.quantity;
  end loop;

  update public.tickets set
    total = case when v_kind = 'vente' then v_total else 0 end,
    cost_total = round(v_cost, 4),
    change_given = case when v_pay = 'especes' and v_cash is not null then greatest(v_cash - v_total, 0) end
  where id = v_id;

  return jsonb_build_object('status', 'ok', 'id', v_id, 'total', v_total, 'late', p_late);
end $$;

-- RPC appelée par la file hors ligne de l'appareil
create or replace function public.sync_ticket(p jsonb)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_rs public.register_sessions;
  v_actor record;
  v_at timestamptz := coalesce((p->>'client_created_at')::timestamptz, now());
  v_kind text := coalesce(p->>'kind', 'vente');
begin
  -- Déjà reçu ? On répond tout de suite (idempotence, y compris après révocation)
  if exists (select 1 from public.tickets where id = (p->>'id')::uuid) then
    return jsonb_build_object('status', 'duplicate', 'id', p->>'id');
  end if;
  select * into v_rs from public.register_sessions where id = (p->>'register_session_id')::uuid;
  if not found then raise exception 'Caisse inconnue'; end if;
  select * into v_actor from app.resolve_register_actor(v_rs.id, v_at, case when v_kind = 'offert' then 'offerts' else 'caisse' end);
  return app.insert_ticket(p, v_rs, v_actor.profile_id, v_rs.status = 'cloturee');
end $$;

-- Annulation : dans la fenêtre (2 min par défaut) pour la caisse, à tout moment pour un responsable
create or replace function public.cancel_ticket(p_ticket_id uuid, p_reason text, p_client_at timestamptz default null)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_t public.tickets;
  v_actor record;
  v_window integer;
  v_at timestamptz := coalesce(p_client_at, now());
  v_is_manager boolean;
  v_profile uuid;
begin
  if coalesce(length(trim(p_reason)), 0) < 2 then raise exception 'Motif obligatoire'; end if;
  select * into v_t from public.tickets where id = p_ticket_id for update;
  if not found then raise exception 'Ticket introuvable'; end if;
  if v_t.status = 'annule' then return jsonb_build_object('status', 'duplicate', 'id', v_t.id); end if;

  v_is_manager := app.has_perm(v_t.club_id, 'soirees');
  v_profile := app.current_profile_id();
  if not v_is_manager then
    select * into v_actor from app.resolve_register_actor(v_t.register_session_id, v_at, 'caisse');
    v_profile := v_actor.profile_id;
    select cancel_window_minutes into v_window from public.settings where club_id = v_t.club_id;
    -- fenêtre mesurée en heure appareil (hors ligne) + 30 s de tolérance
    if v_at - v_t.client_created_at > make_interval(mins => coalesce(v_window, 2)) + interval '30 seconds'
       or now() - v_t.created_at > make_interval(mins => coalesce(v_window, 2)) + interval '30 minutes' then
      raise exception 'Annulation impossible : délai de % minutes dépassé. Demandez à un responsable.', coalesce(v_window, 2);
    end if;
  end if;

  update public.tickets set status = 'annule', cancel_reason = trim(p_reason), cancelled_at = v_at,
    cancelled_by = v_profile
  where id = v_t.id;

  -- Mouvements inverses (le journal n'est jamais modifié)
  insert into public.stock_movements (club_id, stock_item_id, location_id, quantity, type, reason, unit_cost,
                                      profile_id, event_id, register_id, ticket_id, reversal_of, occurred_at)
  select m.club_id, m.stock_item_id, m.location_id, -m.quantity, m.type,
         'Annulation ticket : ' || trim(p_reason), m.unit_cost,
         v_profile, m.event_id, m.register_id, m.ticket_id, m.id, v_at
  from public.stock_movements m
  where m.ticket_id = v_t.id and m.reversal_of is null
    and not exists (select 1 from public.stock_movements r where r.reversal_of = m.id);

  perform app.audit(v_t.club_id, 'annulation', 'tickets', v_t.id::text,
                    jsonb_build_object('motif', p_reason, 'total', v_t.total));
  return jsonb_build_object('status', 'ok', 'id', v_t.id);
end $$;

-- ---------------------------------------------------------------------
-- Pertes, casse, offerts hors ticket, péremption…
-- ---------------------------------------------------------------------
create or replace function public.record_loss(p jsonb)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_id uuid := (p->>'id')::uuid;
  v_type text := coalesce(p->>'type', 'perte_casse');
  v_reason text := nullif(trim(coalesce(p->>'reason', '')), '');
  v_qty numeric := (p->>'quantity')::numeric;
  v_at timestamptz := least(coalesce((p->>'client_created_at')::timestamptz, now()), now() + interval '2 minutes');
  v_rs public.register_sessions;
  v_club uuid;
  v_location uuid;
  v_event uuid;
  v_register uuid;
  v_profile uuid;
  v_actor record;
  v_sale public.sale_items;
  v_inserted uuid;
begin
  if v_id is null then raise exception 'Identifiant manquant'; end if;
  if v_qty is null or v_qty <= 0 then raise exception 'Quantité invalide'; end if;
  if v_type not in ('perte_casse', 'offert', 'conso_benevoles', 'conso_joueurs', 'perime', 'perte_pression', 'retour_fournisseur') then
    raise exception 'Type de mouvement non autorisé : %', v_type;
  end if;

  if p ? 'register_session_id' and nullif(p->>'register_session_id', '') is not null then
    select * into v_rs from public.register_sessions where id = (p->>'register_session_id')::uuid;
    if not found then raise exception 'Caisse inconnue'; end if;
    select * into v_actor from app.resolve_register_actor(v_rs.id, v_at, 'casse_signaler');
    if v_actor.via_device and v_type <> 'perte_casse' then raise exception 'Depuis la caisse, seule la casse/perte est possible'; end if;
    v_club := v_rs.club_id; v_location := v_rs.location_id; v_event := v_rs.event_id; v_register := v_rs.register_id;
    v_profile := v_actor.profile_id;
  else
    select club_id into v_club from public.locations where id = (p->>'location_id')::uuid;
    perform app.require_perm(v_club, 'inventaires');
    v_location := (p->>'location_id')::uuid;
    v_event := nullif(p->>'event_id', '')::uuid;
    v_profile := app.current_profile_id();
  end if;

  insert into public.client_ops (id, club_id, kind, profile_id) values (v_id, v_club, 'loss', v_profile)
  on conflict (id) do nothing returning id into v_inserted;
  if v_inserted is null then return jsonb_build_object('status', 'duplicate', 'id', v_id); end if;

  if nullif(p->>'sale_item_id', '') is not null then
    select * into v_sale from public.sale_items where id = (p->>'sale_item_id')::uuid and club_id = v_club;
    if not found then raise exception 'Article inconnu'; end if;
    insert into public.stock_movements (club_id, stock_item_id, location_id, quantity, type, reason, unit_cost,
                                        profile_id, device_id, event_id, register_id, op_id, occurred_at)
    select v_club, r.stock_item_id, v_location, -(r.quantity * v_qty), v_type,
           coalesce(v_reason, v_sale.name), si.avg_cost, v_profile, p->>'device_id', v_event, v_register, v_id, v_at
    from public.recipes r join public.stock_items si on si.id = r.stock_item_id
    where r.sale_item_id = v_sale.id;
  else
    insert into public.stock_movements (club_id, stock_item_id, location_id, quantity, type, reason, unit_cost,
                                        profile_id, device_id, event_id, register_id, op_id, occurred_at)
    select v_club, si.id, v_location, -v_qty, v_type, v_reason, si.avg_cost, v_profile, p->>'device_id',
           v_event, v_register, v_id, v_at
    from public.stock_items si where si.id = (p->>'stock_item_id')::uuid and si.club_id = v_club;
    if not found then raise exception 'Article stocké inconnu'; end if;
  end if;
  return jsonb_build_object('status', 'ok', 'id', v_id);
end $$;

-- Correction d'un mouvement : on ajoute son inverse, avec motif obligatoire
create or replace function public.reverse_movement(p_movement_id uuid, p_reason text)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_m public.stock_movements;
  v_new uuid;
begin
  if coalesce(length(trim(p_reason)), 0) < 3 then raise exception 'Motif obligatoire'; end if;
  select * into v_m from public.stock_movements where id = p_movement_id;
  if not found then raise exception 'Mouvement introuvable'; end if;
  perform app.require_perm(v_m.club_id, 'inventaires');
  if v_m.reversal_of is not null then raise exception 'Impossible d''annuler une correction : ajoutez un nouveau mouvement.'; end if;
  if exists (select 1 from public.stock_movements where reversal_of = v_m.id) then raise exception 'Ce mouvement a déjà été corrigé'; end if;
  insert into public.stock_movements (club_id, stock_item_id, location_id, quantity, type, reason, unit_cost,
                                      profile_id, event_id, register_id, ticket_id, transfer_id, reception_id, reversal_of)
  values (v_m.club_id, v_m.stock_item_id, v_m.location_id, -v_m.quantity, v_m.type, 'Correction : ' || trim(p_reason),
          v_m.unit_cost, app.current_profile_id(), v_m.event_id, v_m.register_id, v_m.ticket_id, v_m.transfer_id,
          v_m.reception_id, v_m.id)
  returning id into v_new;
  return jsonb_build_object('status', 'ok', 'id', v_new);
end $$;

-- ---------------------------------------------------------------------
-- Transferts
-- ---------------------------------------------------------------------
create or replace function app.do_transfer(p jsonb, p_club uuid, p_profile uuid)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_id uuid := coalesce((p->>'id')::uuid, gen_random_uuid());
  v_from uuid := (p->>'from_location_id')::uuid;
  v_to uuid := (p->>'to_location_id')::uuid;
  v_at timestamptz := coalesce((p->>'occurred_at')::timestamptz, now());
  v_inserted uuid;
  v_line record;
  v_cost numeric;
begin
  if not exists (select 1 from public.locations where id = v_from and club_id = p_club)
     or not exists (select 1 from public.locations where id = v_to and club_id = p_club) then
    raise exception 'Emplacement inconnu';
  end if;
  insert into public.transfers (id, club_id, from_location_id, to_location_id, event_id, restock_request_id, note, created_by, occurred_at)
  values (v_id, p_club, v_from, v_to, nullif(p->>'event_id', '')::uuid, nullif(p->>'restock_request_id', '')::uuid,
          nullif(p->>'note', ''), p_profile, v_at)
  on conflict (id) do nothing returning id into v_inserted;
  if v_inserted is null then return jsonb_build_object('status', 'duplicate', 'id', v_id); end if;

  for v_line in select * from jsonb_to_recordset(p->'lines') as x(stock_item_id uuid, quantity numeric) loop
    if coalesce(v_line.quantity, 0) <= 0 then continue; end if;
    select avg_cost into v_cost from public.stock_items where id = v_line.stock_item_id and club_id = p_club;
    if not found then raise exception 'Article stocké inconnu'; end if;
    insert into public.transfer_lines (club_id, transfer_id, stock_item_id, quantity)
    values (p_club, v_id, v_line.stock_item_id, v_line.quantity);
    insert into public.stock_movements (club_id, stock_item_id, location_id, quantity, type, reason, unit_cost,
                                        profile_id, event_id, transfer_id, occurred_at)
    values
      (p_club, v_line.stock_item_id, v_from, -v_line.quantity, 'transfert_sortie', nullif(p->>'note', ''), v_cost,
       p_profile, nullif(p->>'event_id', '')::uuid, v_id, v_at),
      (p_club, v_line.stock_item_id, v_to, v_line.quantity, 'transfert_entree', nullif(p->>'note', ''), v_cost,
       p_profile, nullif(p->>'event_id', '')::uuid, v_id, v_at);
  end loop;
  if not exists (select 1 from public.transfer_lines where transfer_id = v_id) then
    raise exception 'Transfert vide';
  end if;
  return jsonb_build_object('status', 'ok', 'id', v_id);
end $$;

create or replace function public.create_transfer(p jsonb)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare v_club uuid;
begin
  select club_id into v_club from public.locations where id = (p->>'from_location_id')::uuid;
  perform app.require_perm(v_club, 'transferts');
  return app.do_transfer(p, v_club, app.current_profile_id());
end $$;

-- ---------------------------------------------------------------------
-- Demandes de réappro (« Il manque… »)
-- ---------------------------------------------------------------------
create or replace function public.create_restock_request(p jsonb)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_rs public.register_sessions;
  v_actor record;
  v_club uuid; v_location uuid; v_register uuid; v_event uuid; v_profile uuid;
  v_inserted uuid;
  v_at timestamptz := coalesce((p->>'client_created_at')::timestamptz, now());
begin
  if nullif(p->>'register_session_id', '') is not null then
    select * into v_rs from public.register_sessions where id = (p->>'register_session_id')::uuid;
    if not found then raise exception 'Caisse inconnue'; end if;
    select * into v_actor from app.resolve_register_actor(v_rs.id, v_at, 'reappro_demander');
    v_club := v_rs.club_id; v_location := v_rs.location_id; v_register := v_rs.register_id; v_event := v_rs.event_id;
    v_profile := v_actor.profile_id;
  else
    select club_id into v_club from public.locations where id = (p->>'location_id')::uuid;
    perform app.require_perm(v_club, 'reappro_demander');
    v_location := (p->>'location_id')::uuid; v_event := nullif(p->>'event_id', '')::uuid;
    v_profile := app.current_profile_id();
  end if;
  if not exists (select 1 from public.stock_items where id = (p->>'stock_item_id')::uuid and club_id = v_club) then
    raise exception 'Article stocké inconnu';
  end if;
  insert into public.restock_requests (id, club_id, location_id, register_id, event_id, stock_item_id, quantity, note, requested_by, created_at)
  values ((p->>'id')::uuid, v_club, v_location, v_register, v_event, (p->>'stock_item_id')::uuid,
          nullif(p->>'quantity', '')::numeric, nullif(p->>'note', ''), v_profile, least(v_at, now()))
  on conflict (id) do nothing returning id into v_inserted;
  if v_inserted is null then return jsonb_build_object('status', 'duplicate', 'id', p->>'id'); end if;
  return jsonb_build_object('status', 'ok', 'id', v_inserted);
end $$;

create or replace function public.update_restock_request(p_id uuid, p_status text)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare v_r public.restock_requests;
begin
  select * into v_r from public.restock_requests where id = p_id for update;
  if not found then raise exception 'Demande introuvable'; end if;
  perform app.require_perm(v_r.club_id, 'transferts');
  if p_status not in ('en_attente', 'en_cours', 'annule') then raise exception 'Statut invalide'; end if;
  if v_r.status = 'livre' then raise exception 'Demande déjà livrée'; end if;
  update public.restock_requests set status = p_status, handled_by = app.current_profile_id() where id = p_id;
  return jsonb_build_object('status', 'ok');
end $$;

-- Validation « livré » : crée automatiquement le transfert réserve → comptoir
create or replace function public.fulfil_restock_request(p_id uuid, p_from_location uuid, p_quantity numeric, p_transfer_id uuid default null)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_r public.restock_requests;
  v_res jsonb;
  v_tid uuid := coalesce(p_transfer_id, gen_random_uuid());
begin
  select * into v_r from public.restock_requests where id = p_id for update;
  if not found then raise exception 'Demande introuvable'; end if;
  perform app.require_perm(v_r.club_id, 'transferts');
  if v_r.status = 'livre' then return jsonb_build_object('status', 'duplicate', 'transfer_id', v_r.transfer_id); end if;
  if p_quantity is null or p_quantity <= 0 then raise exception 'Quantité invalide'; end if;
  v_res := app.do_transfer(jsonb_build_object(
    'id', v_tid, 'from_location_id', p_from_location, 'to_location_id', v_r.location_id,
    'event_id', v_r.event_id, 'restock_request_id', v_r.id, 'note', 'Réappro demandé',
    'lines', jsonb_build_array(jsonb_build_object('stock_item_id', v_r.stock_item_id, 'quantity', p_quantity))),
    v_r.club_id, app.current_profile_id());
  update public.restock_requests set status = 'livre', transfer_id = v_tid, handled_by = app.current_profile_id(),
    quantity = coalesce(quantity, p_quantity) where id = p_id;
  return jsonb_build_object('status', 'ok', 'transfer_id', v_tid);
end $$;

-- ---------------------------------------------------------------------
-- Réceptions (livraisons) + CMP
-- ---------------------------------------------------------------------
create or replace function app.do_reception(p jsonb, p_club uuid, p_profile uuid)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_id uuid := coalesce((p->>'id')::uuid, gen_random_uuid());
  v_location uuid := (p->>'location_id')::uuid;
  v_at timestamptz := coalesce((p->>'received_at')::timestamptz, now());
  v_line record;
  v_pack public.packagings;
  v_item public.stock_items;
  v_qty numeric; v_cost numeric; v_line_total numeric; v_total numeric := 0;
  v_current numeric; v_new_cmp numeric;
begin
  if exists (select 1 from public.receptions where id = v_id) then
    return jsonb_build_object('status', 'duplicate', 'id', v_id);
  end if;
  if v_location is null then
    select id into v_location from public.locations where club_id = p_club and kind = 'reserve' and not archived order by sort_order limit 1;
  end if;
  if not exists (select 1 from public.locations where id = v_location and club_id = p_club) then raise exception 'Emplacement inconnu'; end if;

  insert into public.receptions (id, club_id, supplier_id, location_id, received_at, delivery_note_path, note, created_by)
  values (v_id, p_club, nullif(p->>'supplier_id', '')::uuid, v_location, v_at, nullif(p->>'delivery_note_path', ''),
          nullif(p->>'note', ''), p_profile);

  for v_line in
    select * from jsonb_to_recordset(p->'lines') as x(stock_item_id uuid, packaging_id uuid, package_qty numeric,
                                                    quantity numeric, unit_cost numeric, package_price numeric, line_total numeric, dlc date)
  loop
    select * into v_item from public.stock_items where id = v_line.stock_item_id and club_id = p_club for update;
    if not found then raise exception 'Article stocké inconnu'; end if;
    v_pack := null;
    if v_line.packaging_id is not null then
      select * into v_pack from public.packagings where id = v_line.packaging_id and stock_item_id = v_item.id;
      if not found then raise exception 'Conditionnement inconnu'; end if;
    end if;
    -- Conversion automatique cartons → unités de stock
    v_qty := case when v_pack.id is not null and v_line.package_qty is not null then v_line.package_qty * v_pack.units
                  else v_line.quantity end;
    if v_qty is null or v_qty <= 0 then raise exception 'Quantité invalide pour %', v_item.name; end if;
    v_cost := case
      when v_line.unit_cost is not null then v_line.unit_cost
      when v_line.package_price is not null and v_pack.id is not null then v_line.package_price / v_pack.units
      when v_line.line_total is not null then v_line.line_total / v_qty
      else v_item.avg_cost end;
    v_line_total := round(coalesce(v_line.line_total, v_cost * v_qty), 2);

    -- CMP = (stock actuel × CMP + quantité reçue × coût) / (stock actuel + quantité reçue)
    v_current := greatest(app.item_total(v_item.id), 0);
    v_new_cmp := case when v_current + v_qty > 0
                      then (v_current * v_item.avg_cost + v_qty * v_cost) / (v_current + v_qty)
                      else v_cost end;
    update public.stock_items set avg_cost = round(v_new_cmp, 4) where id = v_item.id;

    insert into public.reception_lines (club_id, reception_id, stock_item_id, packaging_id, package_qty, quantity,
                                        unit_cost, line_total, dlc, avg_cost_before, avg_cost_after)
    values (p_club, v_id, v_item.id, v_pack.id, v_line.package_qty, v_qty, round(v_cost, 4), v_line_total,
            v_line.dlc, v_item.avg_cost, round(v_new_cmp, 4));

    insert into public.stock_movements (club_id, stock_item_id, location_id, quantity, type, reason, unit_cost,
                                        profile_id, reception_id, occurred_at)
    values (p_club, v_item.id, v_location, v_qty, 'reception', nullif(p->>'note', ''), round(v_cost, 4), p_profile, v_id, v_at);
    v_total := v_total + v_line_total;
  end loop;

  if v_total = 0 and not exists (select 1 from public.reception_lines where reception_id = v_id) then
    raise exception 'Réception vide';
  end if;
  update public.receptions set total = v_total where id = v_id;
  return jsonb_build_object('status', 'ok', 'id', v_id, 'total', v_total);
end $$;

create or replace function public.create_reception(p jsonb)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare v_club uuid := (p->>'club_id')::uuid;
begin
  perform app.require_perm(v_club, 'receptions');
  return app.do_reception(p, v_club, app.current_profile_id());
end $$;

-- ---------------------------------------------------------------------
-- Inventaires & clôture de comptoir
-- ---------------------------------------------------------------------
create or replace function app.do_inventory(p jsonb, p_club uuid, p_profile uuid, p_at timestamptz default now())
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_id uuid := coalesce((p->>'id')::uuid, gen_random_uuid());
  v_location uuid := (p->>'location_id')::uuid;
  v_kind text := coalesce(p->>'kind', 'inventaire');
  v_reason text := coalesce(nullif(trim(p->>'reason'), ''), case when v_kind = 'cloture_comptoir' then 'Clôture du comptoir' end);
  v_line record;
  v_expected numeric; v_diff numeric; v_cost numeric; v_value numeric := 0;
begin
  if v_reason is null then raise exception 'Motif obligatoire'; end if;
  if exists (select 1 from public.inventory_counts where id = v_id) then
    return jsonb_build_object('status', 'duplicate', 'id', v_id);
  end if;
  if not exists (select 1 from public.locations where id = v_location and club_id = p_club) then raise exception 'Emplacement inconnu'; end if;
  insert into public.inventory_counts (id, club_id, location_id, event_id, kind, reason, created_by, validated_at)
  values (v_id, p_club, v_location, nullif(p->>'event_id', '')::uuid, v_kind, v_reason, p_profile, p_at);

  for v_line in select * from jsonb_to_recordset(p->'lines') as x(stock_item_id uuid, counted_qty numeric) loop
    if v_line.counted_qty is null or v_line.counted_qty < 0 then continue; end if;
    -- verrou par article pour éviter un comptage concurrent incohérent
    select avg_cost into v_cost from public.stock_items where id = v_line.stock_item_id and club_id = p_club for update;
    if not found then raise exception 'Article stocké inconnu'; end if;
    v_expected := app.item_level(v_line.stock_item_id, v_location);
    v_diff := v_line.counted_qty - v_expected;
    insert into public.inventory_count_lines (club_id, count_id, stock_item_id, expected_qty, counted_qty, diff, unit_cost)
    values (p_club, v_id, v_line.stock_item_id, v_expected, v_line.counted_qty, v_diff, v_cost);
    if v_diff <> 0 then
      insert into public.stock_movements (club_id, stock_item_id, location_id, quantity, type, reason, unit_cost,
                                          profile_id, event_id, inventory_count_id, occurred_at)
      values (p_club, v_line.stock_item_id, v_location, v_diff, 'ajustement_inventaire', v_reason, v_cost,
              p_profile, nullif(p->>'event_id', '')::uuid, v_id, p_at);
      v_value := v_value + v_diff * v_cost;
    end if;
  end loop;
  update public.inventory_counts set value_diff = round(v_value, 2) where id = v_id;
  return jsonb_build_object('status', 'ok', 'id', v_id, 'value_diff', round(v_value, 2));
end $$;

create or replace function public.validate_inventory(p jsonb)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare v_club uuid;
begin
  select club_id into v_club from public.locations where id = (p->>'location_id')::uuid;
  if coalesce(p->>'kind', 'inventaire') = 'cloture_comptoir' and app.has_perm(v_club, 'soirees') then
    null;
  else
    perform app.require_perm(v_club, 'inventaires');
  end if;
  return app.do_inventory(p, v_club, app.current_profile_id());
end $$;

-- Clôture d'un comptoir : comptage rapide, écarts, puis (option) retour en réserve
create or replace function public.close_counter(p jsonb)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_club uuid;
  v_inv jsonb;
  v_tr jsonb := null;
  v_lines jsonb;
begin
  select club_id into v_club from public.locations where id = (p->>'location_id')::uuid;
  perform app.require_perm(v_club, 'soirees');
  v_inv := app.do_inventory(jsonb_build_object('id', p->>'id', 'location_id', p->>'location_id', 'event_id', p->>'event_id',
                                               'kind', 'cloture_comptoir', 'reason', coalesce(p->>'reason', 'Clôture du comptoir'),
                                               'lines', p->'lines'), v_club, app.current_profile_id());
  if coalesce((p->>'return_to_reserve')::boolean, false) and v_inv->>'status' = 'ok' then
    select jsonb_agg(jsonb_build_object('stock_item_id', l.stock_item_id, 'quantity', l.counted_qty))
      into v_lines
    from public.inventory_count_lines l where l.count_id = (v_inv->>'id')::uuid and l.counted_qty > 0;
    if v_lines is not null then
      v_tr := app.do_transfer(jsonb_build_object('id', coalesce(p->>'transfer_id', gen_random_uuid()::text),
                                                 'from_location_id', p->>'location_id',
                                                 'to_location_id', p->>'reserve_location_id',
                                                 'event_id', p->>'event_id', 'note', 'Retour en réserve (clôture)',
                                                 'lines', v_lines), v_club, app.current_profile_id());
    end if;
  end if;
  return jsonb_build_object('inventory', v_inv, 'transfer', v_tr);
end $$;

-- ---------------------------------------------------------------------
-- Soirées : ouverture, caisses, clôtures
-- ---------------------------------------------------------------------
create or replace function public.open_event(p_event_id uuid, p_registers jsonb)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_e public.events;
  v_r record;
  v_loc uuid;
begin
  select * into v_e from public.events where id = p_event_id for update;
  if not found then raise exception 'Soirée introuvable'; end if;
  perform app.require_perm(v_e.club_id, 'soirees');
  if v_e.status = 'cloturee' then raise exception 'Soirée déjà clôturée'; end if;
  update public.events set status = 'ouverte', opened_at = coalesce(opened_at, now()),
    opened_by = coalesce(opened_by, app.current_profile_id()) where id = v_e.id;
  for v_r in select * from jsonb_to_recordset(coalesce(p_registers, '[]'::jsonb)) as x(register_id uuid, opening_float numeric) loop
    select location_id into v_loc from public.registers where id = v_r.register_id and club_id = v_e.club_id;
    if v_loc is null then raise exception 'Caisse inconnue'; end if;
    insert into public.register_sessions (club_id, event_id, register_id, location_id, opening_float, opened_by)
    values (v_e.club_id, v_e.id, v_r.register_id, v_loc, coalesce(v_r.opening_float, 0), app.current_profile_id())
    on conflict (event_id, register_id) do update set opening_float = excluded.opening_float
      where public.register_sessions.status = 'ouverte';
  end loop;
  return jsonb_build_object('status', 'ok');
end $$;

create or replace function public.regenerate_join_token(p_register_session_id uuid)
returns text language plpgsql security definer set search_path = public, pg_temp as $$
declare v_rs public.register_sessions; v_token text := encode(extensions.gen_random_bytes(12), 'hex');
begin
  select * into v_rs from public.register_sessions where id = p_register_session_id;
  perform app.require_perm(v_rs.club_id, 'soirees');
  update public.register_sessions set join_token = v_token where id = v_rs.id;
  return v_token;
end $$;

create or replace function app.register_session_totals(p_rs uuid)
returns table (cash numeric, card numeric, tickets bigint)
language sql stable security definer set search_path = public, pg_temp as $$
  select coalesce(sum(total) filter (where payment_method = 'especes'), 0),
         coalesce(sum(total) filter (where payment_method = 'cb'), 0),
         count(*) filter (where kind = 'vente')
  from public.tickets where register_session_id = p_rs and status = 'valide'
$$;

create or replace function public.close_register_session(p_register_session_id uuid, p_counted_cash numeric,
                                                         p_card_terminal_total numeric, p_note text default null)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_rs public.register_sessions;
  v_t record;
begin
  select * into v_rs from public.register_sessions where id = p_register_session_id for update;
  if not found then raise exception 'Caisse introuvable'; end if;
  perform app.require_perm(v_rs.club_id, 'soirees');
  select * into v_t from app.register_session_totals(v_rs.id);
  update public.register_sessions set
    status = 'cloturee',
    expected_cash = v_rs.opening_float + v_t.cash,
    counted_cash = p_counted_cash,
    expected_card = v_t.card,
    card_terminal_total = p_card_terminal_total,
    close_note = p_note,
    closed_at = now(),
    closed_by = app.current_profile_id()
  where id = v_rs.id;
  -- La session des bénévoles sur cette caisse expire immédiatement
  update public.device_sessions set revoked_at = now() where register_session_id = v_rs.id and revoked_at is null;
  return jsonb_build_object(
    'expected_cash', v_rs.opening_float + v_t.cash, 'counted_cash', p_counted_cash,
    'cash_diff', p_counted_cash - (v_rs.opening_float + v_t.cash),
    'expected_card', v_t.card, 'card_terminal_total', p_card_terminal_total,
    'card_diff', p_card_terminal_total - v_t.card);
end $$;

create or replace function public.close_event(p_event_id uuid)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare v_e public.events; v_open integer;
begin
  select * into v_e from public.events where id = p_event_id for update;
  if not found then raise exception 'Soirée introuvable'; end if;
  perform app.require_perm(v_e.club_id, 'soirees');
  select count(*) into v_open from public.register_sessions where event_id = v_e.id and status = 'ouverte';
  if v_open > 0 then raise exception 'Il reste % caisse(s) ouverte(s) : clôturez-les d''abord.', v_open; end if;
  update public.events set status = 'cloturee', closed_at = now(), closed_by = app.current_profile_id() where id = v_e.id;
  update public.device_sessions set revoked_at = now() where event_id = v_e.id and revoked_at is null;
  return jsonb_build_object('status', 'ok');
end $$;
