export type Permission =
  | 'caisse' | 'reappro_demander' | 'casse_signaler' | 'offerts' | 'soirees' | 'receptions' | 'transferts'
  | 'inventaires' | 'stock_voir' | 'commandes' | 'bilans' | 'catalogue' | 'equipe' | 'reglages';

export interface ClubBrand {
  id?: string;
  name: string;
  short_name: string;
  slug?: string;
  color_primary: string;
  color_secondary: string;
  color_accent: string;
  logo_url: string | null;
}

export interface Membership {
  membership_id: string;
  club_id: string;
  display_name: string;
  role: { id: string; name: string; permissions: Permission[] };
  club: ClubBrand & { id: string };
}

export interface DeviceSession {
  id: string;
  club_id: string;
  register_session_id: string;
  event_id: string;
  register_id: string;
  location_id: string;
  profile_id: string;
  membership_id: string;
  via: 'qr' | 'tablette' | 'membre';
  expires_at: string;
  display_name: string;
  permissions: Permission[];
  register_name: string;
  location_name: string;
  event_name: string;
  event_opponent: string | null;
  club: ClubBrand;
}

export interface MyContext {
  auth_user_id: string | null;
  profile: { id: string; display_name: string; email: string | null; linked: boolean } | null;
  memberships: Membership[];
  device_session: DeviceSession | null;
}

export interface Category { id: string; club_id: string; name: string; emoji: string | null; color: string; sort_order: number; archived: boolean }
export interface SaleItem {
  id: string; club_id: string; category_id: string; name: string; short_name: string | null; price: number;
  emoji: string | null; photo_url: string | null; color: string | null; active: boolean; archived: boolean; sort_order: number;
}
export interface StockItem {
  id: string; club_id: string; name: string; unit: string; emoji: string | null; perishable: boolean; is_draft: boolean;
  avg_cost: number; default_supplier_id: string | null; archived: boolean; sort_order: number;
}
export interface Recipe { id: string; sale_item_id: string; stock_item_id: string; quantity: number }
export interface Location { id: string; club_id: string; name: string; kind: 'reserve' | 'comptoir'; sort_order: number; archived: boolean }
export interface Register { id: string; club_id: string; location_id: string; name: string; sort_order: number; archived: boolean }
export interface Packaging { id: string; stock_item_id: string; name: string; units: number; default_price: number | null; supplier_id: string | null; is_default: boolean; archived: boolean }
export interface Supplier { id: string; name: string; contact_name: string | null; phone: string | null; email: string | null; notes: string | null; lead_time_days: number; archived: boolean }
export interface StockItemLocation { stock_item_id: string; location_id: string; alert_threshold: number; par_level: number | null }
export interface EventRow {
  id: string; club_id: string; name: string; opponent: string | null; competition: string | null; starts_at: string;
  status: 'prevue' | 'ouverte' | 'cloturee' | 'annulee'; opened_at: string | null; closed_at: string | null; notes: string | null;
}
export interface Settings {
  club_id: string; draft_loss_pct: number; cancel_window_minutes: number; allow_volunteer_self_signup: boolean;
  dlc_alert_days: number; order_coverage_matches: number; season_start_month: number; timezone: string; cash_shortcuts: number[];
}
export interface StockLevel { location_id: string; stock_item_id: string; quantity: number }
