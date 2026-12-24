#!/bin/bash
# Local test stack. Needs Postgres 16, a PostgREST binary at $PGRST and node modules (pg, jsonwebtoken, @supabase/supabase-js) at $MODS.
set -e; cd "$(dirname "$0")"; B=/usr/lib/postgresql/16/bin; D=/tmp/pgdata; S=/tmp/pgsock
[ -f /tmp/pgrst.pid ] && kill $(cat /tmp/pgrst.pid) 2>/dev/null || true; [ -f /tmp/srv.pid ] && kill $(cat /tmp/srv.pid) 2>/dev/null || true
[ -d $D ] && su postgres -c "$B/pg_ctl -D $D stop -m immediate" >/dev/null 2>&1 || true
rm -rf $D $S; mkdir -p $D $S; chown postgres $D $S; su postgres -c "$B/initdb -D $D -A trust >/dev/null && $B/pg_ctl -D $D -l $S/log -o '-k $S -p 5432 -c listen_addresses=127.0.0.1' -w start >/dev/null"
P="psql -q -h $S -U postgres -v ON_ERROR_STOP=1"; $P -c 'create database fam'; P="$P -d fam"
$P -f shim.sql; $P -f ../supabase/001_schema.sql; $P -f ${SEED:-seed.sql}
cat > /tmp/pgrst.conf <<C
db-uri = "postgres://authenticator:x@127.0.0.1:5432/fam"
db-schemas = "public"
db-anon-role = "anon"
jwt-secret = "local-test-secret-local-test-secret-1234"
server-port = 3999
C
${PGRST:-/tmp/pgrst/postgrest} /tmp/pgrst.conf >/tmp/pgrst.log 2>&1 & echo $! > /tmp/pgrst.pid
node server.mjs >/tmp/srv.log 2>&1 & echo $! > /tmp/srv.pid; sleep 3
