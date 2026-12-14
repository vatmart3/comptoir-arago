-- =====================================================================
-- COMPTOIR — schéma de base (multi-club)
-- Règle d'or : le stock n'est jamais stocké, il est la SOMME de
-- stock_movements, table en ajout seul (aucun UPDATE / DELETE).
-- =====================================================================

create extension if not exists pgcrypto with schema extensions;

create schema if not exists app;
comment on schema app is 'Fonctions internes de COMPTOIR (non exposées par l''API REST).';

-- ---------------------------------------------------------------------
-- Clubs & réglages
-- ---------------------------------------------------------------------
create table public.clubs (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  short_name text not null,
  slug text not null unique,
  city text,
  color_primary text not null default '#0B3D91',
  color_secondary text not null default '#FFFFFF',
  color_accent text not null default '#F2C230',
  logo_url text,
  created_at timestamptz not null default now()
);

create table public.settings (
  club_id uuid primary key references public.clubs(id) on delete cascade,
  draft_loss_pct numeric(5,2) not null default 5 check (draft_loss_pct >= 0 and draft_loss_pct < 50),
  cancel_window_minutes integer not null default 2 check (cancel_window_minutes between 0 and 60),
  allow_volunteer_self_signup boolean not null default true,
  dlc_alert_days integer not null default 3 check (dlc_alert_days >= 0),
  order_coverage_matches numeric(4,1) not null default 2 check (order_coverage_matches > 0),
  season_start_month integer not null default 8 check (season_start_month between 1 and 12),
  timezone text not null default 'Europe/Paris',
  cash_shortcuts integer[] not null default '{5,10,20,50}',
  updated_at timestamptz not null default now()
);

-- ---------------------------------------------------------------------
-- Utilisateurs, rôles configurables, adhésions
-- ---------------------------------------------------------------------
create table public.profiles (
  id uuid primary key default gen_random_uuid(),
  auth_user_id uuid unique,             -- null pour un bénévole sans compte
  display_name text not null,
  email text,
  phone text,
  created_at timestamptz not null default now()
);

-- Permissions disponibles (une liste fermée, vérifiée par contrainte)
create or replace function app.all_permissions() returns text[]
language sql immutable as $$
  select array[
    'caisse',            -- encaisser en mode caisse
    'reappro_demander',  -- bouton « Il manque… »
    'casse_signaler',    -- bouton « Casse/perte »
    'offerts',           -- bouton « Offert »
    'soirees',           -- ouvrir / clôturer les soirées, vue live
    'receptions',        -- saisir les livraisons
    'transferts',        -- transferts + traitement des demandes de réappro
    'inventaires',       -- inventaires, ajustements, corrections
    'stock_voir',        -- stock, alertes, journal des mouvements
    'commandes',         -- liste de commande, fournisseurs
    'bilans',            -- bilans, tableau de bord, exports
    'catalogue',         -- produits, prix, nomenclatures
    'equipe',            -- utilisateurs, rôles, PIN
    'reglages'           -- emplacements, caisses, réglages du club
  ]::text[]
$$;

create table public.roles (
  id uuid primary key default gen_random_uuid(),
  club_id uuid not null references public.clubs(id) on delete cascade,
  name text not null,
  description text,
  permissions text[] not null default '{}',
  is_system boolean not null default false,       -- Admin : non supprimable
  is_volunteer_default boolean not null default false, -- rôle attribué aux bénévoles auto-inscrits
  sort_order integer not null default 0,
  created_at timestamptz not null default now(),
  unique (club_id, id),
  unique (club_id, name),
  check (permissions <@ app.all_permissions())
);

create table public.memberships (
  id uuid primary key default gen_random_uuid(),
  club_id uuid not null references public.clubs(id) on delete cascade,
  profile_id uuid not null references public.profiles(id) on delete cascade,
  role_id uuid not null,
  display_name text not null,           -- prénom tel qu'affiché/tapé à la caisse
  active boolean not null default true,
  created_at timestamptz not null default now(),
  unique (club_id, id),
  unique (club_id, profile_id),
  foreign key (club_id, role_id) references public.roles(club_id, id)
);
create unique index memberships_club_name_uq on public.memberships (club_id, lower(display_name));

-- Le hash du PIN est isolé : aucune politique de lecture, accès par RPC uniquement.
create table public.member_pins (
  membership_id uuid primary key references public.memberships(id) on delete cascade,
  pin_hash text not null,
  updated_at timestamptz not null default now()
);

-- ---------------------------------------------------------------------
-- Emplacements, caisses, catalogue
-- ---------------------------------------------------------------------
create table public.locations (
  id uuid primary key default gen_random_uuid(),
  club_id uuid not null references public.clubs(id) on delete cascade,
  name text not null,
  kind text not null check (kind in ('reserve', 'comptoir')),
  sort_order integer not null default 0,
  archived boolean not null default false,
  created_at timestamptz not null default now(),
  unique (club_id, id)
);

create table public.registers (
  id uuid primary key default gen_random_uuid(),
  club_id uuid not null references public.clubs(id) on delete cascade,
  location_id uuid not null,
  name text not null,
  sort_order integer not null default 0,
  archived boolean not null default false,
  created_at timestamptz not null default now(),
  unique (club_id, id),
  foreign key (club_id, location_id) references public.locations(club_id, id)
);

create table public.categories (
  id uuid primary key default gen_random_uuid(),
  club_id uuid not null references public.clubs(id) on delete cascade,
  name text not null,
  emoji text,
  color text not null default '#0B3D91',
  sort_order integer not null default 0,
  archived boolean not null default false,
  unique (club_id, id)
);

create table public.suppliers (
  id uuid primary key default gen_random_uuid(),
  club_id uuid not null references public.clubs(id) on delete cascade,
  name text not null,
  contact_name text,
  phone text,
  email text,
  notes text,
  lead_time_days integer not null default 2,
  archived boolean not null default false,
  created_at timestamptz not null default now(),
  unique (club_id, id)
);

create table public.stock_items (
  id uuid primary key default gen_random_uuid(),
  club_id uuid not null references public.clubs(id) on delete cascade,
  name text not null,
  unit text not null default 'unité',            -- unité de stock : unité, L, portion, pizza…
  emoji text,
  perishable boolean not null default false,
  is_draft boolean not null default false,       -- bière pression : applique la perte pression
  avg_cost numeric(12,4) not null default 0,     -- coût moyen pondéré (CMP) par unité de stock
  default_supplier_id uuid,
  archived boolean not null default false,
  sort_order integer not null default 0,
  created_at timestamptz not null default now(),
  unique (club_id, id),
  foreign key (club_id, default_supplier_id) references public.suppliers(club_id, id)
);

-- Seuil d'alerte et niveau cible, par emplacement
create table public.stock_item_locations (
  club_id uuid not null references public.clubs(id) on delete cascade,
  stock_item_id uuid not null,
  location_id uuid not null,
  alert_threshold numeric(12,3) not null default 0,
  par_level numeric(12,3),                        -- niveau cible (suggestion de transfert)
  primary key (stock_item_id, location_id),
  foreign key (club_id, stock_item_id) references public.stock_items(club_id, id) on delete cascade,
  foreign key (club_id, location_id) references public.locations(club_id, id) on delete cascade
);

create table public.packagings (
  id uuid primary key default gen_random_uuid(),
  club_id uuid not null references public.clubs(id) on delete cascade,
  stock_item_id uuid not null,
  name text not null,                             -- « Carton de 24 », « Fût 30 L »
  units numeric(12,3) not null check (units > 0), -- en unités de stock
  default_price numeric(12,2),                    -- prix d'achat indicatif du conditionnement
  supplier_id uuid,
  is_default boolean not null default false,
  archived boolean not null default false,
  unique (club_id, id),
  foreign key (club_id, stock_item_id) references public.stock_items(club_id, id) on delete cascade,
  foreign key (club_id, supplier_id) references public.suppliers(club_id, id)
);

create table public.sale_items (
  id uuid primary key default gen_random_uuid(),
  club_id uuid not null references public.clubs(id) on delete cascade,
  category_id uuid not null,
  name text not null,
  short_name text,                                -- libellé court sur le bouton
  price numeric(10,2) not null check (price >= 0),
  emoji text,
  photo_url text,
  color text,
  active boolean not null default true,
  archived boolean not null default false,
  sort_order integer not null default 0,
  created_at timestamptz not null default now(),
  unique (club_id, id),
  foreign key (club_id, category_id) references public.categories(club_id, id)
);

-- Nomenclature : un article vendu consomme un ou plusieurs articles stockés
create table public.recipes (
  id uuid primary key default gen_random_uuid(),
  club_id uuid not null references public.clubs(id) on delete cascade,
  sale_item_id uuid not null,
  stock_item_id uuid not null,
  quantity numeric(12,4) not null check (quantity > 0),
  unique (sale_item_id, stock_item_id),
  foreign key (club_id, sale_item_id) references public.sale_items(club_id, id) on delete cascade,
  foreign key (club_id, stock_item_id) references public.stock_items(club_id, id)
);

-- ---------------------------------------------------------------------
-- Soirées, caisses ouvertes, sessions des appareils
-- ---------------------------------------------------------------------
create table public.events (
  id uuid primary key default gen_random_uuid(),
  club_id uuid not null references public.clubs(id) on delete cascade,
  name text not null,
  opponent text,
  competition text,
  starts_at timestamptz not null,
  status text not null default 'prevue' check (status in ('prevue', 'ouverte', 'cloturee', 'annulee')),
  opened_at timestamptz,
  opened_by uuid references public.profiles(id),
  closed_at timestamptz,
  closed_by uuid references public.profiles(id),
  notes text,
  created_at timestamptz not null default now(),
  unique (club_id, id)
);
create index events_club_starts_idx on public.events (club_id, starts_at desc);

create table public.register_sessions (
  id uuid primary key default gen_random_uuid(),
  club_id uuid not null references public.clubs(id) on delete cascade,
  event_id uuid not null,
  register_id uuid not null,
  location_id uuid not null,
  status text not null default 'ouverte' check (status in ('ouverte', 'cloturee')),
  join_token text not null unique default encode(extensions.gen_random_bytes(12), 'hex'),
  opening_float numeric(10,2) not null default 0,
  expected_cash numeric(10,2),
  counted_cash numeric(10,2),
  expected_card numeric(10,2),
  card_terminal_total numeric(10,2),
  close_note text,
  opened_at timestamptz not null default now(),
  opened_by uuid references public.profiles(id),
  closed_at timestamptz,
  closed_by uuid references public.profiles(id),
  unique (club_id, id),
  unique (event_id, register_id),
  foreign key (club_id, event_id) references public.events(club_id, id),
  foreign key (club_id, register_id) references public.registers(club_id, id),
  foreign key (club_id, location_id) references public.locations(club_id, id)
);

-- Lien entre un utilisateur Supabase Auth (souvent anonyme) et une caisse pour la soirée
create table public.device_sessions (
  id uuid primary key default gen_random_uuid(),
  club_id uuid not null references public.clubs(id) on delete cascade,
  auth_user_id uuid not null,
  profile_id uuid not null references public.profiles(id),
  membership_id uuid not null references public.memberships(id),
  register_session_id uuid not null,
  event_id uuid not null,
  register_id uuid not null,
  location_id uuid not null,
  device_label text,
  via text not null default 'qr' check (via in ('qr', 'tablette', 'membre')),
  created_at timestamptz not null default now(),
  expires_at timestamptz not null default now() + interval '18 hours',
  revoked_at timestamptz,
  foreign key (club_id, register_session_id) references public.register_sessions(club_id, id),
  foreign key (club_id, event_id) references public.events(club_id, id)
);
create index device_sessions_auth_idx on public.device_sessions (auth_user_id, created_at desc);

create table public.tablet_devices (
  id uuid primary key default gen_random_uuid(),
  club_id uuid not null references public.clubs(id) on delete cascade,
  label text not null,
  token_hash text not null unique,
  created_by uuid references public.profiles(id),
  created_at timestamptz not null default now(),
  last_used_at timestamptz,
  revoked_at timestamptz
);

create table public.join_attempts (
  id bigint generated always as identity primary key,
  register_session_id uuid,
  tablet_id uuid,
  auth_user_id uuid,
  display_name text,
  success boolean not null,
  created_at timestamptz not null default now()
);
create index join_attempts_rs_idx on public.join_attempts (register_session_id, created_at desc);

-- ---------------------------------------------------------------------
-- Tickets
-- ---------------------------------------------------------------------
create table public.tickets (
  id uuid primary key,                           -- identifiant créé SUR L'APPAREIL (idempotence)
  club_id uuid not null references public.clubs(id) on delete cascade,
  event_id uuid not null,
  register_session_id uuid not null,
  register_id uuid not null,
  location_id uuid not null,
  profile_id uuid references public.profiles(id),
  device_id text,
  kind text not null default 'vente' check (kind in ('vente', 'offert')),
  payment_method text check (payment_method in ('especes', 'cb')),
  offert_category text check (offert_category in ('benevole', 'joueur', 'invite')),
  total numeric(10,2) not null default 0,
  cost_total numeric(12,4) not null default 0,
  cash_given numeric(10,2),
  change_given numeric(10,2),
  status text not null default 'valide' check (status in ('valide', 'annule')),
  cancel_reason text,
  cancelled_at timestamptz,
  cancelled_by uuid references public.profiles(id),
  late_sync boolean not null default false,      -- synchronisé après la clôture de la caisse
  client_created_at timestamptz not null,
  created_at timestamptz not null default now(),
  unique (club_id, id),
  foreign key (club_id, register_session_id) references public.register_sessions(club_id, id),
  foreign key (club_id, event_id) references public.events(club_id, id),
  check ((kind = 'vente' and payment_method is not null) or (kind = 'offert' and offert_category is not null))
);
create index tickets_event_idx on public.tickets (event_id, client_created_at);
create index tickets_rs_idx on public.tickets (register_session_id);

create table public.ticket_lines (
  id uuid primary key default gen_random_uuid(),
  club_id uuid not null references public.clubs(id) on delete cascade,
  ticket_id uuid not null references public.tickets(id) on delete cascade,
  sale_item_id uuid not null,
  name text not null,
  quantity integer not null check (quantity > 0),
  unit_price numeric(10,2) not null,
  line_total numeric(10,2) not null,
  unit_cost numeric(12,4) not null default 0,
  forced boolean not null default false,          -- vendu malgré un stock à zéro
  foreign key (club_id, sale_item_id) references public.sale_items(club_id, id)
);
create index ticket_lines_ticket_idx on public.ticket_lines (ticket_id);
create index ticket_lines_item_idx on public.ticket_lines (sale_item_id);

-- ---------------------------------------------------------------------
-- Réceptions, transferts, réappro, inventaires
-- ---------------------------------------------------------------------
create table public.receptions (
  id uuid primary key default gen_random_uuid(),
  club_id uuid not null references public.clubs(id) on delete cascade,
  supplier_id uuid,
  location_id uuid not null,
  received_at timestamptz not null default now(),
  delivery_note_path text,                       -- photo du bon (Supabase Storage)
  note text,
  total numeric(12,2) not null default 0,
  created_by uuid references public.profiles(id),
  created_at timestamptz not null default now(),
  unique (club_id, id),
  foreign key (club_id, supplier_id) references public.suppliers(club_id, id),
  foreign key (club_id, location_id) references public.locations(club_id, id)
);

create table public.reception_lines (
  id uuid primary key default gen_random_uuid(),
  club_id uuid not null references public.clubs(id) on delete cascade,
  reception_id uuid not null references public.receptions(id) on delete cascade,
  stock_item_id uuid not null,
  packaging_id uuid,
  package_qty numeric(12,3),
  quantity numeric(12,4) not null check (quantity > 0),  -- en unités de stock
  unit_cost numeric(12,4) not null check (unit_cost >= 0),
  line_total numeric(12,2) not null,
  dlc date,
  avg_cost_before numeric(12,4),
  avg_cost_after numeric(12,4),
  foreign key (club_id, stock_item_id) references public.stock_items(club_id, id),
  foreign key (club_id, packaging_id) references public.packagings(club_id, id)
);
create index reception_lines_item_idx on public.reception_lines (stock_item_id);

create table public.transfers (
  id uuid primary key,
  club_id uuid not null references public.clubs(id) on delete cascade,
  from_location_id uuid not null,
  to_location_id uuid not null,
  event_id uuid,
  restock_request_id uuid,
  note text,
  created_by uuid references public.profiles(id),
  created_at timestamptz not null default now(),
  occurred_at timestamptz not null default now(),
  unique (club_id, id),
  foreign key (club_id, from_location_id) references public.locations(club_id, id),
  foreign key (club_id, to_location_id) references public.locations(club_id, id),
  foreign key (club_id, event_id) references public.events(club_id, id),
  check (from_location_id <> to_location_id)
);

create table public.transfer_lines (
  id uuid primary key default gen_random_uuid(),
  club_id uuid not null references public.clubs(id) on delete cascade,
  transfer_id uuid not null references public.transfers(id) on delete cascade,
  stock_item_id uuid not null,
  quantity numeric(12,4) not null check (quantity > 0),
  foreign key (club_id, stock_item_id) references public.stock_items(club_id, id)
);

create table public.restock_requests (
  id uuid primary key,                           -- créé sur l'appareil
  club_id uuid not null references public.clubs(id) on delete cascade,
  location_id uuid not null,
  register_id uuid,
  event_id uuid,
  stock_item_id uuid not null,
  quantity numeric(12,4),
  note text,
  status text not null default 'en_attente' check (status in ('en_attente', 'en_cours', 'livre', 'annule')),
  requested_by uuid references public.profiles(id),
  handled_by uuid references public.profiles(id),
  transfer_id uuid,
  notified_at timestamptz,                       -- notification envoyée aux responsables
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (club_id, id),
  foreign key (club_id, location_id) references public.locations(club_id, id),
  foreign key (club_id, stock_item_id) references public.stock_items(club_id, id),
  foreign key (club_id, event_id) references public.events(club_id, id)
);
create index restock_requests_status_idx on public.restock_requests (club_id, status, created_at desc);

create table public.inventory_counts (
  id uuid primary key,
  club_id uuid not null references public.clubs(id) on delete cascade,
  location_id uuid not null,
  event_id uuid,
  kind text not null default 'inventaire' check (kind in ('inventaire', 'cloture_comptoir')),
  reason text not null,
  value_diff numeric(12,2) not null default 0,
  created_by uuid references public.profiles(id),
  validated_at timestamptz not null default now(),
  unique (club_id, id),
  foreign key (club_id, location_id) references public.locations(club_id, id),
  foreign key (club_id, event_id) references public.events(club_id, id)
);

create table public.inventory_count_lines (
  id uuid primary key default gen_random_uuid(),
  club_id uuid not null references public.clubs(id) on delete cascade,
  count_id uuid not null references public.inventory_counts(id) on delete cascade,
  stock_item_id uuid not null,
  expected_qty numeric(12,4) not null,
  counted_qty numeric(12,4) not null check (counted_qty >= 0),
  diff numeric(12,4) not null,
  unit_cost numeric(12,4) not null default 0,
  foreign key (club_id, stock_item_id) references public.stock_items(club_id, id)
);

-- ---------------------------------------------------------------------
-- LE journal des mouvements de stock (ajout seul)
-- ---------------------------------------------------------------------
create table public.stock_movements (
  id uuid primary key default gen_random_uuid(),
  club_id uuid not null references public.clubs(id) on delete cascade,
  stock_item_id uuid not null,
  location_id uuid not null,
  quantity numeric(12,4) not null check (quantity <> 0),  -- signée, en unités de stock
  type text not null check (type in (
    'reception', 'vente', 'transfert_sortie', 'transfert_entree', 'perte_casse', 'offert',
    'conso_benevoles', 'conso_joueurs', 'perime', 'perte_pression', 'ajustement_inventaire',
    'retour_fournisseur')),
  reason text,
  unit_cost numeric(12,4) not null default 0,     -- CMP au moment du mouvement (valorisation)
  profile_id uuid references public.profiles(id),
  device_id text,
  event_id uuid,
  register_id uuid,
  ticket_id uuid,
  transfer_id uuid,
  reception_id uuid,
  inventory_count_id uuid,
  op_id uuid,                                     -- opération client (idempotence)
  reversal_of uuid unique references public.stock_movements(id),
  occurred_at timestamptz not null default now(), -- heure métier (celle de l'appareil)
  created_at timestamptz not null default now(),  -- heure d'écriture serveur
  foreign key (club_id, stock_item_id) references public.stock_items(club_id, id),
  foreign key (club_id, location_id) references public.locations(club_id, id),
  -- une correction (reversal_of) exige un motif
  check (reversal_of is null or coalesce(length(trim(reason)), 0) > 0),
  check (type <> 'ajustement_inventaire' or coalesce(length(trim(reason)), 0) > 0),
  foreign key (club_id, event_id) references public.events(club_id, id)
);
create index stock_movements_level_idx on public.stock_movements (club_id, location_id, stock_item_id);
create index stock_movements_item_time_idx on public.stock_movements (stock_item_id, occurred_at desc);
create index stock_movements_event_idx on public.stock_movements (event_id) where event_id is not null;
create index stock_movements_ticket_idx on public.stock_movements (ticket_id) where ticket_id is not null;
create index stock_movements_club_time_idx on public.stock_movements (club_id, occurred_at desc);

-- Opérations reçues des appareils (garantit « zéro doublon » pour les opérations sans table propre)
create table public.client_ops (
  id uuid primary key,
  club_id uuid not null references public.clubs(id) on delete cascade,
  kind text not null,
  profile_id uuid,
  created_at timestamptz not null default now()
);

-- ---------------------------------------------------------------------
-- Notifications & audit
-- ---------------------------------------------------------------------
create table public.notification_recipients (
  id uuid primary key default gen_random_uuid(),
  club_id uuid not null references public.clubs(id) on delete cascade,
  membership_id uuid not null references public.memberships(id) on delete cascade,
  on_restock boolean not null default true,
  on_order_list boolean not null default true,
  by_push boolean not null default true,
  by_email boolean not null default false,
  unique (club_id, membership_id)
);

create table public.push_subscriptions (
  id uuid primary key default gen_random_uuid(),
  profile_id uuid not null references public.profiles(id) on delete cascade,
  endpoint text not null unique,
  p256dh text not null,
  auth text not null,
  created_at timestamptz not null default now()
);

create table public.audit_log (
  id bigint generated always as identity primary key,
  club_id uuid references public.clubs(id) on delete cascade,
  profile_id uuid,
  action text not null,
  entity text not null,
  entity_id text,
  details jsonb,
  created_at timestamptz not null default now()
);
create index audit_log_club_idx on public.audit_log (club_id, created_at desc);

-- ---------------------------------------------------------------------
-- Vue : niveaux de stock = somme des mouvements (respecte la RLS)
-- ---------------------------------------------------------------------
create view public.stock_levels with (security_invoker = true) as
select m.club_id, m.location_id, m.stock_item_id, sum(m.quantity)::numeric(14,4) as quantity
from public.stock_movements m
group by m.club_id, m.location_id, m.stock_item_id;
