# ResumeTailor

A self-hosted web app that tailors a resume to a job posting without making anything up. Every claim in a finished
document has to trace back to a fact you approved.

**Status: in development.** It isn't usable yet.

## How it works

1. Import a resume. The app turns it into separate facts, and you approve, edit or reject each one.
2. Paste a job posting. The app lists its requirements and shows which ones your approved facts support.
3. Get a tailored draft. Code checks and a second AI model compare each line with the facts behind it.
4. Approve the draft and download the PDF. Finished versions never change.

It can use local or paid AI models. It never switches from a local model to an external one without asking you first.

## Deploy

You need Docker Engine 25 or later with Compose 2.24 or later, and a Cloudflare tunnel whose manager reads the
`cloudflare-tunnel.*` labels. Use the app through Cloudflare Access: every API request that reads or changes data needs a
valid Access token, which the app checks itself. On the local network, only the empty pages and the health status are
served; everything else gets a 403.

1. **Settings.** Copy `.env.example` to `.env`, run `chmod 600 .env` and fill in the "Docker Compose only" and "both" parts.
   Give each database role its own `openssl rand -hex 24`. Set `CF_ACCESS_AUD=pending` for now.
2. **Database.** The first start creates the roles and the database.
   ```bash
   docker compose build
   docker compose up -d --wait postgres
   ```
3. **Migrate.** Only this one-off command gets the migration role's password, and never on a command line.
   ```bash
   MIGRATE_DATABASE_URL="postgres://rt_migrate:$(sed -n 's/^RT_MIGRATE_PASSWORD=//p' .env)@postgres:5432/resumetailor" \
     docker compose run --rm -e MIGRATE_DATABASE_URL web node apps/api/dist/db/migrate.js
   ```
4. **Start.** `docker compose up -d --wait web`. The tunnel manager creates the Access application now. Put its audience tag in
   `CF_ACCESS_AUD` and run `docker compose up -d --wait web` again. Until then every API request for data gets a 403.

5. **Backups** (optional at first). Until they run, the only copy of your data is on this server and `/api/health` answers 503,
   so monitor `/api/health/live`. To switch them on, follow `ops/backup/backup.env.example`. **Save the backup key in your
   password manager:** without it no backup can be read. [ops/backup/RESTORE.md](ops/backup/RESTORE.md) says how to get the data back.

**To update:** pull, then repeat steps 2 to 4 (`docker compose build`, migrate, `up`). With backups on, also run
`sudo ops/backup/install.sh` again, because the timers run a copy of the scripts.

**Model servers on the host** are at `http://host.docker.internal:<port>`, which is all Ollama needs. For an OpenAI-compatible
server such as vLLM add its path: `http://host.docker.internal:<port>/v1`. They must listen on more than
127.0.0.1, or the container can't reach them; for Ollama set `OLLAMA_HOST=0.0.0.0` and keep the port closed to the
outside with a firewall.

**Provider keys:** the standard ones go in `.env`. Any other goes in `providers.env` as `RT_PROVIDER_KEY_<NAME>=...`; run
`chmod 600 providers.env` too. After changing either file run `docker compose up -d web`: `docker compose restart` would keep the
old values.

## Development

The API's tests fetch the pinned Typst binary and resume fonts into `.cache/render-tools` with
`ops/fetch-render-tools.sh`, once per checkout. That first run needs network access, `curl` and `xz`. To render outside the tests, set `RENDER_TOOLS_DIR` to that folder's full path;
the image has its own copy.

## Stack

TypeScript, NestJS, Angular and PostgreSQL, deployed with Docker Compose.
