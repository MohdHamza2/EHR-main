# Deployment

How to run Sanativa on one server. Read [SECURITY.md](SECURITY.md) and the "Needed before real patients" list in [ROADMAP.md](ROADMAP.md) first: this is a working system on fictional data, not a certified product.

## With Docker (recommended)

1. Install Docker. Copy `docker-compose.yml` and the repository to the server.
2. Create a file named `.env` next to `docker-compose.yml`:

   | Setting | Value |
   | --- | --- |
   | `POSTGRES_PASSWORD` | a long random value (`openssl rand -base64 32`) |
   | `NEXTAUTH_SECRET` | another long random value |
   | `DATA_KEY` | another long random value. **Never change it afterwards**: it protects two-step sign-in secrets, the audit log and the fingerprints of stored images. Keep a copy somewhere safe. |
   | `NEXTAUTH_URL` | the address people will type, for example `https://ehr.myclinic.example` |
   | `FIRST_ADMIN_EMAIL` | the email of the first administrator (needed once, on a new installation) |

3. `docker compose up -d --build`
4. `docker compose logs app` shows the first administrator's one-time password once. Sign in, change it, turn on two-step sign-in, and create the other accounts from Administration. Two-step sign-in is required for staff unless `REQUIRE_STAFF_2FA=false` is set, which the System tab then shows as a warning. Create a second administrator, or a physician, early: from then on a new account, a password reset and removing two-step sign-in each need a second person to confirm (see "Accounts and recovery" below).
   - **Who opens a chart.** As installed, every physician, nurse and medical assistant can open every chart, and each opening is in the audit log. Add `CARE_TEAM_ACCESS=true` to `.env` to limit this to each patient's care team (see [SECURITY.md](SECURITY.md)); the System tab of the administrator's page shows which way it is set. Decide this with the clinicians first: with it on, a clinician with no visit, stay or named tie to a patient is asked for a reason every four hours.
5. `docker compose exec ollama ollama pull qwen3:8b` downloads the default AI model (about 5 GB, once). Without it everything works except the AI drafts.
6. Put a TLS-terminating reverse proxy (Caddy or nginx) in front of port 3000. The app listens only on the server itself.
   - **Scan uploads.** The proxy must allow request bodies of 10 MB on `/api/imaging/upload`, 5 MB on `/api/imaging/upload/piece` and 72 MB on `/api/dicomweb/studies`. nginx allows 1 MB unless told otherwise (`client_max_body_size`); Caddy has no limit unless one is set. **When upgrading from 1.44:** if the rule names `/api/imaging/upload` exactly (`location =`), add `/api/imaging/upload/piece`, or every file over 8 MB fails with "refused on its way to the server". Since 1.45 the upload form sends a large file in pieces of 4 MB, so a staff member's line needs about 112 kbit/s, not 2 Mbit/s. For the imaging interface, let the proxy take the whole request in before it passes it on, as nginx does by default: the app gives up on a request that has not fully arrived within five minutes, which a 64 MB file on a line slower than about 2 Mbit/s cannot manage without that. The proxy should pass the public host name on (`X-Forwarded-Host` or `Host`), since the upload address accepts only requests from this site's own pages.
   - **Memory.** Allow about 1.3 GB above the usual for several large scan files arriving and leaving at once (arithmetic from a measured four times the file's size, not a measurement of the worst case).

The app applies database migrations each time it starts. `GET /api/health` answers `{"status":"ok"}` when the app and database are up; Docker uses it as the health check.

Optional settings, all off when empty: `CLINIC_ADDRESS`, `CLINIC_PHONE` and `CLINIC_REGISTRATION` (printed at the top of prescriptions, visit and discharge summaries and bills; the phone number is also the one a reminder by SMS or WhatsApp tells the patient to call), `HL7_API_KEY` (inbound laboratory interface) and `DICOMWEB_API_KEY` (inbound imaging interface), both described in [INTEROPERABILITY.md](INTEROPERABILITY.md), `AI_STT_URL` and `AI_STT_MODEL` (dictation through any OpenAI-compatible speech service such as a local Whisper server), `AI_VISION_MODEL` (imaging drafts, see [RADIOLOGY.md](RADIOLOGY.md)), `APP_PORT`.

## Accounts and recovery

Since 1.5 no one person can open or take over an account.

- **A new account** cannot sign in until a different administrator or a physician confirms it under *Account requests*. The one-time password is in two halves: the administrator who asked sees the first, the person who confirms sees the second, and the new colleague types both together and then chooses their own password.
- **A forgotten password** is reset the same way: asked for by an administrator, confirmed by a second person, two halves. The old password keeps working until the request is confirmed.
- **A lost phone.** First, the person uses one of their own recovery codes (shown once when two-step sign-in is set up). If they have none, an administrator asks for two-step sign-in to be removed and a second person confirms; the person then sets it up again at next sign-in.
- A request lapses after 72 hours. The person who asked can withdraw it; the second person can refuse it. Every request, confirmation and refusal is in the audit log.
- **Only one administrator and no physician yet** (a new installation): that administrator acts alone, and the audit log records that no second person existed. The older rule still applies there: the same administrator cannot reset both the password and two-step sign-in of one account.
- **An approver account you opened alone does not count as your second person** (since 1.6). If you created an administrator or physician account while no second person existed, that account cannot confirm your requests until someone else has vouched for it: another approver confirms any request for it, or, on the server, `npx tsx --env-file=.env scripts/confirm-account-request.ts <email> --vouch`. Otherwise one person could open a second account and approve themselves.
- **Nobody can be reached to confirm** (the only other administrator has left): on the server, `npx tsx --env-file=.env scripts/confirm-account-request.ts <email>` confirms the open request for that account and prints the second half. `scripts/reset-two-factor.ts <email>` removes two-step sign-in directly. Both need access to the server and both are written to the audit log.

There is no reset by email or SMS: the system sends no messages, so a reset always passes through two members of staff who know the person.

## Optional services on the clinic's own machine

- **Dictation.** Run a speech server that offers `/v1/audio/transcriptions` and set `AI_STT_URL`. With `whisper.cpp`: `whisper-server -m ggml-large-v3-turbo-q5_0.bin -l auto -t <cores> --host 127.0.0.1 --port 8177 --inference-path /v1/audio/transcriptions`, then `AI_STT_URL="http://127.0.0.1:8177/v1"`. No converter is needed: the browser sends plain WAV. `AI_STT_TIMEOUT_MS` (default five minutes) is how long the app waits. Measure it on your own recordings first: `npx tsx --env-file=.env scripts/eval-speech.ts <folder>`.
- **ABHA check.** `ABDM_MODE` is `off`, `mock` (practice) or `sandbox` (needs `ABDM_CLIENT_ID` and `ABDM_CLIENT_SECRET`). See [INTEROPERABILITY.md](INTEROPERABILITY.md).
- **Machine interfaces.** The laboratory (HL7) and imaging (DICOMweb) addresses accept `INTERFACE_MAX_PER_MINUTE` messages a minute (default 120) and answer 429 beyond that.
- **A licensed medicine list.** `npx tsx --env-file=.env scripts/import-cdci.ts <folder>` reads the Common Drug Codes for India files and shows what it would load; add `--write "<source>"` to load them. Names the clinic entered itself are never overwritten.
- **Checking a scanner's files before importing.** `npx tsx scripts/check-dicom-samples.ts <folder>` says, file by file, whether the viewer can read it and why not.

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

## Upgrading to 1.42

1. Stop every running copy of the app before starting the new one. An image filed by an old copy after the new one has started has no fingerprint and is refused.
2. Start the new version. Its first start takes the fingerprint of every image already stored and prints "Taking the fingerprint of N stored image(s)". **The app does not answer until that is done**: seconds for a few hundred images, many minutes for tens of thousands of large scan files. Docker may call the container unhealthy meanwhile; leave it.
3. When it answers, take an audit receipt (Administration, Audit) and keep it outside the server. It is the proof of when fingerprints were first taken.

## If DATA_KEY was lost or changed

With another key no stored image matches its fingerprint, so every image is refused ("could not be matched to the fingerprint taken when it was filed"). Two-step secrets and the audit check are affected too (see above).

1. If you still have the old key, put it back. Nothing else is needed.
2. If it is gone: set `SEAL_SCANS_AGAIN=yes` in `.env`, restart once, and read the log line "Image fingerprints: ...". Then **remove the setting and restart**. While it is set, every start accepts every stored image as it now is.
3. The audit trail keeps two entries of the run, with how many fingerprints did not match. After a key change that is all of them. If the key did **not** change, a number above zero means those files really had changed.

The same setting is the way to accept images an old copy of the app filed during an upgrade.

## Backups

- **Encrypt it:** set `BACKUP_PASSPHRASE` (20 or more characters, in the environment or `.env`). The file is then encrypted with GnuPG (AES-256), the unencrypted dump is deleted, and it is the encrypted file that is restored for the check. Keep a copy of the passphrase away from the server: without it the backup cannot be read. To read one by hand: `gpg --decrypt --output restore.dump sanativa-….dump.gpg`, then `pg_restore`.
- **Schedule it:** on Linux, `0 2 * * * cd /srv/sanativa && BACKUP_KEEP_DAYS=30 bash scripts/backup.sh /var/backups/sanativa >> /var/log/sanativa-backup.log 2>&1` in the service account's crontab; on Windows, a daily Task Scheduler task running `bash scripts/backup.sh` from Git Bash. Then copy the folder to another machine or an encrypted bucket; this project does not do the off-site copy. The schedule itself was not left running on the development machine.
- **Audit receipt:** every run also writes `<backup>.audit-receipt.txt`, one line holding the newest audit entry's number and fingerprint. Keep it with the off-site copy. Pasting it into Administration, Audit log, "Receipt from an earlier check" shows whether any entry up to that one has since been removed or rewritten. Receipts are not deleted with old backups.
- Local PostgreSQL: `bash scripts/backup.sh [folder]` writes one dump file and then proves it: the file is restored into a throwaway database and the row counts are compared. A backup that fails this check is reported and should not be relied on.
- Docker: `docker compose exec -T db pg_dump -U postgres --format=custom --exclude-table-data='"ScanUploadPiece"' sanativa_ehr > sanativa.dump` (the flag leaves out pieces of scan uploads that are still on their way; type it in a POSIX shell such as bash, where the quotes reach `pg_dump` as written), and restore with `pg_restore` into an empty database.

Run it every night from the server's scheduler, keep the files on an encrypted disk, copy them to a second location, and practise a restore. The dump holds patient data and is not encrypted by the script. Back up the `.env` file separately: without `DATA_KEY` the two-step secrets in a restored database cannot be read.

## Not provided

Monitoring and alerting beyond the health address, log shipping, automatic failover, a second site, and the off-site copy of backups. These are on the roadmap and are the operator's responsibility until then.

## What was run

For 1.5.0 (24 December 2026) the image was built again and started with PostgreSQL the same way, under its own project name: all 13 migrations applied on an empty database and the three new tables exist, the health check passed, the first administrator was created once (still one account after a restart), two-step sign-in was required by default, a signed-out visit to the account-requests page was sent to sign-in, and the laboratory interface refused a wrong key (401) and, with the right key, a culture for a patient it could not match (400). The containers and their volume were then removed. The AI container and a TLS proxy were again not run, and nobody signed in to the containerised app.

For 1.4.0 the image was built again and started with PostgreSQL the same way: all 12 migrations applied on an empty database, the health check passed, the first administrator was created once, an unauthenticated page redirected to sign-in, and the laboratory interface refused a wrong key and an unmatched patient. The AI container and a TLS proxy were again not run.

For 1.3.0 the image was built again and started with PostgreSQL on Windows with Docker Desktop: all 10 migrations applied on an empty database, the health check passed, the first administrator was created, the imaging interface refused a wrong key (401) and the laboratory interface was off when no key was set (404). The containers and their volume were then removed. The paragraph below is the fuller 1.2.0 check.

The Docker image was built and started with PostgreSQL on Windows with Docker Desktop: all 7 migrations applied, the health check passed, a first administrator was created exactly once and forced to change the password, and a restart did not create a second one. The Ollama container was not started in that check, and no reverse proxy or TLS was set up.
