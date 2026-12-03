#!/bin/sh
# User-owned PostgreSQL helper for Student Genesis.
#
# This never touches the system cluster (/var/lib/postgresql, /etc/postgresql,
# port 5432) and never uses Docker. It runs a separate cluster under the
# current user's home on port 55432.
#
# Usage:
#   sh scripts/pg.sh init       # create the cluster (idempotent)
#   sh scripts/pg.sh start      # start it
#   sh scripts/pg.sh stop       # stop it
#   sh scripts/pg.sh status     # pg_isready
#   sh scripts/pg.sh create     # create the database
#   sh scripts/pg.sh setup      # init + start + create + migrate
#   sh scripts/pg.sh logs       # tail the server log
#
# Environment overrides:
#   PGDATA_DIR   default: auto-detect
#                ~/.local/share/student-genesis/pgdata (laptop)
#                ~/.local/share/student-genesis/server-pgdata (shared VM)
#   PGPORT       default: 55432
#   PGDATABASE   default: student_genesis
#   PGUSER       default: current OS user
set -eu

PGBIN="${PGBIN:-$(pg_config --bindir 2>/dev/null || true)}"
if [ -z "$PGBIN" ] || [ ! -x "$PGBIN/initdb" ]; then
  for candidate in /usr/lib/postgresql/*/bin; do
    if [ -x "$candidate/initdb" ]; then PGBIN="$candidate"; break; fi
  done
fi
if [ -z "$PGBIN" ] || [ ! -x "$PGBIN/initdb" ]; then
  echo "[pg] PostgreSQL server binaries not found. Install with: sudo apt install postgresql" >&2
  exit 1
fi

DEFAULT_LOCAL_CLUSTER="$HOME/.local/share/student-genesis/pgdata"
DEFAULT_SERVER_CLUSTER="$HOME/.local/share/student-genesis/server-pgdata"
if [ -z "${PGDATA_DIR:-}" ]; then
  if [ -f "$DEFAULT_LOCAL_CLUSTER/PG_VERSION" ]; then
    PGDATA_DIR="$DEFAULT_LOCAL_CLUSTER"
  elif [ -f "$DEFAULT_SERVER_CLUSTER/PG_VERSION" ]; then
    PGDATA_DIR="$DEFAULT_SERVER_CLUSTER"
  else
    PGDATA_DIR="$DEFAULT_LOCAL_CLUSTER"
  fi
fi
PGSTATE_DIR="${PGSTATE_DIR:-$HOME/.local/state/student-genesis}"
PGPORT="${PGPORT:-55432}"
PGDATABASE="${PGDATABASE:-student_genesis}"
PGUSER="${PGUSER:-$(id -un)}"
PGLOG="$PGSTATE_DIR/postgres.log"
PGSOCKET="$PGDATA_DIR/.."
DATABASE_URL="${DATABASE_URL:-postgresql://$PGUSER@127.0.0.1:$PGPORT/$PGDATABASE}"

mkdir -p "$PGDATA_DIR" "$PGSTATE_DIR"

is_running() {
  "$PGBIN/pg_isready" -h 127.0.0.1 -p "$PGPORT" >/dev/null 2>&1
}

init_cluster() {
  if [ -f "$PGDATA_DIR/PG_VERSION" ]; then
    echo "[pg] cluster already initialized: $PGDATA_DIR"
    return
  fi
  echo "[pg] initializing cluster at $PGDATA_DIR"
  "$PGBIN/initdb" -D "$PGDATA_DIR" -U "$PGUSER" --auth=trust --encoding=UTF8 --locale=C.UTF-8
  cat >> "$PGDATA_DIR/postgresql.conf" <<EOF

# Student Genesis user-owned cluster
listen_addresses = '127.0.0.1'
port = $PGPORT
unix_socket_directories = '$PGSOCKET'
EOF
}

start_cluster() {
  if is_running; then
    echo "[pg] already accepting connections on 127.0.0.1:$PGPORT"
    return
  fi
  if [ ! -f "$PGDATA_DIR/PG_VERSION" ]; then
    echo "[pg] cluster is not initialized at $PGDATA_DIR" >&2
    echo "[pg] run: sh scripts/pg.sh setup" >&2
    exit 1
  fi
  echo "[pg] starting cluster $PGDATA_DIR on port $PGPORT"
  "$PGBIN/pg_ctl" -D "$PGDATA_DIR" -l "$PGLOG" start
}

stop_cluster() {
  if ! is_running; then
    echo "[pg] not running"
    return
  fi
  echo "[pg] stopping cluster $PGDATA_DIR"
  "$PGBIN/pg_ctl" -D "$PGDATA_DIR" stop
}

status_cluster() {
  "$PGBIN/pg_isready" -h 127.0.0.1 -p "$PGPORT"
}

create_database() {
  if "$PGBIN/psql" -h 127.0.0.1 -p "$PGPORT" -U "$PGUSER" -d postgres -tAc \
      "SELECT 1 FROM pg_database WHERE datname='$PGDATABASE'" | grep -q 1; then
    echo "[pg] database already exists: $PGDATABASE"
    return
  fi
  echo "[pg] creating database $PGDATABASE"
  "$PGBIN/createdb" -h 127.0.0.1 -p "$PGPORT" -U "$PGUSER" "$PGDATABASE"
}

case "${1:-}" in
  init) init_cluster ;;
  start) start_cluster ;;
  stop) stop_cluster ;;
  status) status_cluster ;;
  create) create_database ;;
  setup)
    init_cluster
    start_cluster
    create_database
    DATABASE_URL="$DATABASE_URL" node "$(dirname "$0")/../apps/api/scripts/db-migrate.mjs"
    ;;
  logs) tail -n 100 -f "$PGLOG" ;;
  *)
    echo "Usage: sh scripts/pg.sh {init|start|stop|status|create|setup|logs}" >&2
    exit 1
    ;;
esac
