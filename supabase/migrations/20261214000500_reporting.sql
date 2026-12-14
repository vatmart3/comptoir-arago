-- =====================================================================
-- COMPTOIR — bilans, vue live, statistiques (lecture seule)
-- =====================================================================

-- Types de mouvement considérés comme une « sortie » (consommation réelle)
create or replace function app.outflow_types() returns text[]
language sql immutable as $$
  select array['vente','offert','conso_benevoles','conso_joueurs','perte_casse','perime','perte_pression']::text[]
$$;

create or replace function app.loss_types() returns text[]
language sql immutable as $$
  select array['perte_casse','perime','perte_pression','offert','conso_benevoles','conso_joueurs','ajustement_inventaire','retour_fournisseur']::text[]
$$;

-- Synthèse chiffrée d'une soirée (utilisée par le bilan et la comparaison)
create or replace function app.event_kpis(p_event_id uuid)
returns jsonb language sql stable security definer set search_path = public, pg_temp as $$
  with t as (
    select * from public.tickets where event_id = p_event_id and status = 'valide'
  ), m as (
    select * from public.stock_movements where event_id = p_event_id
  )
  select jsonb_build_object(
    'revenue', coalesce((select sum(total) from t where kind = 'vente'), 0),
    'cash', coalesce((select sum(total) from t where payment_method = 'especes'), 0),
    'card', coalesce((select sum(total) from t where payment_method = 'cb'), 0),
    'tickets', (select count(*) from t where kind = 'vente'),
    'avg_basket', coalesce((select round(avg(total), 2) from t where kind = 'vente'), 0),
    'cost', coalesce((select round(sum(cost_total), 2) from t where kind = 'vente'), 0),
    'margin', coalesce((select round(sum(total) - sum(cost_total), 2) from t where kind = 'vente'), 0),
    'offered_cost', coalesce((select round(sum(cost_total), 2) from t where kind = 'offert'), 0),
    'offered_value', coalesce((select sum(l.line_total) from t join public.ticket_lines l on l.ticket_id = t.id where t.kind = 'offert'), 0),
    'losses_cost', coalesce((select round(sum(-quantity * unit_cost), 2) from m
                             where type in ('perte_casse','perime','ajustement_inventaire','retour_fournisseur')), 0),
    'items_sold', coalesce((select sum(l.quantity) from t join public.ticket_lines l on l.ticket_id = t.id where t.kind = 'vente'), 0)
  )
$$;

create or replace function public.event_report(p_event_id uuid)
returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
declare
  v_e public.events;
  v_prev jsonb;
  v_res jsonb;
  v_tz text;
begin
  select * into v_e from public.events where id = p_event_id;
  if not found then raise exception 'Soirée introuvable'; end if;
  if not (app.has_perm(v_e.club_id, 'bilans') or app.has_perm(v_e.club_id, 'soirees')) then
    raise exception 'Permission refusée' using errcode = '42501';
  end if;
  select timezone into v_tz from public.settings where club_id = v_e.club_id;

  -- Moyenne des (au plus 5) soirées clôturées précédentes
  select jsonb_build_object(
    'events', count(*),
    'revenue', round(avg((k->>'revenue')::numeric), 2),
    'tickets', round(avg((k->>'tickets')::numeric), 1),
    'avg_basket', round(avg((k->>'avg_basket')::numeric), 2),
    'margin', round(avg((k->>'margin')::numeric), 2),
    'offered_cost', round(avg((k->>'offered_cost')::numeric), 2),
    'losses_cost', round(avg((k->>'losses_cost')::numeric), 2))
  into v_prev
  from (
    select app.event_kpis(e.id) as k from public.events e
    where e.club_id = v_e.club_id and e.status = 'cloturee' and e.starts_at < v_e.starts_at
    order by e.starts_at desc limit 5
  ) p;

  select jsonb_build_object(
    'event', to_jsonb(v_e),
    'timezone', coalesce(v_tz, 'Europe/Paris'),
    'kpis', app.event_kpis(v_e.id),
    'previous_avg', v_prev,
    'top_products', coalesce((
      select jsonb_agg(x order by x.qty desc) from (
        select l.sale_item_id, l.name, sum(l.quantity) as qty, sum(l.line_total) as revenue,
               round(sum(l.line_total - l.unit_cost * l.quantity), 2) as margin
        from public.tickets t join public.ticket_lines l on l.ticket_id = t.id
        where t.event_id = v_e.id and t.status = 'valide' and t.kind = 'vente'
        group by l.sale_item_id, l.name order by sum(l.quantity) desc limit 5) x), '[]'::jsonb),
    'all_products', coalesce((
      select jsonb_agg(x order by x.revenue desc) from (
        select l.sale_item_id, l.name, sum(l.quantity) as qty, sum(l.line_total) as revenue,
               round(sum(l.unit_cost * l.quantity), 2) as cost
        from public.tickets t join public.ticket_lines l on l.ticket_id = t.id
        where t.event_id = v_e.id and t.status = 'valide' and t.kind = 'vente'
        group by l.sale_item_id, l.name) x), '[]'::jsonb),
    'slots', coalesce((
      select jsonb_agg(x order by x.slot) from (
        select date_bin('15 minutes', t.client_created_at, v_e.starts_at) as slot,
               count(*) filter (where t.kind = 'vente') as tickets,
               coalesce(sum(t.total), 0) as revenue
        from public.tickets t where t.event_id = v_e.id and t.status = 'valide'
        group by 1) x), '[]'::jsonb),
    'registers', coalesce((
      select jsonb_agg(x order by x.register_name) from (
        select rs.id, r.name as register_name, l.name as location_name, rs.status, rs.opening_float,
               rs.expected_cash, rs.counted_cash, rs.counted_cash - rs.expected_cash as cash_diff,
               rs.expected_card, rs.card_terminal_total, rs.card_terminal_total - rs.expected_card as card_diff,
               (select count(*) from public.tickets t where t.register_session_id = rs.id and t.status = 'valide' and t.kind = 'vente') as tickets,
               (select coalesce(sum(total), 0) from public.tickets t where t.register_session_id = rs.id and t.status = 'valide') as revenue,
               (select count(*) from public.tickets t where t.register_session_id = rs.id and t.status = 'annule') as cancelled,
               (select count(*) from public.tickets t where t.register_session_id = rs.id and t.late_sync) as late
        from public.register_sessions rs
        join public.registers r on r.id = rs.register_id
        join public.locations l on l.id = rs.location_id
        where rs.event_id = v_e.id) x), '[]'::jsonb),
    'losses', coalesce((
      select jsonb_agg(x order by x.value desc) from (
        select m.type, round(sum(-m.quantity * m.unit_cost), 2) as value, count(*) as movements
        from public.stock_movements m
        where m.event_id = v_e.id and m.type = any(app.loss_types())
        group by m.type having round(sum(-m.quantity * m.unit_cost), 2) <> 0) x), '[]'::jsonb),
    'offered', coalesce((
      select jsonb_agg(x) from (
        select t.offert_category, count(*) as tickets, round(sum(t.cost_total), 2) as cost,
               (select coalesce(sum(l.line_total), 0) from public.ticket_lines l join public.tickets t2 on t2.id = l.ticket_id
                where t2.event_id = v_e.id and t2.kind = 'offert' and t2.status = 'valide' and t2.offert_category = t.offert_category) as value
        from public.tickets t where t.event_id = v_e.id and t.kind = 'offert' and t.status = 'valide'
        group by t.offert_category) x), '[]'::jsonb),
    'counter_closures', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', ic.id, 'location_name', l.name, 'value_diff', ic.value_diff, 'validated_at', ic.validated_at,
        'lines', (select coalesce(jsonb_agg(jsonb_build_object('name', si.name, 'unit', si.unit, 'expected', cl.expected_qty,
                                                               'counted', cl.counted_qty, 'diff', cl.diff,
                                                               'value', round(cl.diff * cl.unit_cost, 2)) order by abs(cl.diff * cl.unit_cost) desc), '[]'::jsonb)
                  from public.inventory_count_lines cl join public.stock_items si on si.id = cl.stock_item_id
                  where cl.count_id = ic.id and cl.diff <> 0)))
      from public.inventory_counts ic join public.locations l on l.id = ic.location_id
      where ic.event_id = v_e.id and ic.kind = 'cloture_comptoir'), '[]'::jsonb),
    'restock_requests', (select count(*) from public.restock_requests where event_id = v_e.id),
    'cancelled_tickets', (select count(*) from public.tickets where event_id = v_e.id and status = 'annule')
  ) into v_res;
  return v_res;
end $$;

-- Vue live pour le responsable pendant le match
create or replace function public.event_live(p_event_id uuid)
returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
declare v_e public.events;
begin
  select * into v_e from public.events where id = p_event_id;
  if not found then raise exception 'Soirée introuvable'; end if;
  perform app.require_perm(v_e.club_id, 'soirees');
  return jsonb_build_object(
    'event', to_jsonb(v_e),
    'kpis', app.event_kpis(v_e.id),
    'registers', coalesce((
      select jsonb_agg(x order by x.register_name) from (
        select rs.id, rs.register_id, r.name as register_name, rs.location_id, l.name as location_name, rs.status,
               rs.join_token, rs.opening_float,
               coalesce(sum(t.total) filter (where t.status = 'valide'), 0) as revenue,
               coalesce(sum(t.total) filter (where t.status = 'valide' and t.payment_method = 'especes'), 0) as cash,
               coalesce(sum(t.total) filter (where t.status = 'valide' and t.payment_method = 'cb'), 0) as card,
               count(t.id) filter (where t.status = 'valide' and t.kind = 'vente') as tickets,
               count(t.id) filter (where t.status = 'valide' and t.client_created_at > now() - interval '5 minutes') as tickets_5min,
               max(t.client_created_at) as last_ticket_at,
               (select string_agg(distinct m.display_name, ', ') from public.device_sessions ds
                  join public.memberships m on m.id = ds.membership_id
                  where ds.register_session_id = rs.id and ds.revoked_at is null and ds.expires_at > now()) as volunteers
        from public.register_sessions rs
        join public.registers r on r.id = rs.register_id
        join public.locations l on l.id = rs.location_id
        left join public.tickets t on t.register_session_id = rs.id
        where rs.event_id = v_e.id
        group by rs.id, r.name, l.name) x), '[]'::jsonb),
    'per_minute', coalesce((
      select jsonb_agg(x order by x.minute) from (
        select date_trunc('minute', client_created_at) as minute, count(*) as tickets, sum(total) as revenue
        from public.tickets
        where event_id = v_e.id and status = 'valide' and client_created_at > now() - interval '30 minutes'
        group by 1) x), '[]'::jsonb),
    'requests', coalesce((
      select jsonb_agg(x order by x.created_at) from (
        select rr.id, rr.status, rr.quantity, rr.note, rr.created_at, si.name as item_name, si.unit, si.emoji,
               l.name as location_name, rr.location_id, rr.stock_item_id, p.display_name as requested_by
        from public.restock_requests rr
        join public.stock_items si on si.id = rr.stock_item_id
        join public.locations l on l.id = rr.location_id
        left join public.profiles p on p.id = rr.requested_by
        where rr.club_id = v_e.club_id and rr.status in ('en_attente', 'en_cours')) x), '[]'::jsonb),
    'shortages', coalesce((
      select jsonb_agg(x order by x.location_name, x.item_name) from (
        select l.id as location_id, l.name as location_name, si.id as stock_item_id, si.name as item_name, si.unit, si.emoji,
               coalesce(sl.quantity, 0) as quantity, coalesce(sil.alert_threshold, 0) as threshold
        from (select distinct location_id from public.register_sessions where event_id = v_e.id) loc
        join public.locations l on l.id = loc.location_id
        cross join public.stock_items si
        left join public.stock_levels sl on sl.location_id = l.id and sl.stock_item_id = si.id
        left join public.stock_item_locations sil on sil.location_id = l.id and sil.stock_item_id = si.id
        where si.club_id = v_e.club_id and not si.archived
          and exists (select 1 from public.recipes r where r.stock_item_id = si.id)
          and (coalesce(sl.quantity, 0) <= 0 or coalesce(sl.quantity, 0) < coalesce(sil.alert_threshold, 0))
          -- seulement ce que ce comptoir a eu en stock ce soir (transféré, vendu, compté…)
          and exists (select 1 from public.stock_movements mv
                      where mv.location_id = l.id and mv.stock_item_id = si.id and mv.event_id = v_e.id)) x), '[]'::jsonb)
  );
end $$;

-- Consommation moyenne par match (N dernières soirées clôturées), par article stocké
create or replace function public.consumption_stats(p_club_id uuid, p_last_n integer default 3)
returns table (stock_item_id uuid, location_id uuid, avg_per_event numeric, events_count integer)
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  if not app.is_member(p_club_id) then raise exception 'Permission refusée' using errcode = '42501'; end if;
  return query
  with ev as (
    select e.id from public.events e
    where e.club_id = p_club_id and e.status = 'cloturee'
    order by e.starts_at desc limit greatest(p_last_n, 1)
  ), n as (select count(*)::integer as c from ev)
  select m.stock_item_id, m.location_id,
         round(sum(-m.quantity) / nullif((select c from n), 0), 3) as avg_per_event,
         (select c from n)
  from public.stock_movements m
  where m.club_id = p_club_id and m.event_id in (select id from ev) and m.type = any(app.outflow_types())
  group by m.stock_item_id, m.location_id;
end $$;

-- Suggestion de transferts d'ouverture : moyenne des 3 derniers matchs par comptoir + 15 %
create or replace function public.opening_suggestions(p_club_id uuid)
returns table (location_id uuid, stock_item_id uuid, avg_per_event numeric, current_qty numeric, suggested numeric)
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  perform app.require_perm(p_club_id, 'soirees');
  return query
  select c.location_id, c.stock_item_id, c.avg_per_event,
         coalesce(sl.quantity, 0),
         greatest(ceil(c.avg_per_event * 1.15 - coalesce(sl.quantity, 0)), 0)::numeric
  from public.consumption_stats(p_club_id, 3) c
  join public.locations l on l.id = c.location_id and l.kind = 'comptoir' and not l.archived
  left join public.stock_levels sl on sl.location_id = c.location_id and sl.stock_item_id = c.stock_item_id
  where c.avg_per_event > 0;
end $$;

-- Tableau de bord sur une période
create or replace function public.dashboard_stats(p_club_id uuid, p_from timestamptz, p_to timestamptz)
returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
declare v_tz text;
begin
  perform app.require_perm(p_club_id, 'bilans');
  select timezone into v_tz from public.settings where club_id = p_club_id;
  v_tz := coalesce(v_tz, 'Europe/Paris');
  return jsonb_build_object(
    'events', coalesce((
      select jsonb_agg(jsonb_build_object('id', e.id, 'name', e.name, 'opponent', e.opponent, 'starts_at', e.starts_at,
                                          'status', e.status, 'kpis', app.event_kpis(e.id)) order by e.starts_at)
      from public.events e
      where e.club_id = p_club_id and e.starts_at between p_from and p_to and e.status in ('ouverte', 'cloturee')), '[]'::jsonb),
    'months', coalesce((
      select jsonb_agg(x order by x.month) from (
        select to_char(date_trunc('month', t.client_created_at at time zone v_tz), 'YYYY-MM') as month,
               sum(t.total) filter (where t.kind = 'vente') as revenue,
               round(sum(t.total - t.cost_total) filter (where t.kind = 'vente'), 2) as margin,
               count(*) filter (where t.kind = 'vente') as tickets
        from public.tickets t
        where t.club_id = p_club_id and t.status = 'valide' and t.client_created_at between p_from and p_to
        group by 1) x), '[]'::jsonb),
    'losses', coalesce((
      select jsonb_agg(x order by x.value desc) from (
        select m.type, round(sum(-m.quantity * m.unit_cost), 2) as value
        from public.stock_movements m
        where m.club_id = p_club_id and m.occurred_at between p_from and p_to and m.type = any(app.loss_types())
        group by m.type having round(sum(-m.quantity * m.unit_cost), 2) <> 0) x), '[]'::jsonb),
    'products', coalesce((
      select jsonb_agg(x order by x.revenue desc) from (
        select si.id, si.name, si.emoji, c.name as category,
               coalesce(sum(l.quantity), 0) as qty, coalesce(sum(l.line_total), 0) as revenue,
               round(coalesce(sum(l.line_total - l.unit_cost * l.quantity), 0), 2) as margin,
               case when coalesce(sum(l.line_total), 0) > 0
                    then round(100 * sum(l.line_total - l.unit_cost * l.quantity) / sum(l.line_total), 1) end as margin_pct
        from public.sale_items si
        join public.categories c on c.id = si.category_id
        left join public.ticket_lines l on l.sale_item_id = si.id
          and exists (select 1 from public.tickets t where t.id = l.ticket_id and t.status = 'valide' and t.kind = 'vente'
                      and t.client_created_at between p_from and p_to)
        where si.club_id = p_club_id and not si.archived
        group by si.id, si.name, si.emoji, c.name) x), '[]'::jsonb),
    'stock_rotation', coalesce((
      select jsonb_agg(x order by x.outflow desc) from (
        select si.id, si.name, si.unit, si.emoji, si.avg_cost,
               coalesce((select sum(quantity) from public.stock_movements where stock_item_id = si.id), 0) as on_hand,
               coalesce((select sum(-quantity) from public.stock_movements
                         where stock_item_id = si.id and type = any(app.outflow_types())
                           and occurred_at between p_from and p_to), 0) as outflow,
               (select max(occurred_at) from public.stock_movements
                 where stock_item_id = si.id and type = any(app.outflow_types())) as last_outflow_at
        from public.stock_items si where si.club_id = p_club_id and not si.archived) x), '[]'::jsonb)
  );
end $$;
