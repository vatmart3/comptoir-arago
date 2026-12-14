-- =====================================================================
-- COMPTOIR — création d'un club clé en main (prix types modifiables)
-- Utilisable pour chaque nouveau club client : select app.bootstrap_club(...)
-- =====================================================================

create or replace function app.bootstrap_club(p_name text, p_short_name text, p_slug text, p_city text default null,
                                              p_color_primary text default '#0B3D91', p_color_secondary text default '#FFFFFF',
                                              p_color_accent text default '#F2C230')
returns uuid language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_club uuid;
  v_reserve uuid; v_c1 uuid; v_c2 uuid; v_c3 uuid;
  v_cat_boissons uuid; v_cat_biere uuid; v_cat_snacks uuid; v_cat_chaud uuid;
  v_sup_boissons uuid; v_sup_brasserie uuid; v_sup_cash uuid; v_sup_boulangerie uuid;
  s record;
  v_item uuid;
  v_sale uuid;
  r record;
begin
  insert into public.clubs (name, short_name, slug, city, color_primary, color_secondary, color_accent)
  values (p_name, p_short_name, p_slug, p_city, p_color_primary, p_color_secondary, p_color_accent)
  returning id into v_club;
  insert into public.settings (club_id) values (v_club);

  -- Rôles par défaut (entièrement modifiables, on peut en créer d'autres)
  insert into public.roles (club_id, name, description, permissions, is_system, sort_order) values
    (v_club, 'Admin', 'MJAGENCY et bureau du club : tous les droits', app.all_permissions(), true, 0),
    (v_club, 'Responsable', 'Réceptions, transferts, inventaires, soirées, bilans, commandes',
      array['caisse','reappro_demander','casse_signaler','offerts','soirees','receptions','transferts','inventaires',
            'stock_voir','commandes','bilans'], false, 1);
  insert into public.roles (club_id, name, description, permissions, is_volunteer_default, sort_order) values
    (v_club, 'Bénévole', 'Mode caisse, demande de réappro, signalement de casse',
      array['caisse','reappro_demander','casse_signaler','offerts'], true, 2);

  -- Emplacements et caisses par défaut
  insert into public.locations (club_id, name, kind, sort_order) values (v_club, 'Réserve', 'reserve', 0) returning id into v_reserve;
  insert into public.locations (club_id, name, kind, sort_order) values (v_club, 'Comptoir 1', 'comptoir', 1) returning id into v_c1;
  insert into public.locations (club_id, name, kind, sort_order) values (v_club, 'Comptoir 2', 'comptoir', 2) returning id into v_c2;
  insert into public.locations (club_id, name, kind, sort_order) values (v_club, 'Comptoir 3', 'comptoir', 3) returning id into v_c3;
  insert into public.registers (club_id, location_id, name, sort_order) values
    (v_club, v_c1, 'Caisse 1', 1), (v_club, v_c2, 'Caisse 2', 2), (v_club, v_c3, 'Caisse 3', 3);

  -- Catégories (les 4 familles)
  insert into public.categories (club_id, name, emoji, color, sort_order) values (v_club, 'Boissons', '🥤', '#1F8FFF', 1) returning id into v_cat_boissons;
  insert into public.categories (club_id, name, emoji, color, sort_order) values (v_club, 'Bière', '🍺', '#F2A900', 2) returning id into v_cat_biere;
  insert into public.categories (club_id, name, emoji, color, sort_order) values (v_club, 'Snacks', '🍫', '#9B5DE5', 3) returning id into v_cat_snacks;
  insert into public.categories (club_id, name, emoji, color, sort_order) values (v_club, 'Chaud', '🔥', '#F25C2A', 4) returning id into v_cat_chaud;

  -- Fournisseurs types
  insert into public.suppliers (club_id, name, notes, lead_time_days) values (v_club, 'Grossiste boissons', 'Sodas, eaux, jus', 3) returning id into v_sup_boissons;
  insert into public.suppliers (club_id, name, notes, lead_time_days) values (v_club, 'Brasserie', 'Fûts et bouteilles', 4) returning id into v_sup_brasserie;
  insert into public.suppliers (club_id, name, notes, lead_time_days) values (v_club, 'Cash & carry', 'Snacks, pizzas, café, crêpes', 1) returning id into v_sup_cash;
  insert into public.suppliers (club_id, name, notes, lead_time_days) values (v_club, 'Boulangerie', 'Pains à hot-dog', 1) returning id into v_sup_boulangerie;

  -- Articles stockés : nom, unité, emoji, périssable, pression, CMP de départ, fournisseur,
  -- conditionnement (nom, unités, prix), seuils réserve / comptoir
  for s in select * from (values
    ('Canette soda 33 cl',   'unité',   '🥤', false, false, 0.45::numeric, v_sup_boissons,   'Carton de 24',  24::numeric, 10.80::numeric, 48::numeric, 12::numeric, 1),
    ('Eau 50 cl',            'unité',   '💧', false, false, 0.20,          v_sup_boissons,   'Pack de 24',    24,          4.80,           48,          12,          2),
    ('Jus de fruit 25 cl',   'unité',   '🧃', false, false, 0.50,          v_sup_boissons,   'Carton de 24',  24,          12.00,          24,          8,           3),
    ('Ice tea 33 cl',        'unité',   '🧋', false, false, 0.45,          v_sup_boissons,   'Carton de 24',  24,          10.80,          24,          8,           4),
    ('Fût bière pression',   'L',       '🛢️', false, true,  3.00,          v_sup_brasserie,  'Fût de 30 L',   30,          90.00,          30,          6,           5),
    ('Bière bouteille 33 cl','unité',   '🍾', false, false, 0.90,          v_sup_brasserie,  'Carton de 24',  24,          21.60,          24,          6,           6),
    ('Chips',                'unité',   '🥔', false, false, 0.35,          v_sup_cash,       'Carton de 20',  20,          7.00,           40,          10,          7),
    ('Barre chocolatée',     'unité',   '🍫', false, false, 0.40,          v_sup_cash,       'Boîte de 24',   24,          9.60,           24,          8,           8),
    ('Sachet de bonbons',    'unité',   '🍬', false, false, 0.30,          v_sup_cash,       'Carton de 30',  30,          9.00,           30,          8,           9),
    ('Pizza',                'pizza',   '🍕', true,  false, 4.50,          v_sup_cash,       'Carton de 10',  10,          45.00,          6,           2,           10),
    ('Pain à hot-dog',       'unité',   '🥖', true,  false, 0.15,          v_sup_boulangerie,'Paquet de 10',  10,          1.50,           30,          10,          11),
    ('Saucisse',             'unité',   '🌭', true,  false, 0.40,          v_sup_cash,       'Paquet de 10',  10,          4.00,           30,          10,          12),
    ('Pâte à crêpe',         'portion', '🥞', true,  false, 0.15,          v_sup_cash,       'Bidon de 40 portions', 40,   6.00,           40,          10,          13),
    ('Nutella',              'portion', '🍫', false, false, 0.20,          v_sup_cash,       'Pot de 50 portions',   50,   10.00,          30,          10,          14),
    ('Sucre',                'portion', '🧂', false, false, 0.02,          v_sup_cash,       'Paquet de 100 portions',100, 2.00,           50,          10,          15),
    ('Dosette de café',      'unité',   '☕', false, false, 0.25,          v_sup_cash,       'Boîte de 50',   50,          12.50,          50,          15,          16)
  ) as x(name, unit, emoji, perishable, is_draft, cost, supplier, pack_name, pack_units, pack_price, th_reserve, th_counter, sort_order)
  loop
    insert into public.stock_items (club_id, name, unit, emoji, perishable, is_draft, avg_cost, default_supplier_id, sort_order)
    values (v_club, s.name, s.unit, s.emoji, s.perishable, s.is_draft, s.cost, s.supplier, s.sort_order)
    returning id into v_item;
    insert into public.packagings (club_id, stock_item_id, name, units, default_price, supplier_id, is_default)
    values (v_club, v_item, s.pack_name, s.pack_units, s.pack_price, s.supplier, true);
    insert into public.stock_item_locations (club_id, stock_item_id, location_id, alert_threshold)
    values (v_club, v_item, v_reserve, s.th_reserve), (v_club, v_item, v_c1, s.th_counter),
           (v_club, v_item, v_c2, s.th_counter), (v_club, v_item, v_c3, s.th_counter);
  end loop;

  -- Articles vendus + nomenclatures (prix types modifiables)
  for s in select * from (values
    -- nom, nom court, catégorie, prix, emoji, ordre, nomenclature [article stocké, quantité]
    ('Canette soda 33 cl',    'Soda',        v_cat_boissons, 2.00::numeric, '🥤', 1, '[["Canette soda 33 cl",1]]'::jsonb),
    ('Eau 50 cl',             'Eau',         v_cat_boissons, 1.00,          '💧', 2, '[["Eau 50 cl",1]]'),
    ('Jus de fruit 25 cl',    'Jus',         v_cat_boissons, 2.00,          '🧃', 3, '[["Jus de fruit 25 cl",1]]'),
    ('Ice tea 33 cl',         'Ice tea',     v_cat_boissons, 2.00,          '🧋', 4, '[["Ice tea 33 cl",1]]'),
    ('Bière pression 25 cl',  'Pression 25', v_cat_biere,    3.00,          '🍺', 1, '[["Fût bière pression",0.25]]'),
    ('Bière pression 50 cl',  'Pression 50', v_cat_biere,    5.00,          '🍻', 2, '[["Fût bière pression",0.5]]'),
    ('Bière bouteille 33 cl', 'Bouteille',   v_cat_biere,    3.00,          '🍾', 3, '[["Bière bouteille 33 cl",1]]'),
    ('Chips',                 'Chips',       v_cat_snacks,   1.50,          '🥔', 1, '[["Chips",1]]'),
    ('Barre chocolatée',      'Barre choco', v_cat_snacks,   1.50,          '🍫', 2, '[["Barre chocolatée",1]]'),
    ('Sachet de bonbons',     'Bonbons',     v_cat_snacks,   1.00,          '🍬', 3, '[["Sachet de bonbons",1]]'),
    ('Part de pizza',         'Part pizza',  v_cat_chaud,    2.50,          '🍕', 1, '[["Pizza",0.125]]'),
    ('Pizza entière',         'Pizza entière', v_cat_chaud,  12.00,         '🍕', 2, '[["Pizza",1]]'),
    ('Hot-dog',               'Hot-dog',     v_cat_chaud,    3.00,          '🌭', 3, '[["Pain à hot-dog",1],["Saucisse",1]]'),
    ('Crêpe sucre',           'Crêpe sucre', v_cat_chaud,    2.00,          '🥞', 4, '[["Pâte à crêpe",1],["Sucre",1]]'),
    ('Crêpe Nutella',         'Crêpe Nutella', v_cat_chaud,  2.50,          '🍫', 5, '[["Pâte à crêpe",1],["Nutella",1]]'),
    ('Café',                  'Café',        v_cat_chaud,    1.00,          '☕', 6, '[["Dosette de café",1]]')
  ) as x(name, short_name, category, price, emoji, sort_order, recipe)
  loop
    insert into public.sale_items (club_id, category_id, name, short_name, price, emoji, sort_order)
    values (v_club, s.category, s.name, s.short_name, s.price, s.emoji, s.sort_order)
    returning id into v_sale;
    for r in select e->>0 as item_name, (e->>1)::numeric as qty from jsonb_array_elements(s.recipe) e loop
      insert into public.recipes (club_id, sale_item_id, stock_item_id, quantity)
      select v_club, v_sale, si.id, r.qty from public.stock_items si where si.club_id = v_club and si.name = r.item_name;
    end loop;
  end loop;

  return v_club;
end $$;

-- Ajoute (ou rattache) un membre à un club avec un rôle donné
create or replace function app.add_member(p_club uuid, p_profile uuid, p_role_name text, p_display_name text, p_pin text default null)
returns uuid language plpgsql security definer set search_path = public, pg_temp as $$
declare v_m uuid;
begin
  insert into public.memberships (club_id, profile_id, role_id, display_name)
  values (p_club, p_profile, (select id from public.roles where club_id = p_club and name = p_role_name), p_display_name)
  on conflict (club_id, profile_id) do update set role_id = excluded.role_id
  returning id into v_m;
  if p_pin is not null then perform app.set_pin(v_m, p_pin); end if;
  return v_m;
end $$;
