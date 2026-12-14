-- =====================================================================
-- COMPTOIR — jeu de démonstration : 3 soirées passées sur 3 caisses,
-- rush à la mi-temps, offerts, une casse, un petit écart d'espèces,
-- et une soirée à venir prête à être ouverte.
-- Usage : select app.generate_demo_data('<club_id>');
-- =====================================================================

create or replace function app.demo_pick(p_weights jsonb)
returns text language plpgsql volatile as $$
declare v_total numeric := 0; v_r numeric; v_acc numeric := 0; e jsonb;
begin
  select sum((x->>1)::numeric) into v_total from jsonb_array_elements(p_weights) x;
  v_r := random() * v_total;
  for e in select * from jsonb_array_elements(p_weights) loop
    v_acc := v_acc + (e->>1)::numeric;
    if v_r <= v_acc then return e->>0; end if;
  end loop;
  return p_weights->-1->>0;
end $$;

-- Instant d'un ticket : avant-match, mi-temps (gros rush), fin de match, ou fond continu
create or replace function app.demo_ticket_time(p_start timestamptz)
returns timestamptz language plpgsql volatile as $$
declare v_r numeric := random(); v_min numeric;
begin
  v_min := case
    when v_r < 0.28 then -55 + random() * 55                  -- arrivée du public
    when v_r < 0.68 then 50 + (random() + random() + random()) / 3 * 22   -- MI-TEMPS (pic)
    when v_r < 0.82 then 112 + random() * 28                  -- fin de match
    else random() * 110 end;                                  -- pendant le jeu
  return p_start + make_interval(secs => v_min * 60);
end $$;

create or replace function app.generate_demo_data(p_club uuid)
returns void language plpgsql security definer set search_path = public, extensions, pg_temp as $$
declare
  v_reserve uuid;
  v_loc uuid[]; v_reg uuid[];
  v_admin uuid;
  v_vol uuid[] := '{}';
  v_vol_m uuid[] := '{}';
  v_names text[] := array['Léa','Hugo','Manon','Yanis','Chloé','Nathan','Inès','Théo','Camille'];
  v_pid uuid;
  v_ev record;
  v_e uuid;
  v_rs public.register_sessions;
  v_rs_ids uuid[];
  v_i integer; v_j integer; v_k integer; v_n integer;
  v_at timestamptz;
  v_lines jsonb;
  v_name text;
  v_qty integer;
  v_pay text;
  v_total numeric;
  v_ticket uuid;
  v_counts jsonb;
  v_weights jsonb[];
  v_open jsonb[];
  v_item record;
  v_level numeric;
  v_counted numeric;
  v_expected numeric;
  v_card numeric;
  v_req uuid;
  v_sale record;
  v_rec jsonb;
begin
  perform setseed(0.4242);
  -- coordonnées fictives des fournisseurs (liste de commande par WhatsApp)
  update public.suppliers set phone = v.phone, contact_name = v.contact
  from (values ('Grossiste boissons', '06 00 00 00 01', 'Karim'), ('Brasserie', '06 00 00 00 02', 'Julie'),
               ('Cash & carry', '06 00 00 00 03', null), ('Boulangerie', '04 67 00 00 04', 'Marc')) v(name, phone, contact)
  where suppliers.club_id = p_club and suppliers.name = v.name;
  select id into v_reserve from public.locations where club_id = p_club and kind = 'reserve' order by sort_order limit 1;
  select array_agg(id order by sort_order) into v_loc from public.locations where club_id = p_club and kind = 'comptoir';
  select array_agg(id order by sort_order) into v_reg from public.registers where club_id = p_club;
  select m.profile_id into v_admin from public.memberships m join public.roles r on r.id = m.role_id
   where m.club_id = p_club and r.is_system limit 1;

  -- Bénévoles de démo (PIN 1234)
  foreach v_name in array v_names loop
    select m.profile_id into v_pid from public.memberships m where m.club_id = p_club and lower(m.display_name) = lower(v_name);
    if v_pid is null then
      insert into public.profiles (display_name) values (v_name) returning id into v_pid;
      perform app.add_member(p_club, v_pid, 'Bénévole', v_name, '1234');
    end if;
    v_vol := v_vol || v_pid;
    v_pid := null;
  end loop;

  -- Livraisons : grosse commande de début de saison, puis réassorts
  select jsonb_agg(jsonb_build_object('stock_item_id', si.id, 'packaging_id', pk.id, 'package_price', pk.default_price,
           'package_qty', case si.name
              when 'Canette soda 33 cl' then 16 when 'Eau 50 cl' then 10 when 'Jus de fruit 25 cl' then 6
              when 'Ice tea 33 cl' then 6 when 'Fût bière pression' then 7 when 'Bière bouteille 33 cl' then 5
              when 'Chips' then 10 when 'Barre chocolatée' then 6 when 'Sachet de bonbons' then 5 when 'Pizza' then 3
              when 'Pain à hot-dog' then 9 when 'Saucisse' then 15 when 'Pâte à crêpe' then 3 when 'Nutella' then 3
              when 'Sucre' then 1 when 'Dosette de café' then 4 else 1 end,
           'dlc', case si.name when 'Pizza' then '2026-12-20' when 'Pain à hot-dog' then '2026-11-09'
                               when 'Saucisse' then '2026-11-25' when 'Pâte à crêpe' then '2026-11-10' end))
    into v_rec
  from public.stock_items si join public.packagings pk on pk.stock_item_id = si.id and pk.is_default
  where si.club_id = p_club;
  perform app.do_reception(jsonb_build_object('location_id', v_reserve, 'received_at', '2026-10-30 10:00+01',
    'supplier_id', null, 'note', 'Commande de début de saison', 'lines', v_rec), p_club, v_admin);

  -- Réassort du 19/11 (prix en légère hausse → le CMP bouge)
  select jsonb_agg(jsonb_build_object('stock_item_id', si.id, 'packaging_id', pk.id,
           'package_price', round(pk.default_price * 1.05, 2),
           'package_qty', case si.name when 'Canette soda 33 cl' then 6 when 'Fût bière pression' then 4
              when 'Pizza' then 2 when 'Pain à hot-dog' then 9 when 'Pâte à crêpe' then 2 when 'Chips' then 4
              when 'Eau 50 cl' then 3 else 0 end,
           'dlc', case si.name when 'Pizza' then '2027-01-10' when 'Pain à hot-dog' then '2026-11-23'
                               when 'Pâte à crêpe' then '2026-11-26' end))
    into v_rec
  from public.stock_items si join public.packagings pk on pk.stock_item_id = si.id and pk.is_default
  where si.club_id = p_club and si.name in ('Canette soda 33 cl','Fût bière pression','Pizza','Pain à hot-dog','Pâte à crêpe','Chips','Eau 50 cl');
  perform app.do_reception(jsonb_build_object('location_id', v_reserve, 'received_at', '2026-11-19 11:00+01',
    'supplier_id', (select id from public.suppliers where club_id = p_club and name = 'Cash & carry'),
    'note', 'Réassort', 'lines', v_rec), p_club, v_admin);

  -- Réassort du 03/12
  select jsonb_agg(jsonb_build_object('stock_item_id', si.id, 'packaging_id', pk.id,
           'package_price', round(pk.default_price * 1.03, 2),
           'package_qty', case si.name when 'Fût bière pression' then 4 when 'Pizza' then 2 when 'Pain à hot-dog' then 9
              when 'Pâte à crêpe' then 2 when 'Saucisse' then 8 when 'Ice tea 33 cl' then 2 when 'Nutella' then 2 else 0 end,
           'dlc', case si.name when 'Pizza' then '2027-01-20' when 'Pain à hot-dog' then '2026-12-17'
                               when 'Pâte à crêpe' then '2026-12-12' when 'Saucisse' then '2026-12-22' end))
    into v_rec
  from public.stock_items si join public.packagings pk on pk.stock_item_id = si.id and pk.is_default
  where si.club_id = p_club and si.name in ('Fût bière pression','Pizza','Pain à hot-dog','Pâte à crêpe','Saucisse','Ice tea 33 cl','Nutella');
  perform app.do_reception(jsonb_build_object('location_id', v_reserve, 'received_at', '2026-12-03 09:30+01',
    'supplier_id', (select id from public.suppliers where club_id = p_club and name = 'Cash & carry'),
    'note', 'Réassort', 'lines', v_rec), p_club, v_admin);

  -- Profils de vente par comptoir : 1 = bar pression, 2 = chaud, 3 = mixte
  v_weights := array[
    '[["Bière pression 25 cl",30],["Bière pression 50 cl",24],["Bière bouteille 33 cl",7],["Canette soda 33 cl",11],["Eau 50 cl",7],["Chips",9],["Barre chocolatée",4]]'::jsonb,
    '[["Part de pizza",22],["Pizza entière",1.5],["Hot-dog",24],["Crêpe sucre",9],["Crêpe Nutella",14],["Café",11],["Canette soda 33 cl",8],["Eau 50 cl",5]]'::jsonb,
    '[["Canette soda 33 cl",18],["Eau 50 cl",10],["Jus de fruit 25 cl",10],["Ice tea 33 cl",9],["Chips",12],["Barre chocolatée",10],["Sachet de bonbons",11],["Bière pression 25 cl",11],["Café",5]]'::jsonb
  ];
  -- Mise en place à l'ouverture (réserve → comptoir)
  v_open := array[
    '[["Fût bière pression",60],["Bière bouteille 33 cl",30],["Canette soda 33 cl",48],["Eau 50 cl",24],["Chips",30],["Barre chocolatée",16]]'::jsonb,
    '[["Pizza",12],["Pain à hot-dog",60],["Saucisse",60],["Pâte à crêpe",60],["Nutella",40],["Sucre",25],["Dosette de café",50],["Canette soda 33 cl",24],["Eau 50 cl",24]]'::jsonb,
    '[["Canette soda 33 cl",60],["Eau 50 cl",40],["Jus de fruit 25 cl",36],["Ice tea 33 cl",36],["Chips",40],["Barre chocolatée",36],["Sachet de bonbons",36],["Fût bière pression",30],["Dosette de café",20]]'::jsonb
  ];

  for v_ev in select * from (values
    (1, 'Arago vs Tours',       'Tours',       'Championnat', '2026-11-07 20:00+01'::timestamptz, 128),
    (2, 'Arago vs Montpellier', 'Montpellier', 'Championnat', '2026-11-21 20:00+01'::timestamptz, 141),
    (3, 'Arago vs Cannes',      'Cannes',      'Championnat', '2026-12-05 20:00+01'::timestamptz, 156)
  ) as x(num, name, opponent, competition, starts_at, per_register)
  loop
    insert into public.events (club_id, name, opponent, competition, starts_at, status, opened_at, opened_by)
    values (p_club, v_ev.name, v_ev.opponent, v_ev.competition, v_ev.starts_at, 'ouverte',
            v_ev.starts_at - interval '90 minutes', v_admin)
    returning id into v_e;

    v_rs_ids := '{}';
    for v_i in 1..3 loop
      insert into public.register_sessions (club_id, event_id, register_id, location_id, opening_float, opened_at, opened_by)
      values (p_club, v_e, v_reg[v_i], v_loc[v_i], 100, v_ev.starts_at - interval '75 minutes', v_admin)
      returning id into v_pid;
      v_rs_ids := v_rs_ids || v_pid;

      -- transferts d'ouverture
      select jsonb_agg(jsonb_build_object('stock_item_id', si.id, 'quantity', (o->>1)::numeric))
        into v_lines
      from jsonb_array_elements(v_open[v_i]) o join public.stock_items si on si.club_id = p_club and si.name = o->>0;
      perform app.do_transfer(jsonb_build_object('from_location_id', v_reserve, 'to_location_id', v_loc[v_i],
        'event_id', v_e, 'note', 'Mise en place', 'occurred_at', v_ev.starts_at - interval '80 minutes', 'lines', v_lines),
        p_club, v_admin);
    end loop;

    -- Tickets
    for v_i in 1..3 loop
      select * into v_rs from public.register_sessions where id = v_rs_ids[v_i];
      v_pid := v_vol[1 + ((v_ev.num * 3 + v_i) % array_length(v_vol, 1))];
      v_n := v_ev.per_register + (random() * 20)::integer - 10 - case when v_i = 3 then 15 else 0 end;
      for v_j in 1..v_n loop
        v_lines := '[]'::jsonb;
        v_total := 0;
        for v_k in 1..(case when random() < 0.55 then 1 when random() < 0.8 then 2 else 3 end) loop
          v_name := app.demo_pick(v_weights[v_i]);
          v_qty := case when random() < 0.78 then 1 when random() < 0.85 then 2 else 3 end;
          select id, price into v_sale from public.sale_items where club_id = p_club and name = v_name;
          v_lines := v_lines || jsonb_build_object('sale_item_id', v_sale.id, 'quantity', v_qty, 'unit_price', v_sale.price);
          v_total := v_total + v_sale.price * v_qty;
        end loop;
        v_pay := case when random() < 0.56 then 'cb' else 'especes' end;
        if v_total < 3 and random() < 0.7 then v_pay := 'especes'; end if;
        v_at := app.demo_ticket_time(v_ev.starts_at);
        perform app.insert_ticket(jsonb_build_object(
          'id', gen_random_uuid(), 'kind', 'vente', 'payment_method', v_pay,
          'cash_given', case when v_pay = 'especes' then
              (case when v_total <= 5 and random() < 0.5 then 5 when v_total <= 10 and random() < 0.6 then 10
                    when v_total <= 20 then 20 else ceil(v_total) end) end,
          'client_created_at', v_at, 'device_id', 'demo-caisse-' || v_i, 'lines', v_lines), v_rs, v_pid, false);
      end loop;

      -- Offerts : bénévoles, joueurs, invités
      for v_j in 1..(1 + (random() * 2)::integer) loop
        v_name := app.demo_pick(v_weights[v_i]);
        select id, price into v_sale from public.sale_items where club_id = p_club and name = v_name;
        perform app.insert_ticket(jsonb_build_object(
          'id', gen_random_uuid(), 'kind', 'offert',
          'offert_category', (array['benevole','joueur','invite'])[1 + ((v_j + v_i + v_ev.num) % 3)],
          'client_created_at', v_ev.starts_at + make_interval(mins => 30 + v_j * 25), 'device_id', 'demo-caisse-' || v_i,
          'lines', jsonb_build_array(jsonb_build_object('sale_item_id', v_sale.id, 'quantity', 1 + (v_j % 2), 'unit_price', v_sale.price))),
          v_rs, v_pid, false);
      end loop;

      -- Une annulation de ticket (erreur de saisie) par soirée sur la caisse 3
      if v_i = 3 then
        select t.id into v_ticket from public.tickets t where t.register_session_id = v_rs.id and t.kind = 'vente'
         order by t.client_created_at limit 1 offset 10;
        update public.tickets set status = 'annule', cancel_reason = 'Erreur de saisie', cancelled_at = client_created_at + interval '40 seconds',
          cancelled_by = v_pid where id = v_ticket;
        insert into public.stock_movements (club_id, stock_item_id, location_id, quantity, type, reason, unit_cost, profile_id,
                                            event_id, register_id, ticket_id, reversal_of, occurred_at)
        select m.club_id, m.stock_item_id, m.location_id, -m.quantity, m.type, 'Annulation ticket : Erreur de saisie',
               m.unit_cost, v_pid, m.event_id, m.register_id, m.ticket_id, m.id, m.occurred_at + interval '40 seconds'
        from public.stock_movements m where m.ticket_id = v_ticket;
      end if;
    end loop;

    -- Réappro à la mi-temps : les comptoirs qui ont manqué de quelque chose ont fait « Il manque… »,
    -- la réserve a livré (demande + transfert tracés)
    for v_i in 1..3 loop
      select jsonb_agg(jsonb_build_object('stock_item_id', sl.stock_item_id,
               'quantity', case when si.is_draft then 30 else ceil(-sl.quantity) + case when si.unit = 'pizza' then 1 else 4 end end)
               order by sl.quantity)
        into v_lines
      from public.stock_levels sl join public.stock_items si on si.id = sl.stock_item_id
      where sl.location_id = v_loc[v_i] and (sl.quantity < 0 or (si.is_draft and sl.quantity < 8));
      if v_lines is not null then
        v_req := gen_random_uuid();
        v_ticket := gen_random_uuid();
        insert into public.restock_requests (id, club_id, location_id, register_id, event_id, stock_item_id, quantity, note,
                                             status, requested_by, handled_by, transfer_id, created_at)
        values (v_req, p_club, v_loc[v_i], v_reg[v_i], v_e, (v_lines->0->>'stock_item_id')::uuid,
                (v_lines->0->>'quantity')::numeric, 'Rush de la mi-temps', 'livre',
                v_vol[1 + ((v_ev.num * 3 + v_i) % array_length(v_vol, 1))], v_admin, v_ticket,
                v_ev.starts_at + interval '47 minutes');
        perform app.do_transfer(jsonb_build_object('id', v_ticket, 'from_location_id', v_reserve, 'to_location_id', v_loc[v_i],
          'event_id', v_e, 'restock_request_id', v_req, 'note', 'Réappro mi-temps',
          'occurred_at', v_ev.starts_at + interval '52 minutes', 'lines', v_lines), p_club, v_admin);
      end if;
    end loop;

    -- LA casse : un plateau renversé au 2e match
    if v_ev.num = 2 then
      insert into public.stock_movements (club_id, stock_item_id, location_id, quantity, type, reason, unit_cost, profile_id,
                                          event_id, register_id, occurred_at)
      select p_club, si.id, v_loc[1], q.qty, 'perte_casse', q.reason, si.avg_cost, v_vol[2], v_e, v_reg[1],
             v_ev.starts_at + interval '61 minutes'
      from (values ('Fût bière pression', -1.5::numeric, 'Plateau renversé (3 pressions 50 cl)'),
                   ('Bière bouteille 33 cl', -2::numeric, 'Bouteilles cassées')) q(name, qty, reason)
      join public.stock_items si on si.club_id = p_club and si.name = q.name;
    end if;

    -- Clôture des comptoirs : comptage (petits écarts) puis retour en réserve
    for v_i in 1..3 loop
      select jsonb_agg(jsonb_build_object('stock_item_id', x.stock_item_id, 'counted_qty', x.counted))
        into v_counts
      from (
        select sl.stock_item_id,
               greatest(0, round(sl.quantity) + case
                 when v_ev.num = 1 and si.name = 'Chips' and v_i = 3 then -1
                 when v_ev.num = 3 and si.name = 'Canette soda 33 cl' and v_i = 1 then -2
                 when v_ev.num = 2 and si.name = 'Fût bière pression' and v_i = 1 then -1
                 else 0 end) as counted
        from public.stock_levels sl join public.stock_items si on si.id = sl.stock_item_id
        where sl.location_id = v_loc[v_i] and sl.quantity <> 0) x;
      if v_counts is not null then
        perform app.do_inventory(jsonb_build_object('location_id', v_loc[v_i], 'event_id', v_e, 'kind', 'cloture_comptoir',
          'reason', 'Clôture du comptoir', 'lines', v_counts), p_club, v_admin, v_ev.starts_at + interval '160 minutes');
        select jsonb_agg(jsonb_build_object('stock_item_id', sl.stock_item_id, 'quantity', sl.quantity))
          into v_lines from public.stock_levels sl where sl.location_id = v_loc[v_i] and sl.quantity > 0;
        if v_lines is not null then
          perform app.do_transfer(jsonb_build_object('from_location_id', v_loc[v_i], 'to_location_id', v_reserve,
            'event_id', v_e, 'note', 'Retour en réserve (clôture)', 'occurred_at', v_ev.starts_at + interval '165 minutes',
            'lines', v_lines), p_club, v_admin);
        end if;
      end if;
    end loop;

    -- Clôture des caisses : espèces comptées, total CB du terminal (un petit écart au 3e match)
    for v_i in 1..3 loop
      select * into v_rs from public.register_sessions where id = v_rs_ids[v_i];
      select coalesce(sum(total) filter (where payment_method = 'especes'), 0) + v_rs.opening_float,
             coalesce(sum(total) filter (where payment_method = 'cb'), 0)
        into v_expected, v_card
      from public.tickets where register_session_id = v_rs.id and status = 'valide';
      v_counted := v_expected + case when v_ev.num = 3 and v_i = 2 then -3.50 when v_ev.num = 1 and v_i = 1 then 0.50 else 0 end;
      update public.register_sessions set status = 'cloturee', expected_cash = v_expected, counted_cash = v_counted,
        expected_card = v_card, card_terminal_total = v_card,
        close_note = case when v_counted <> v_expected then 'Écart constaté au comptage' end,
        closed_at = v_ev.starts_at + interval '170 minutes', closed_by = v_admin
      where id = v_rs.id;
    end loop;

    update public.events set status = 'cloturee', closed_at = v_ev.starts_at + interval '175 minutes', closed_by = v_admin
    where id = v_e;
  end loop;

  -- Une péremption constatée en réserve (pains)
  insert into public.stock_movements (club_id, stock_item_id, location_id, quantity, type, reason, unit_cost, profile_id, occurred_at)
  select p_club, si.id, v_reserve, -6, 'perime', 'Pains rassis', si.avg_cost, v_admin, '2026-11-24 10:00+01'
  from public.stock_items si where si.club_id = p_club and si.name = 'Pain à hot-dog';

  -- Prochain match, prêt à être ouvert
  insert into public.events (club_id, name, opponent, competition, starts_at, status)
  values (p_club, 'Arago vs Chaumont', 'Chaumont', 'Championnat', '2026-12-19 20:00+01', 'prevue');
end $$;
