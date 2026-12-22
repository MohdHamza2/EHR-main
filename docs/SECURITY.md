# Security

Sanativa holds health records, so this page is written to be checked, not admired. It says what protects the data, where each control lives in the code, and what is **not** protected yet.

**Not a compliance statement.** No one has audited this software against HIPAA, India's DPDP Act, ISO 27001 or any other standard. The controls below are the technical groundwork those frameworks expect; policies, agreements, training, backups and an audit are still yours to do.

## Controls

| Area | What happens | Where |
| --- | --- | --- |
| Sign-in | Email and password against the database only. bcrypt (cost 12). Unknown emails take the same time as wrong passwords. No demo or built-in accounts. | `src/lib/auth/options.ts` |
| Brute force | 5 wrong passwords lock the account for 15 minutes (counted atomically). 20 sign-in posts per address per 15 minutes. | `options.ts`, `src/proxy.ts` |
| Sessions | Signed, http-only cookie. Re-checked against the database on **every** request: deactivation, role change, password change or reset end access at once. Absolute limit 8 hours; browser signs out after 15 idle minutes. | `options.ts`, `src/components/shell.tsx` |
| Temporary passwords | Shown once to the administrator. The holder can do nothing except choose their own password; choosing it ends all their sessions and they sign in again. | `src/server/admin.ts`, `can()` in `src/lib/auth/session.ts` |
| Authorisation | Every service function begins with `authorize(actor, permission)`. Server actions and API routes only reach data through those functions. | `src/server/*`, `src/lib/auth/roles.ts` |
| Roles | Administrator: accounts, audit log, registration details; **no** chart, schedule, messages or export. Front desk: registration and schedule. Medical assistant, nurse, physician: increasing clinical rights; only physicians prescribe, sign notes, acknowledge results, export FHIR. Patient: own record only. | `roles.ts` |
| Patient isolation | Portal functions take the patient id from the session, never from the request. | `ownPatientId()` |
| Audit | Every read, search, list, change, export and AI use on patient data writes an `AuditEvent` with who, what, which patient, when. If the audit write fails the request fails. Sign-ins (success and failure) are logged. Audit text carries no clinical content. | `src/lib/audit.ts` |
| Transparency | Patients see who opened their record. | `/portal/access` |
| Input | zod validation on every service input. No raw SQL except `SELECT 1` in the health check. React escapes output; no `dangerouslySetInnerHTML`. | throughout |
| Browser | Per-request nonce Content-Security-Policy (`script-src 'self' 'nonce-…' 'strict-dynamic'`, `connect-src 'self'`, `frame-ancestors 'none'`), HSTS, `nosniff`, `X-Frame-Options: DENY`, `Cache-Control: no-store`, camera/microphone/geolocation disabled. | `src/proxy.ts`, `next.config.ts` |
| Redirects | Post-sign-in destination must be a same-site path of printable ASCII. | `safeCallbackUrl()` |
| Errors | The browser receives a generic message and a reference; logs record the error type, not its content. | `src/lib/action.ts`, `src/lib/api.ts`, `src/app/error.tsx` |
| Data kept | No SSN or Aadhaar field. Patients are archived, not deleted; archiving closes their portal sign-in. | `prisma/schema.prisma`, `src/server/patients.ts` |
| AI | See [AI.md](AI.md). Local by default; identifiers masked before any non-local call; prompts and answers are not stored, only counts. | `src/lib/ai/*` |
| Secrets | `.env`, validated at start; a placeholder `NEXTAUTH_SECRET` is refused in production. | `src/lib/env.ts` |
| Dependencies | `npm audit`: 0 known vulnerabilities on 22 Dec 2026. CI fails on high-severity advisories. | `.github/workflows/ci.yml` |

## How it was tested

- 90 unit tests, including permissions per role, lockout, callback URL, de-identification.
- `scripts/smoke.mjs`: 36 checks against the running production build, signing in as each role and trying what it must not reach, including the rate limit with a header that used to bypass it.
- By hand: a session dies immediately when the account's password is reset; a temporary-password holder gets 403 from the API and is redirected from every page.
- An independent review (a second AI reviewer reading the code with no knowledge of the author's reasoning) reported 11 findings. What was done with each:

| # | Finding | Outcome |
| --- | --- | --- |
| 1 | Sign-in rate limit skipped by a `next-router-prefetch` header; lockout counter not atomic; client-supplied forwarded address trusted | Fixed: API requests always pass the gate; atomic increment; the last forwarded hop is used. Verified by the smoke test. |
| 2 | An administrator can reset a clinician's password and sign in as them | **Partly open.** Self-reset is blocked and every reset is audited, but see "Administrator trust" below. |
| 3 | Password change did not end other sessions; 8-hour limit could slide | Fixed with a per-account session version checked on every request and an absolute sign-in time. Verified live. |
| 4 | Archived patients kept portal access and their messages vanished | Fixed: archiving deactivates the portal account; schedule lists skip archived patients. |
| 5 | Open redirect using a tab character in `callbackUrl` | Fixed and tested. |
| 6 | Forced password change enforced only by page layouts | Fixed: enforced in `can()`, so it covers every service function. Verified live. |
| 7 | De-identification missed names in Indian scripts, ABHA numbers, addresses | Fixed and tested. Matters only when a non-local model is configured. |
| 8 | Listing patients without a search term, and pending requests, were not audited | Fixed. |
| 9 | A physician could sign another author's draft | Fixed: only the author signs. |
| 10 | Administrators saw visit reasons and override text | Fixed: no schedule permission; audit detail carries no clinical text. |
| 11 | "AI-drafted" mark came from the browser | Fixed: taken from the server's own AI log. |

## Known limits

Read these before using real data.

- **Administrator trust.** Whoever administers accounts can create a clinician account or reset one and use the one-time password to sign in as that person. The reset is in the audit log, the real owner is signed out and finds their password changed, but the software does not prevent it. Closing this needs password delivery to the owner (email/SMS) or a second approver. Until then: few administrators, and someone other than them reviews `user.password.reset` and `user.create` in the audit log.
- **No two-factor sign-in.**
- **Role-wide access.** Any clinician can open any patient's chart (it is audited and visible to the patient). There is no per-patient restriction.
- **Lockout can be used to annoy.** Five wrong passwords lock a known email for 15 minutes.
- **Rate limit is per server process** and trusts the address your reverse proxy appends. Run behind exactly one proxy you control, or adjust `src/proxy.ts`.
- **Encryption at rest and backups** are a database and disk setting, not something this application does.
- **TLS** must be provided by your reverse proxy. The app sends HSTS but does not terminate HTTPS.
- **Audit log is in the same database** as the data. A database administrator can alter it. Ship it to append-only storage for stronger guarantees.
- **The idle timer runs in the browser.** The server-side limit is the 8-hour absolute one.
- **Inline styles are allowed by the CSP** (`style-src 'unsafe-inline'`) because the chart library needs them.
- **The Docker image and CI workflow have not been run.**
- **Free text can still identify someone.** Masking before a non-local AI call covers the identifiers we know and common patterns; a relative's name or a village mentioned in a conversation is not caught. Prefer the local model.

## Reporting a problem

Open a private security advisory on the GitHub repository rather than a public issue.
