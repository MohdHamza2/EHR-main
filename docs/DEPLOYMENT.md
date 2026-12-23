# Deployment

How to run Sanativa on one server. Read [SECURITY.md](SECURITY.md) and the "Needed before real patients" list in [ROADMAP.md](ROADMAP.md) first: this is a working system on fictional data, not a certified product.

## With Docker (recommended)

1. Install Docker. Copy `docker-compose.yml` and the repository to the server.
2. Create a file named `.env` next to `docker-compose.yml`:

   | Setting | Value |
   | --- | --- |
   | `POSTGRES_PASSWORD` | a long random value (`openssl rand -base64 32`) |
   | `NEXTAUTH_SECRET` | another long random value |
   | `DATA_KEY` | another long random value. **Never change it afterwards**: it protects two-step sign-in secrets and the audit log. Keep a copy somewhere safe. |
   | `NEXTAUTH_URL` | the address people will type, for example `https://ehr.myclinic.example` |
   | `FIRST_ADMIN_EMAIL` | the email of the first administrator (needed once, on a new installation) |

3. `docker compose up -d --build`
4. `docker compose logs app` shows the first administrator's one-time password once. Sign in, change it, turn on two-step sign-in, and create the other accounts from Administration. Create a second administrator for a second person: one administrator cannot reset both the password and the two-step sign-in of the same account (if there is only one, `scripts/reset-two-factor.ts` on the server is the way out).
5. `docker compose exec ollama ollama pull qwen3:8b` downloads the default AI model (about 5 GB, once). Without it everything works except the AI drafts.
6. Put a TLS-terminating reverse proxy (Caddy or nginx) in front of port 3000. The app listens only on the server itself.

The app applies database migrations each time it starts. `GET /api/health` answers `{"status":"ok"}` when the app and database are up; Docker uses it as the health check.

Optional settings, all off when empty: `REQUIRE_STAFF_2FA=true` (every staff account must set up two-step sign-in), `HL7_API_KEY` (inbound laboratory interface) and `DICOMWEB_API_KEY` (inbound imaging interface), both described in [INTEROPERABILITY.md](INTEROPERABILITY.md), `AI_STT_URL` and `AI_STT_MODEL` (dictation through any OpenAI-compatible speech service such as a local Whisper server), `AI_VISION_MODEL` (imaging drafts, see [RADIOLOGY.md](RADIOLOGY.md)), `APP_PORT`.

## Without Docker

Node.js 22 or later and PostgreSQL 17 or 18 (the versions it was run on). Fill in `.env` from `.env.example` (including `DATA_KEY` and, on a new database, `FIRST_ADMIN_EMAIL`), then:

```
npm ci
npm run db:deploy
npm run build
npm start
```

## Upgrading from 1.1

`DATA_KEY` is now required in production. Set it to the value `NEXTAUTH_SECRET` has now, so stored two-step secrets and audit fingerprints stay readable. Then deploy as usual; the new tables are added by the migration at start-up. A demo database gets wards, a price list and stock from `npm run db:seed`.

## Backups

- **Encrypt it:** set `BACKUP_PASSPHRASE` (20 or more characters, in the environment or `.env`). The file is then encrypted with GnuPG (AES-256), the unencrypted dump is deleted, and it is the encrypted file that is restored for the check. Keep a copy of the passphrase away from the server: without it the backup cannot be read. To read one by hand: `gpg --decrypt --output restore.dump sanativa-….dump.gpg`, then `pg_restore`.
- **Schedule it:** on Linux, `0 2 * * * cd /srv/sanativa && BACKUP_KEEP_DAYS=30 bash scripts/backup.sh /var/backups/sanativa >> /var/log/sanativa-backup.log 2>&1` in the service account's crontab; on Windows, a daily Task Scheduler task running `bash scripts/backup.sh` from Git Bash. Then copy the folder to another machine or an encrypted bucket; this project does not do the off-site copy. The schedule itself was not left running on the development machine.
- **Audit receipt:** every run also writes `<backup>.audit-receipt.txt`, one line holding the newest audit entry's number and fingerprint. Keep it with the off-site copy. Pasting it into Administration, Audit log, "Receipt from an earlier check" shows whether any entry up to that one has since been removed or rewritten. Receipts are not deleted with old backups.
- Local PostgreSQL: `bash scripts/backup.sh [folder]` writes one dump file and then proves it: the file is restored into a throwaway database and the row counts are compared. A backup that fails this check is reported and should not be relied on.
- Docker: `docker compose exec -T db pg_dump -U postgres --format=custom sanativa_ehr > sanativa.dump`, and restore with `pg_restore` into an empty database.

Run it every night from the server's scheduler, keep the files on an encrypted disk, copy them to a second location, and practise a restore. The dump holds patient data and is not encrypted by the script. Back up the `.env` file separately: without `DATA_KEY` the two-step secrets in a restored database cannot be read.

## Not provided

Monitoring and alerting beyond the health address, log shipping, automatic failover, a second site, and the off-site copy of backups. These are on the roadmap and are the operator's responsibility until then.

## What was run

For 1.4.0 the image was built again and started with PostgreSQL the same way: all 12 migrations applied on an empty database, the health check passed, the first administrator was created once, an unauthenticated page redirected to sign-in, and the laboratory interface refused a wrong key and an unmatched patient. The AI container and a TLS proxy were again not run.

For 1.3.0 the image was built again and started with PostgreSQL on Windows with Docker Desktop: all 10 migrations applied on an empty database, the health check passed, the first administrator was created, the imaging interface refused a wrong key (401) and the laboratory interface was off when no key was set (404). The containers and their volume were then removed. The paragraph below is the fuller 1.2.0 check.

The Docker image was built and started with PostgreSQL on Windows with Docker Desktop: all 7 migrations applied, the health check passed, a first administrator was created exactly once and forced to change the password, and a restart did not create a second one. The Ollama container was not started in that check, and no reverse proxy or TLS was set up.
