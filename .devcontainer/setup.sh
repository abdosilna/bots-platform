#!/usr/bin/env bash
# Bootstraps a real PostgreSQL and the full bots-platform app inside a GitHub
# Codespace, so a temporary public test URL can be handed out without any host
# account, card, or external database. Idempotent: safe to run on every start.
set -euo pipefail
cd "$(dirname "$0")/.."
ROOT="$(pwd)"
MODE="${1:-start}"

if [ "$MODE" = "install" ]; then
  # Skip browser binaries: they are test-only and would add hundreds of MB.
  export PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1
  export PUPPETEER_SKIP_DOWNLOAD=1
  npm ci
  npm run build
fi

# PostgreSQL binaries ship as a dev dependency, so no apt-get and no root.
BIN="$ROOT/node_modules/@embedded-postgres/linux-x64/native/bin"
if [ ! -x "$BIN/initdb" ]; then
  echo "embedded postgres binaries missing; run: bash .devcontainer/setup.sh install" >&2
  exit 1
fi

export PGDATA="${PGDATA:-$HOME/pgdata}"
if [ ! -f "$PGDATA/PG_VERSION" ]; then
  "$BIN/initdb" -D "$PGDATA" -U postgres --auth=trust >/dev/null
fi

if ! "$BIN/pg_ctl" -D "$PGDATA" status >/dev/null 2>&1; then
  "$BIN/pg_ctl" -D "$PGDATA" -l "$HOME/postgres.log" \
    -o "-p 5432 -k /tmp -c listen_addresses=127.0.0.1" start >/dev/null
fi

for _ in $(seq 1 30); do
  if "$BIN/pg_ctl" -D "$PGDATA" status >/dev/null 2>&1; then break; fi
  sleep 1
done

DB_URL="postgres://postgres@127.0.0.1:5432/bots"
node -e '
const { Client } = require("pg");
(async () => {
  const admin = new Client({ connectionString: "postgres://postgres@127.0.0.1:5432/postgres" });
  await admin.connect();
  const { rows } = await admin.query("SELECT 1 FROM pg_database WHERE datname = $1", ["bots"]);
  if (!rows.length) await admin.query("CREATE DATABASE bots");
  await admin.end();
  console.log("database ready");
})().catch((error) => { console.error(error.message); process.exit(1); });
'

if ! curl -sf -m 3 http://127.0.0.1:4000/api/health >/dev/null 2>&1; then
  DATABASE_URL="$DB_URL" PG_NO_SSL=1 HOST=0.0.0.0 PORT=4000 \
  RUNTIME_MODE=all WA_RUNTIME=on \
  nohup node dist-server/server.js >>"$HOME/app.log" 2>&1 &
  for _ in $(seq 1 30); do
    if curl -sf -m 3 http://127.0.0.1:4000/api/health >/dev/null 2>&1; then break; fi
    sleep 1
  done
fi

curl -sf -m 5 http://127.0.0.1:4000/api/health && echo " app is up"
echo
echo "Port 4000 is forwarded privately. When you want to open the app from your phone,"
echo "make that one port public on purpose:"
echo "  gh codespace ports visibility 4000:public -c \"$CODESPACE_NAME\""
echo "The URL is https://$CODESPACE_NAME-4000.app.github.dev"
echo "This codespace stops after 30 minutes idle and in any case after 12 hours."
