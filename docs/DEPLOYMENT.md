# Deployment (Northflank)

Status: artefacts prepared, nothing deployed yet. The public-URL proof is pending.

## Services

One image, two roles, chosen by `RUNTIME_MODE`.

| Service | Image | `RUNTIME_MODE` | Port | Volume | Notes |
| --- | --- | --- | --- | --- | --- |
| `api` | same Dockerfile | `web` | 4000 | `/app/data` (files) | Serves REST API, WebSocket and the built React UI |
| `worker` | same Dockerfile | `runtime` | none | `/app/data` (files) | Runs the Telegram pollers and WhatsApp sockets |
| `postgres` | Northflank addon | – | 5432 | addon disk | Internal connection string |

The two services share the database and the file volume. The worker keeps running when the API is redeployed, and commands changed through the API reach the worker through the per-scope version stamp in the database, not through shared memory.

Free plan ("Developer Sandbox") allows **2 services and 1 addon**, so the API and UI must ship as one service, as above. Three separate services require Pay as you go.

## Environment variables and secrets

Set these on both services unless marked otherwise.

| Name | Kind | Value |
| --- | --- | --- |
| `PORT` | variable | `4000` (api only) |
| `HOST` | variable | `0.0.0.0` |
| `RUNTIME_MODE` | variable | `web` on the api service, `runtime` on the worker |
| `DATA_DIR` | variable | `/app/data` |
| `SECRETS_KEY` | **secret** | 64 hex characters (`openssl rand -hex 32`). Encrypts Telegram tokens and WhatsApp session keys. Changing it orphans every stored credential |
| `DATABASE_URL` | **secret** | Postgres connection string from the addon |
| `EXPOSE_RESET_TOKEN` | variable | `0` in production (the reset token must not come back in an API response once a mailer exists) |
| `WA_RUNTIME` | variable | `on` on the worker, `off` on the api service (only one process may hold a WhatsApp socket) |

Secrets belong in a Northflank secret group, never in the image, the repository or the template file. `.gitignore` and `.dockerignore` both exclude `.env`, `data/`, and the generated `secrets.key`.

## Volume

Mount one persistent volume at `/app/data` on both services:

- `uploads/` — files users attach to commands.
- WhatsApp session keys are stored in the database (`wa_keys`), encrypted, so a lost volume costs the uploads, not the pairing.
- A volume with Single Read/Write access mode cannot be mounted by two services at once. Either use Multi Read/Write, or mount the volume only on the worker and let the API stream uploads through it. Confirm which is available on the plan before deploying.

## Health and readiness

- `GET /api/health` returns `{"ok":true,...}` without authentication. Use it for the HTTP health check (the Dockerfile already declares one).
- The worker exposes no port; use its log line `[bots-platform] bot runtime started` and the dashboard service status instead.

## Deploy order

1. Create the Postgres addon, copy its internal connection string into `DATABASE_URL`.
2. Create the secret group with `SECRETS_KEY` and `DATABASE_URL`.
3. Deploy the `api` service, wait for `/api/health`.
4. Deploy the `worker` service with `RUNTIME_MODE=runtime`.
5. Open the public URL, create the first account, add a Telegram bot token, start it, then create and edit a command while it runs and confirm the change lands without a restart.

## Database

The data layer is dialect-aware: with `DATABASE_URL` set it talks to PostgreSQL through `pg`, without it, SQLite (better-sqlite3) for local runs and tests. One schema is created on first boot in both engines, and every query is written once with `?` placeholders that the Postgres driver rewrites to `$1..$n`. `ILIKE` is used on Postgres so search keeps SQLite's case-insensitive behaviour.

Tenant isolation is unchanged: every query carries the session `user_id`.

## Not yet done

- The Postgres path has not been executed against a live server yet; this box has no Postgres and no container runtime. First boot on Northflank is the first real run, and I will report it with evidence.
- Northflank template file: their template schema is not verified yet, so no template is committed rather than a guessed one.
