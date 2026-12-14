#!/usr/bin/env bash
# Stack Supabase local SANS Docker : Postgres 16 + GoTrue + PostgREST + passerelle Node.
# Usage :
#   BIN_DIR=/chemin/vers/binaires scripts/dev-stack/stack.sh reset   # recrée la base + migrations + seed
#   BIN_DIR=... scripts/dev-stack/stack.sh start                      # démarre GoTrue, PostgREST, passerelle
#   scripts/dev-stack/stack.sh stop
# Binaires attendus dans BIN_DIR : auth (GoTrue, + dossier migrations/) et postgrest.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
BIN_DIR="${BIN_DIR:-$ROOT/.dev-stack/bin}"
RUN_DIR="${RUN_DIR:-$ROOT/.dev-stack/run}"
DB="${DB_NAME:-comptoir}"
PGHOST="${PGHOST:-127.0.0.1}"; PGPORT="${PGPORT:-5432}"; PGUSER="${PGUSER:-postgres}"; export PGPASSWORD="${PGPASSWORD:-postgres}"
JWT_SECRET="${JWT_SECRET:-super-secret-jwt-token-with-at-least-32-characters-long}"
mkdir -p "$RUN_DIR"
PSQL="psql -v ON_ERROR_STOP=1 -q -h $PGHOST -p $PGPORT -U $PGUSER"

gotrue_env() {
  export GOTRUE_API_HOST=127.0.0.1 PORT=9999 API_EXTERNAL_URL=http://127.0.0.1:54321/auth/v1
  export GOTRUE_DB_DRIVER=postgres DATABASE_URL="postgres://supabase_auth_admin:postgres@$PGHOST:$PGPORT/$DB?search_path=auth"
  export GOTRUE_SITE_URL=http://localhost:3000 GOTRUE_URI_ALLOW_LIST='http://localhost:3000/**'
  export GOTRUE_JWT_SECRET="$JWT_SECRET" GOTRUE_JWT_EXP=3600 GOTRUE_JWT_AUD=authenticated
  export GOTRUE_JWT_DEFAULT_GROUP_NAME=authenticated GOTRUE_JWT_ADMIN_ROLES=service_role
  export GOTRUE_EXTERNAL_EMAIL_ENABLED=true GOTRUE_MAILER_AUTOCONFIRM=true GOTRUE_DISABLE_SIGNUP=false
  export GOTRUE_EXTERNAL_ANONYMOUS_USERS_ENABLED=true GOTRUE_RATE_LIMIT_ANONYMOUS_USERS=100000
  export GOTRUE_RATE_LIMIT_TOKEN_REFRESH=100000 GOTRUE_RATE_LIMIT_VERIFY=100000 GOTRUE_RATE_LIMIT_OTP=100000
  export GOTRUE_DB_MIGRATIONS_PATH="$BIN_DIR/migrations" GOTRUE_LOG_LEVEL=warn
}

stop() {
  for p in gotrue postgrest gateway; do
    if [ -f "$RUN_DIR/$p.pid" ]; then kill "$(cat "$RUN_DIR/$p.pid")" 2>/dev/null || true; rm -f "$RUN_DIR/$p.pid"; fi
  done
}

start() {
  stop
  gotrue_env
  setsid "$BIN_DIR/auth" < /dev/null > "$RUN_DIR/gotrue.log" 2>&1 & echo $! > "$RUN_DIR/gotrue.pid"
  PGRST_DB_URI="postgres://authenticator:postgres@$PGHOST:$PGPORT/$DB" PGRST_DB_SCHEMAS=public PGRST_DB_ANON_ROLE=anon \
  PGRST_JWT_SECRET="$JWT_SECRET" PGRST_SERVER_PORT=3001 PGRST_DB_EXTRA_SEARCH_PATH=public,extensions \
    setsid "$BIN_DIR/postgrest" < /dev/null > "$RUN_DIR/postgrest.log" 2>&1 & echo $! > "$RUN_DIR/postgrest.pid"
  setsid node "$ROOT/scripts/dev-stack/gateway.mjs" < /dev/null > "$RUN_DIR/gateway.log" 2>&1 & echo $! > "$RUN_DIR/gateway.pid"
  for i in $(seq 1 40); do
    if curl -sf http://127.0.0.1:54321/auth/v1/health >/dev/null && curl -sf http://127.0.0.1:54321/rest/v1/ >/dev/null 2>&1; then
      echo "Stack prêt : http://127.0.0.1:54321"; node "$ROOT/scripts/dev-stack/keys.mjs"; return 0; fi
    sleep 0.5
  done
  echo "Échec du démarrage, voir $RUN_DIR/*.log"; tail -n 20 "$RUN_DIR"/*.log; return 1
}

reset() {
  stop
  $PSQL -d postgres -c "drop database if exists $DB with (force)" -c "create database $DB"
  $PSQL -d "$DB" -c "alter database $DB set search_path = \"\$user\", public, extensions"
  $PSQL -d "$DB" -f "$ROOT/scripts/dev-stack/bootstrap.sql"
  # Migrations GoTrue (crée le vrai schéma auth), puis arrêt
  gotrue_env
  "$BIN_DIR/auth" migrate > "$RUN_DIR/gotrue-migrate.log" 2>&1 || { tail -30 "$RUN_DIR/gotrue-migrate.log"; exit 1; }
  for f in "$ROOT"/supabase/migrations/*.sql; do echo "→ $(basename "$f")"; $PSQL -d "$DB" -f "$f"; done
  if [ "${SKIP_SEED:-0}" != "1" ]; then echo "→ seed.sql"; $PSQL -d "$DB" -f "$ROOT/supabase/seed.sql"; fi
  $PSQL -d "$DB" -c "notify pgrst, 'reload schema'"
}

case "${1:-}" in
  reset) reset ;;
  start) start ;;
  stop) stop ;;
  *) echo "usage: $0 reset|start|stop"; exit 1 ;;
esac
