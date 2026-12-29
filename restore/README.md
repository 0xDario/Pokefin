# Rebuilding Pokéfin from a backup

For the day the database is gone: from a backup to a running site, step by step.
You need about two hours. Do the steps in order and check each one before you
go on. Do not skip step 5 when you are in a hurry: without it nobody can sign up.

**First, do you need this?**

- The site is broken but the Supabase project is fine: in Vercel, open the
  project, Deployments, and roll back to the last good one. Stop here.
- The Supabase project still opens and only its data is wrong: look under
  Database, Backups. If there is a backup, restore it there. That brings back
  everything in the database, and none of the steps below are needed. (Supabase
  makes no backups on its free plan. Then go on, and in step 3 take the newest
  backup from before the damage.)
- The project is gone or locked: go on.
- You want to move to a new project: run `./run_backup.sh --now` first, so that
  nothing that was entered today is lost. Then go on.

## Before the bad day: the daily backup

Without a backup nothing on this page works. The computer that runs the scraper
makes one every day: `run_backup.sh`, which cron starts at 06:40. Each backup is
one encrypted file in `~/pokefin-dumps`, such as `2026-12-28-0640.tar.gz.gpg`, and
is deleted after 10 weeks. When it fails two days in a row, you get an email. While the
computer is off, nothing runs and no email comes.

**Set it up** once, and again on a new computer or when you have changed the
database password or the key of the email server. You need this repository, Node.js,
Docker (running), `psql` and `gpg` (`sudo apt install postgresql-client gnupg` on
Ubuntu, `brew install libpq gnupg && brew link --force libpq` on a Mac). Then:

```bash
./run_backup.sh --setup
```

It asks for three things, tries each one at once, and makes the first backup:

1. The password of the database, which is not the one of your account on pokefin.ca or
   in Supabase. If you do not have it, set a new one in Supabase under Database,
   Settings: the site and the scraper do not use it.
2. The passphrase of the backups. **Keep it in your password manager.** The computer
   knows it too, but on the bad day that may be gone as well, and without the
   passphrase nobody can open a backup.
3. Your email address, and the key of the email server (Resend) if the weekly report
   does not have one already.

The answers are in `~/.config/pokefin/backup.json`, which only you can read.

**Before a migration** make one at once: `./run_backup.sh --now`.

**Is it working?** `./run_backup.sh` names today's backup (or makes it, if there is none
yet), and says so if cron does not start it every day. The whole story is in `backup.log`.

**A second copy** on another computer does not hurt. The second line deletes what is
older than 10 weeks there. Nothing else does, and `/privacy` promises that no backup
stays longer than 90 days, so run both at least every two weeks or delete the folder:

```bash
rsync -a --include='*.gpg' --exclude='*' you@scraper-computer:pokefin-dumps/ ~/pokefin-dumps/
find ~/pokefin-dumps -name '*.gpg' -mtime +70 -delete
```

A backup holds the members' email addresses and scrambled passwords. Never put one
into this repository, not even encrypted.

### What a backup does not contain

| What | Where it comes from on the bad day |
|---|---|
| Three triggers on Supabase's own table `auth.users`, and the rights that the migrations took away | `after_restore.sql`, in step 3 |
| Product pictures (Supabase Storage; the backup has only a list of them) | The scraper fetches them again from TCGplayer (step 7) |
| Settings of Auth: addresses, email server, password rules, captcha, limits | By hand, step 5. The values are in `audits/HARDENING_FOLLOWUPS.md`, section 2 |
| Email templates | `frontend/emails/` (step 5) |
| Keys of the project | New ones, from the new project (steps 6 and 7) |
| Captcha keys (Turnstile) | Cloudflare dashboard, Turnstile. The site key stays in Vercel |
| Login for the email server | Your email provider |
| Variables in Vercel | They stay in Vercel. Two change (step 6). `frontend/.env.example` lists all |
| The settings file of the scraper, `~/.config/pokefin/env` | It stays on the laptop. Two lines change (step 7). If the laptop is gone too: README.md, "Setup" |
| The settings of the backup, `~/.config/pokefin/backup.json` | `./run_backup.sh --setup` asks for them again (step 7) |
| The domain | Unchanged. It points to Vercel, not to Supabase |

Keep the email server's login and the Turnstile secret in your password manager.

## 1. Make a new Supabase project

In the dashboard: "New project", in the region of the old one. Let it generate the
database password and save it. Wait until it says that the project is ready.
Do not create anything in it: the dump needs it empty.

## 2. Get the address of its database

Press "Connect" and copy the string of the **session pooler** (port 5432), with the
new password in it. Then, in the folder of this repository, up to date
(`git pull`), run these two lines. The first one waits: paste the string, of which
you see nothing, and press Enter.

```bash
read -rs NEW
psql "$NEW" -XAt -c "select count(*) from pg_tables where schemaname = 'public'"
```

**Expect** `0`. A larger number: this is not the new, empty project. Stop.

## 3. Load the backup

Open the newest one, or if the data was damaged, the newest one from before that, with
its name in place of the one here. It asks for the passphrase:

```bash
ls ~/pokefin-dumps
gpg -d ~/pokefin-dumps/2026-12-28-0640.tar.gz.gpg | tar xz -C ~/pokefin-dumps
DUMP=~/pokefin-dumps/2026-12-28-0640; ls -l $DUMP
```

**Expect** four files. `roles.sql` is tiny, `schema.sql` about 100 kB, `data.sql`
15 MB or more, and `catalogue.txt` about 60 kB. Then, in the folder of this
repository:

```bash
psql "$NEW" -X --single-transaction -v ON_ERROR_STOP=1 -o /dev/null \
  -f $DUMP/roles.sql -f $DUMP/schema.sql \
  -c 'SET session_replication_role = replica' -f $DUMP/data.sql; echo "exit code $?"
psql "$NEW" -X -q -v ON_ERROR_STOP=1 -f restore/after_restore.sql
```

**Expect** a few minutes of waiting, `exit code 0`, and then a small table in which
every line says `OK`.

- Another exit code: the line above it names the error, and nothing was stored. (An
  error below it only follows from that one.) "already exists" or "duplicate key" means
  that the project was not empty. Correct the cause and run the first command again.
- `after_restore.sql` can be run as often as you like. If you are not sure whether
  you did, run it.

If migrations were applied after the backup was made, apply them now, in the order
that README.md gives under "Database", and run `after_restore.sql` once more. Section 7
of `audits/HARDENING_FOLLOWUPS.md` has the day on which each one was applied: take those
from the day of the backup or later. One that is already in the backup does no harm. If
one of them did the damage, leave it out.

```bash
psql "$NEW" -X -v ON_ERROR_STOP=1 -f migrations/<file>
```

## 4. Check that nothing is missing

```bash
psql "$NEW" -XAt -v ON_ERROR_STOP=1 -f restore/catalogue.sql | diff $DUMP/catalogue.txt - ; echo done
```

**Expect** only `done`. A line with `<` was in the old database and is missing in
the new one, a line with `>` is new.

- `extension:` and `role: authenticator` lines belong to Supabase. They may differ.
- `rows:` lines differ when somebody used the site while the backup was made, or when
  you do this step after step 7.
- `right:` or `trigger:` lines: run `restore/after_restore.sql` again.
- Everything that you added in step 3 with a migration shows up too.

No `catalogue.txt`? `python verify_migration.py migrations/*.sql > check.sql`, then
`psql "$NEW" -X -f check.sql`. In a correct database 24 lines say `MISMATCH` and one
`MISSING`, all from files that a later one replaces (README.md, "Verify that a
migration actually applied").

## 5. Set up Auth

In the new project, with `audits/HARDENING_FOLLOWUPS.md` open at section 2. Its
first table has the value of every setting.

1. Authentication, URL Configuration: the Site URL `https://pokefin.ca` and the
   redirect URLs.
2. Authentication, Emails, SMTP Settings: your email server (Resend; the values are in
   the same table, the key is in your password manager). Without it Supabase writes
   only to the members of your own Supabase team, so nobody else can sign up.
3. Authentication, Emails, Templates: the four files of `frontend/emails/`, as in
   section 2a.
4. Authentication, Attack Protection: turn the captcha on, choose Turnstile, paste
   the secret from Cloudflare.
5. Authentication, Providers, Email: "Confirm email" on, at least 12 characters with
   lower case, upper case, digits and symbols.
6. Authentication, Rate Limits: the numbers from the same table.

## 6. Point the site at the new project

In Vercel, open the project, Settings, Environment Variables, and change two values
(Supabase shows both under Settings, API Keys, and under "Connect"):

- `NEXT_PUBLIC_SUPABASE_URL`: the address of the new project
- `NEXT_PUBLIC_SUPABASE_KEY`: its **publishable** key, never the secret one

Then Deployments, the newest one, "Redeploy". The values are built into the site, so
without a new deployment nothing changes.

**Expect** https://www.pokefin.ca/prices to show the products, with prices of the day
the backup was made.

## 7. Point the scraper at the new project

On the laptop, in `~/.config/pokefin/env`, change `SUPABASE_URL` to the new address
and `SUPABASE_SERVICE_ROLE_KEY` to the new project's **secret** key. Then:

```bash
./run_scraper.sh; echo "exit code $?"
```

**Expect** about 20 minutes and `exit code 0`. Prices, sales and exchange rates are
current again. Each product's picture is fetched on its first visit of a day: a
product that already had a price from today when the backup was made gets its picture
tomorrow. Until then the site shows a placeholder where the old project's picture no
longer loads.

If the backup is older than a day, fill the days in between:

```bash
set -a && source ~/.config/pokefin/env && set +a
source venv/bin/activate
python backfill_historical_prices.py --gaps-only
python backfill_sales_volume.py
```

Then let the daily backup take the new project: `./run_backup.sh --setup`.

## 8. Try it as a visitor

1. Sign up with an address you have not used before, open the link in the email and
   look at Account Settings. **Expect** the username you chose. If it is empty, step 3
   was not finished: run `restore/after_restore.sql`, and delete this account.
2. Sign out, and sign in with your old account and your old password. **Expect** your
   portfolio, as it was when the backup was made.
3. Ask for a new password with "Forgot your password?". **Expect** an email whose link
   opens the form.
4. Open a product and look at its chart.

Everybody has to sign in once more. The old passwords work. What members entered
after the backup was made is lost: tell them the day and the time (UTC, both are in the
name of the file). An account that was deleted since then is back, with its old password.
Say that in the same message, so that its owner can delete it again on `/account`. (Not
you in the dashboard: that leaves the email address in the sign-in log.)

Delete the unpacked files (`rm -r $DUMP`). Leave the old project alone for a week if
it still exists, and then delete it.

---

Rehearsed on 2026-12-27 with a copy of the site: a dump made with the commands that
the Supabase CLI (3.8.0) prints with `--dry-run`, loaded into an empty Postgres with
the rights of a new project. Step 4 found no difference. Sign-up, choosing a username,
an old member's sign-in and portfolio, the log of a deleted account and a scraper run
with all pictures worked. `frontend/e2e/restore.test.mjs` repeats the part with the
database on every pull request. Not rehearsed, because it needs a real account: the
Supabase and Vercel dashboards (steps 1, 5 and 6) and the real Supabase Storage.
