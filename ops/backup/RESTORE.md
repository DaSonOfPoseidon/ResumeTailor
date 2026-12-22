# Restoring ResumeTailor from a backup

Follow this on a **different machine**, for a real loss of the server and for the drill twice a year. You need only what
the password manager holds:

| Entry         | What it is                                                                     |
| ------------- | ------------------------------------------------------------------------------ |
| age identity  | the `AGE-SECRET-KEY-…` line of `backup.key`. Without it no backup can be read. |
| `rclone.conf` | the whole file, and the value of `RCLONE_REMOTE`                               |
| this page     | in case the repository can't be reached                                        |

## 1. Get the backup

1. Install Docker with Compose, `git`, `age` and `rclone`.
2. Make a folder only you can open, and put the two secrets in it. Don't set a strict `umask` in this shell: the
   containers have to read the repository you clone later.
   ```bash
   mkdir -m 700 ~/restore && cd ~/restore
   nano backup.key      # the age identity line
   nano rclone.conf     # the rclone config
   export RCLONE_CONFIG=~/restore/rclone.conf
   REMOTE=<the value of RCLONE_REMOTE>
   ```
3. Download the newest backup:
   ```bash
   DUMP=$(rclone lsf "$REMOTE" --include 'rt-*.dump.age' | sort | tail -1); echo "$DUMP"
   rclone copy "$REMOTE" . --include "$DUMP"
   ```

## 2. Restore the database

1. Clone the repository and make its settings file:

   ```bash
   git clone https://github.com/DaSonOfPoseidon/ResumeTailor.git ~/restore/resumetailor-restore && cd ~/restore/resumetailor-restore
   cp .env.example .env && chmod 600 .env && nano .env
   ```

   Keep that folder name: Compose names the project and its database volume after it, and the cleanup in section 4 deletes
   that volume.

   Give each role a **new** password (`openssl rand -hex 24`), and fill in `APP_ORIGIN`, `CF_ACCESS_TEAM_DOMAIN`,
   `CF_ACCESS_AUD` and `ALLOWED_EMAILS` too, which Compose requires. For a drill any well-formed values do.
   For a drill, leave the model provider keys empty, so that restored jobs can't spend money.

2. Start only the database. Its first start creates the roles and an empty `resumetailor` database:
   ```bash
   docker compose up -d --wait postgres
   ```
3. Restore into it. The dump is decrypted straight into Postgres and never written to disk:
   ```bash
   age -d -i ~/restore/backup.key ~/restore/"$DUMP" | docker compose exec -T postgres \
     pg_restore -U rt_migrate -d resumetailor --no-owner --no-privileges --exit-on-error
   ```
4. Run the migrate command from the README's Deploy section. It is needed even when nothing changed: it puts back the
   roles' grants, which the dump doesn't carry.

## 3. Check it

1. **For a drill,** ask the app itself. Cloudflare Access isn't set up on this machine, so start it in development mode, which
   lets requests from inside its own container through:
   ```bash
   docker compose run -d --name rt-drill -e NODE_ENV=development -e DEV_ACCESS_EMAIL=drill@example.org web
   until docker exec rt-drill node -e "fetch('http://127.0.0.1:3000/api/health/live').catch(() => process.exit(1))"; do sleep 1; done
   docker exec rt-drill node -e "
     for (const path of ['health/live', 'settings/models', 'backups/status'])
       fetch('http://127.0.0.1:3000/api/' + path)
         .then(async (r) => console.log(r.status, path, await r.text()))"
   ```
   All three must answer 200, with the models you know from the main server.
2. **After a real loss,** do the rest of the README's Deploy section, then open the app at its public address.
3. On the **main server**, record the drill. The Backups page then shows its date:
   ```bash
   sudo /usr/local/lib/resumetailor-backup/record-drill.sh YYYY-MM-DD "restored rt-… on my laptop"
   ```
4. After a drill, remove the copy: `docker rm -f rt-drill && docker compose down -v`, then delete `~/restore`.

After a real loss, set the backups up again on the new server: fill in `/root/.config/resumetailor/` as
`ops/backup/backup.env.example` says, then run `sudo ops/backup/install.sh`.
