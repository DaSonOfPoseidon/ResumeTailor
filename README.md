# ResumeTailor

A self-hosted web app that tailors a resume to a job posting without making anything up. Every claim in a finished
document has to trace back to a fact you approved.

## How it works

1. Import a resume. The app turns it into separate facts, and you approve, edit or reject each one.
2. Paste a job posting. The app lists its requirements and shows which ones your approved facts support.
3. Get a tailored draft. Code checks and a second AI model compare each line with the facts behind it.
4. Approve the draft and download the PDF. Finished versions never change.

It can use local or paid AI models. It never switches from a local model to an external one without asking you first.

## Deploy

You need an x86-64 Linux server with `git`, Docker Engine 25 or later with Compose 2.24 or later, and a Cloudflare tunnel
whose manager reads the `cloudflare-tunnel.*` labels. Use the app through Cloudflare Access: every API request that reads or
changes data needs a valid Access token, which the app checks itself. The app is also on port 3020 of the server, but
there only the empty pages and the health status are served; everything else gets a 403.

Clone this repository on the server and run every command below in its folder.

1. **Settings.** Copy `.env.example` to `.env`, run `chmod 600 .env` and fill in the "Docker Compose only" and "both" parts:
   - each password gets its own `openssl rand -hex 24`;
   - `APP_ORIGIN` is the address you will open the app at, exactly, such as `https://resumetailor.example.com` (the tunnel
     uses the `resumetailor` subdomain). A change that comes from any other address is refused;
   - `CF_ACCESS_TEAM_DOMAIN` is the host name alone, such as `yourteam.cloudflareaccess.com`;
   - `ALLOWED_EMAILS` are the addresses that may use the app, separated by commas;
   - `CF_ACCESS_AUD=pending` for now. The provider keys can stay empty until you use a paid model.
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
   `CF_ACCESS_AUD` and run `docker compose up -d --wait web` again. Until then every API request for data gets a 403. Check
   in Cloudflare that the application's policy lets your addresses sign in.

5. **Backups** (optional at first). Until they run, the only copy of your data is on this server and `/api/health` answers 503,
   so monitor `/api/health/live`. They need systemd, `age`, `rclone`, `jq`, `node` and `flock` on the server, and a place on
   another machine for the copies: there is no backup to this server alone. To switch them on, follow
   `ops/backup/backup.env.example`, and set its `COMPOSE_FILE` to the `docker-compose.yml` of your own folder. **Save the
   backup key in your password manager:** without it no backup can be read. [ops/backup/RESTORE.md](ops/backup/RESTORE.md)
   says how to get the data back.

**To update:** pull, then repeat steps 2 to 4 (`docker compose build`, migrate, `up`). With backups on, also run
`sudo ops/backup/install.sh` again, because the timers run a copy of the scripts. With the local models (below), also run
`docker compose up -d --wait ollama`.

**Other model servers on the host** are at `http://host.docker.internal:<port>`. For an OpenAI-compatible server such as
vLLM add its path: `http://host.docker.internal:<port>/v1`. They must listen on more than 127.0.0.1, or the container
can't reach them; keep their ports closed to the outside.

**Provider keys:** the standard ones go in `.env`. Any other goes in `providers.env` as `RT_PROVIDER_KEY_<NAME>=...`; run
`chmod 600 providers.env` too. After changing either file run `docker compose up -d web`: `docker compose restart` would keep the
old values.

### Local models

The app comes with its own Ollama, the `ollama` service: it publishes no port, so nothing off the server reaches it, and its
cloud models are switched off. `web` doesn't wait for it, so skip this part if you use another provider.

1. **Start it and pull the models** (about 13 GB to download):
   ```bash
   docker compose up -d --wait ollama
   docker compose exec ollama ollama pull qwen3.5:9b
   docker compose exec ollama ollama pull gemma4:e4b
   ```
2. **Add the provider** in Settings: kind `ollama`, locality `local`, base URL `http://ollama:11434/api`, no key variable.
3. **Add one model for each** of the two, and change these values in the form. Its defaults are meant for hosted models:
   a CPU needs minutes for one call.

   | Field             | Value                                                             |
   | ----------------- | ----------------------------------------------------------------- |
   | Context tokens    | 16384                                                             |
   | Max output tokens | 7000                                                              |
   | Timeout (ms)      | 1800000 (30 minutes, the most there is; loading the model counts) |
   | Temperature       | 0                                                                 |

   These values leave 9,384 tokens (context minus output) for what a call sends, counted at one token per three plain
   characters. An import's instructions take about 2,500 of them, which leaves roughly 20,000 characters of resume, so a
   usual resume or posting fits. The app accepts much longer ones (a resume up to 100,000 characters, a posting up to
   50,000), and `fit_assessment` sends all your approved facts. A run that doesn't fit stops with "This text is too long
   for …": raise **Context tokens** on that model and press **Try again**. A very long resume can also need a reply of
   more than 7,000 tokens, which is cut off and fails as invalid output: raise **Max output tokens** and the context by
   the same amount.

4. **Choose the models for the tasks** in Settings: `qwen3.5:9b` for `import_resume`, `fit_assessment` and
   `tailor_entry`, and `gemma4:e4b` for `posting_analysis`, `requirement_sorting`, `truth_check`, `find_details` and
   `find_doubles`.

**It needs** about 8 GB of memory while a model is loaded (one model at a time, and Ollama frees it after 5 idle minutes;
the container's limit is 10 GB) and about 18 GB of disk: 5 GB for the image and 13 GB for the two models. An import with a
context of 16,384 tokens used 7.6 GB. A larger context takes more memory: if the container is killed, raise `mem_limit`
and `memswap_limit` of `ollama`.

## First use

Open the app at its address. It needs models before it can import a resume or read a posting.

1. **Models.** Under **Settings**, add a provider on the Providers page (a paid one needs its key on the server, see
   **Provider keys** above, and the variable's name in the form), then its models on the Models page.
   **Test connection** there checks one. A model with a price also needs a **Max cost per call** and a **Monthly
   budget**, or no call is made. On the Tasks page choose a model for each task:
   `import_resume`, `posting_analysis`, `requirement_sorting`, `fit_assessment`, `tailor_entry`, `truth_check`,
   `find_details` and `find_doubles`. `requirement_sorting` says which requirements of a posting a resume shows, and
   gets only their words. An installation that had a model for `posting_analysis` already uses the same one for it.
   The last two read your own lines, `find_details` for results and skills that they name and
   `find_doubles` for two that describe the same work. Both run only on a model on your network, with no outside
   fallback. For the app's own Ollama, follow [Local models](#local-models) instead.
2. **Import your resume** (on **Your record**, choose **Import a resume**): a PDF or Word document (`.docx`) of up to
   10 MB. A scan holds no text and is
   refused. Check the contact details that it shows: those of your first import head your resumes, and all that you
   confirm, for any file, are taken out of the text before a model outside your network sees it. A later import keeps
   the saved ones unless you tick the box to replace them. A further resume, such as a profile saved as a PDF, adds
   what your record doesn't hold. A job, school, project, skill or certification that is there already isn't added
   again, where both say enough to tell: a job its employer and title, a school its name, and its degree if either names one. Nor is a line that
   you dropped as a double. Where the new file gives something that one you approved lacks, such as a start date, that
   waits for your approval, unless a change to it is waiting already or you rejected the last one. A value that is filled
   in stays as it is, so a further field of study isn't added to a field that names one. A line's skills are added to,
   and a line without results gets the file's.
3. **Approve the facts** on Your record. Nothing is used until you approve it. Correct what was read wrongly, and add what
   your old resume leaves out. After a further resume, start with **Doubles** there: it lists what is in your record
   twice, and **Merge** makes one of each. Then **Compare my lines** has the `find_doubles` model look, in each job or
   project, for lines from different files, or typed by you, that may describe the same work. For each pair you choose
   **Keep both**, **Keep the first** or **Keep the second**; keeping one stops using the other, so it asks once more.
   **Fill the gaps** there goes through the facts that lack results, skills, dates and the like, one at a time: tick what
   your words already say, type what only you know, and **Save and approve**. **Read my lines for details** on that page
   has the `find_details` model find results and skills that your lines name.
4. **Add a posting** on the Applications page. Answer its questions about what your record doesn't show, and say
   **Yes** or **No** to what its application form asks. A requirement that stands in the wrong place can be moved with
   its `⋯` menu. Then **Tailor a resume**, approve each line, and **Finalize** to download the PDF.

## Development

The API's tests fetch the pinned Typst binary and resume fonts into `.cache/render-tools` with
`ops/fetch-render-tools.sh`, once per checkout. That first run needs network access, `curl` and `xz`. To render outside the tests, set `RENDER_TOOLS_DIR` to that folder's full path;
the image has its own copy.

## Stack

TypeScript, NestJS, Angular and PostgreSQL, deployed with Docker Compose.
