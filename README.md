# TrueWeek – Make Room for What Matters.

> **Your week just broke. TrueWeek shows you what it will cost to fix it.**

TrueWeek is a realistic weekly planner for college students across **every academic discipline**. When classes, shifts, and unexpected disruptions overload a week, TrueWeek locks non-negotiable commitments, balances coursework and ongoing goals fairly, and shows honest shortfalls. Use **Can I Say Yes?** to preview a new commitment before accepting it, or **Week Rescue** to recover after plans break — where *cost* means trade-offs in **time, goals, and commitments** (never money).

---

## Hackathon Submission

- **Live application (preview):** [https://preview-4hyk--trueweek.amplify.app](https://preview-4hyk--trueweek.amplify.app)
- **GitHub repository:** [https://github.com/preetbadera/TrueWeek](https://github.com/preetbadera/TrueWeek)
- **Demo video:** [https://youtu.be/TN7yJU5ijMM](https://youtu.be/TN7yJU5ijMM)
- **Published AWS Builder Center article:** [https://builder.aws.com/content/3OKcnT6clC4dpKvmMuFaiXGo572/trueweek-make-room-for-what-matters](https://builder.aws.com/content/3OKcnT6clC4dpKvmMuFaiXGo572/trueweek-make-room-for-what-matters)
- **Deployment details:** AWS Amplify Gen 3 · App `trueweek` · Region `ap-southeast-2` · Preview deployment ID `ohe0eqzrcv` · Branch `source-upload` *(preview deployment only — production has not been deployed)*
- **Category:** Daily Life Enhancement (`#daily-life-enhancement`)

---

## How to Use TrueWeek

1. Open the live preview application linked above.
2. Continue in guest mode (saved in your browser) or create an email/password account for cloud sync.
3. Set your weekly availability, rest days, breaks, and locked classes or shifts.
4. Add your coursework, projects, deadlines, and ongoing goals with flexible, minimum, or fixed targets.
5. Generate your weekly plan (or load the built-in sample week to try it immediately).
6. Use **Can I say yes?** before accepting a new commitment to preview whether it fits and what trade-offs it creates (nothing is saved or changed).
7. Open **Week Rescue** after plans break or sessions are missed to compare recovery options and apply one with safe Undo/Re-apply.
8. Mark ended activity sessions **Done** or **Missed** to keep progress and shortfalls honest.

---

## Architecture

```mermaid
flowchart TD
  Student["Student (Browser)"] --> UI["Next.js App (Pages & UI)"]
  UI <-->|"Guest persistence"| Local["Browser localStorage"]
  UI --> Actions["Server Actions & Dual-Mode Service"]
  Actions -->|"Plan, Rescue & What-If"| Engine["Deterministic Scheduler (src/lib/scheduler)"]
  Actions -->|"Cloud: verify session"| Auth["Amplify Gen 3 Auth (createServerAuth.getUser)"]
  Actions -->|"Cloud: transactional, user-scoped"| Repo["PostgreSQL Repository (src/lib/db)"]
  Repo --> DB["PostgreSQL 17 (9 RLS Tables)"]
```

- **Shared deterministic core:** Normal planning, **Week Rescue**, and **Can I Say Yes?** all run through the same pure TypeScript engine (`src/lib/scheduler/*`), invoked server-side via Next.js Server Actions in cloud mode.
- **Guest path:** Cookie-less guests run statelessly with zero database access, persist state in browser `localStorage`, and run **Can I Say Yes?** directly in the browser (working even if the auth backend is unavailable).
- **Cloud path:** Authenticated requests verify the HTTP-only session cookie via Amplify Gen 3 Auth (`createServerAuth().getUser()`), enforce `user_id` scoping and server-clock checks, and commit schedules, progress, rescue events, and history atomically in PostgreSQL 17.

---

## Core Features

- **Balanced Weekly Planning** — Three deterministic passes lock commitments and breaks first, protect fixed targets and minimum floors second, and distribute remaining flexible effort third with round-robin fairness.
- **Current-Week Cutoff & 15-Minute Start Alignment** — Current-week planning and regeneration never place new sessions in elapsed time (preserving completed, historical, and unaffected sessions), and newly generated flexible sessions align forward to **15-minute boundaries** (`1:16 PM → 1:30 PM`, `1:37 PM → 1:45 PM`, `2:08 PM → 2:15 PM`) without shifting existing or preserved sessions.
- **Availability & Locked Commitments** — Configure daily open hours, rest days, weekly/daily caps, and protected breaks. Lectures, labs, seminars, exams, work shifts, appointments, and linked overnight commitments remain strictly locked.
- **Activities, Goals & Explicit Check-ins** — Minute or output-count targets (`fixed`, `minimum`, `flexible`; `daily`, `weekly`, `total`) with deadlines and preferences. Eligible ended activity sessions show **Done** / **Missed** controls (never on fixed commitments, breaks, or upcoming sessions; server-clock enforced in cloud mode). Progress separates **Completed**, **Upcoming**, **Needs check-in**, **Missed**, **Rescheduled**, and **Recovered** — unfinished work never inflates `Completed %`, and direct **Missed** check-ins update shortfalls immediately.
- **Can I Say Yes? (Preview Before Accepting)** — Before committing to a new class, shift, or event, preview whether it fits inside the active week (optional title, type, and travel/buffer minutes). Returns one of three plain-English verdicts (**Yes, it fits**, **Yes, with trade-offs**, or **Can't fit cleanly**) with exact moved-session details (or **Moves nothing**), outside-availability trade-off overhang vs. non-negotiable `ProtectedBreak` / fixed-commitment hard conflicts, deadline risks, open-time cost, and bounded verified **Better time** suggestions (never auto-added). Strictly read-only: never saves a commitment or modifies your schedule, history, or Undo stack. Guests run the pure browser-safe engine locally; authenticated users call `simulateCommitmentAction` with server-side SHA-256 fingerprint, IANA timezone, and stale-baseline checks.
- **Week Rescue & Direct Missed Recovery (Recover After Disruptions)** — Distinct from **Can I Say Yes?**, **Week Rescue** fixes a week after plans break: describe a disruption, optionally block a future time window (unticked by default), or recover directly missed sessions (unresolved misses preselected; unconfirmed ended unchecked). The centred modal shows up to three plain-English choices (`Recommended` when available) with expandable detailed trade-offs, exact attribution (`movedSessions` / `addedSessions`), preserved missed history, and duplicate-recovery blocking.
- **Safe Undo & Re-apply** — Full snapshots carry a canonical SHA-256 `constraintsFingerprint` and monotonically increasing versions (`v1 → v2 → v3 → …`). Undo/Re-apply restores statuses, `missedMinutes`, and recovery state symmetrically while rejecting stale restores.
- **Guest Mode & Explicit Cloud Import** — Start immediately in guest mode or sign in with email/password. Signing in with existing local data never auto-imports or overwrites; students preview and explicitly confirm importing into an empty account or replacing an existing cloud plan atomically.
- **Guided First-Time Setup** — Optional four-step onboarding with a discipline-neutral sample week preset.

---

## Technology Stack

Verified from [`package.json`](package.json), [`amplify.jsonc`](amplify.jsonc), and [`next.config.ts`](next.config.ts):

- **Frontend:** Next.js `16.5.3` (App Router, Turbopack), React `19.3.1`, TypeScript `^5`, Tailwind CSS `4.3.3`, ESLint `^10`
- **Scheduling Engine:** Pure deterministic TypeScript (`src/lib/scheduler/`), Node.js built-in test runner
- **Hosting & Backend:** AWS Amplify Gen 3 (`@aws-amplifygen3/adapter-nextjs` `^1.1.1`)
- **Database & Auth:** Managed PostgreSQL 17 (`@aws-amplifygen3/db-js` `^1.0.0`, `pg` `^8.23.1`, 9 RLS-protected tables) and Amplify Gen 3 Auth (`emailAndPassword`, `@aws-amplifygen3/auth-js` `^1.0.0`)

---

## Project Structure

```text
├── amplify.jsonc                          # Amplify Gen 3 build, deploy & auth config
├── migrations/
│   └── 20261228080959_init_trueweek_schema.sql  # 9-table PostgreSQL schema with RLS & grants
├── docs/architecture/data-model.md        # Approved data model, scoring & fingerprint rules
├── scripts/                               # run-scheduler-tests.mjs, run-db-tests.mjs
├── src/
│   ├── app/                               # /, /planner, /sign-in, /sign-up, /account, /api/auth/session
│   ├── components/                        # Landing page, auth UI & planner workspace
│   └── lib/
│       ├── auth/                          # Server session boundary & shared validation
│       ├── db/                            # @aws-amplifygen3/db-js pool & transactional repository
│       ├── planner/                       # Format, storage, session-status, cloud-service, import logic
│       └── scheduler/                     # types, validate, availability, engine, rescue, missed-recovery, what-if, history
└── tests/                                 # scheduler/ & db/ test suites
```

---

## Local Setup & Testing

**Prerequisites:** Node.js (`npm`), Docker (Linux containers), and AWS CLI with `aws amplifygen3`.

```bash
npm install                   # Install dependencies (use npm ci for reproducible builds)
aws amplifygen3 local run     # Start local PostgreSQL 17, auth, migrations & Next.js dev server
aws amplifygen3 local stop    # Stop local stack while keeping data
```

Local URLs: App `http://localhost:3000` · Backend `http://localhost:3001` · Mail UI `http://localhost:8025` · DB GUI `http://localhost:54323`. *(Running `npm run dev` alone supports guest mode with `localStorage`; auth and PostgreSQL require `aws amplifygen3 local run`.)*

```bash
npx --no-install tsc --noEmit # TypeScript check
npm run lint                  # ESLint
npm run test:scheduler        # Scheduler & history tests (no Docker required)
npm run test:db               # Local PostgreSQL repository, cloud & import tests (requires local stack)
npm run build                 # Production build (restart local run afterward if running)
```

---

## Environment Configuration & Deployment

No custom secrets or `NEXT_PUBLIC_*` variables are required. `AMPLIFY_BACKEND_URL` and `AMPLIFY_BACKEND_PUBLISHABLE_KEY` (plus runtime DB variables `AMPLIFY_BACKEND_BRANCH_ARN`, `AMPLIFY_DATABASE_HOST`, `AMPLIFY_DATABASE_PORT`, `AMPLIFY_DATABASE_NAME`) are injected automatically by `aws amplifygen3 local run` locally and by Amplify Gen 3 in cloud environments. Never commit `.secrets/`, `.env*`, or `amplify.local.json`, and do not set `DATABASE_URL`.

- **Config:** `ap-southeast-2`, app `trueweek`, [`amplify.jsonc`](amplify.jsonc) (`npm ci`, `npx @aws-amplifygen3/adapter-nextjs`, `.amplify`). `.amplifyignore` excludes `/docs/`.
- **Preview vs. Production:** `preview` (default, `source-upload` branch) is isolated at `https://preview-4hyk--trueweek.amplify.app`. `production` has its own isolated backend and has **not** been deployed yet.

```bash
aws amplifygen3 app list --region ap-southeast-2
npm run build
aws amplifygen3 deploy --region ap-southeast-2
aws amplifygen3 migration list --env preview --region ap-southeast-2
aws amplifygen3 db lint --env preview --region ap-southeast-2
```

---

## Known Limitations

- **No AI or timetable OCR/PDF import yet** — Commitments and activities are entered manually; no Amazon Bedrock integration exists.
- **Single-week UI focus** — The PostgreSQL schema is multi-week-ready (`week_start_date`), while the UI manages one week at a time.
- **No custom SMTP / email verification sender** — Uses Amplify Gen 3 default email/password settings.
- **Phone-number auth disabled** — `npm audit --omit=dev` flags a transitive high-severity `better-auth` advisory (`GHSA-q747-mqgr-4gh7`, no upstream fix yet) via `@aws-amplifygen3/auth-js`. Phone auth is not enabled; monitor for an upstream update.
- **Static CSP uses `'unsafe-inline'`** — `next.config.ts` sets CSP (`frame-ancestors 'none'`, `upgrade-insecure-requests` on HTTPS), `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, `Referrer-Policy`, and `Permissions-Policy` (verified live on `it5pfwrl6a`, without `'unsafe-eval'` or localhost WebSockets). Static `headers()` cannot issue per-request nonces without forcing dynamic rendering on `/`.
- **Free-plan idle pause** — Amplify Gen 3 backends pause after 7 days of inactivity (`aws amplifygen3 backend resume`).
- **Database tests target local Docker stack** — `npm run test:db` runs against local PostgreSQL 17, not the live cloud DB.
- **Intentional history-safety boundary for direct calendar check-ins** — By design, direct **Done** or **Missed** check-ins clear previous Undo/Re-apply snapshots so an older schedule restoration cannot overwrite newer recorded progress.

---

## Project Status

- **Repository:** `main` at `6bb2dc9e85b1c4ddc90c5e78883b17fbfb406cfc` (linked in **Hackathon Submission** above).
- **Live Preview (`ohe0eqzrcv`, `ap-southeast-2`, branch `source-upload`, deployed from `6bb2dc9`):** backend **`READY`** (`/health` HTTP `200`), `1 applied, 0 pending` migrations (latest migration run: `SUCCEEDED`, `0 applied, 1 skipped`).
  - **Verified live on `ohe0eqzrcv` (guest mode):** `/`, `/sign-in`, `/sign-up`, and `/planner` return HTTP `200`; `0` console/hydration/CSP/page errors; mobile `390×844` zero horizontal overflow; **Can I Say Yes?** executes browser-side with `0` network requests and verifies outside-availability overhang (`Yes, with trade-offs`), non-negotiable `ProtectedBreak` and fixed-commitment hard conflicts (`Can't fit cleanly`), exact `What moves` details, `Moves nothing`, verified `Better time` suggestions, single past-time alert, preview-only disclaimer, and zero persistence after reload; **Week Rescue** generates 3 plain-English options without raw `Cost score`.
  - **Verified on earlier previews:** Authenticated cloud **Can I Say Yes?** smoke test (`24ow4f7kn5`, `authenticated_ready`, `simulateCommitmentAction` `POST /planner` HTTP `200`, unchanged after reload; stale-baseline live testing and persistent cloud-save testing intentionally not performed); current-week cutoff, unticked future blocked-time default, and 15-minute start alignment (`hokmvkziie`, e.g. historical audit example `1:43 PM → 1:45 PM`, plus `db lint`: `0` findings); authenticated cloud persistence/account flows and raw HTTP headers (`it5pfwrl6a`); direct `Missed` shortfall tracking, `Done` persistence, and Week Rescue Undo/Re-apply (`jquvd2klkp`).
- **Proof Screenshots:** Nine screenshots (`01`–`09`) are committed under `docs/proof/`: Amplify skill installation (`01`), landing page (`02`), planner calendar (`03`), Week Rescue modal (`04`), earlier Amplify preview deployment (`05`), Week Rescue section (`06`), planner overview (`07`), the locally captured **Can I Say Yes?** modal with exact moved sessions and verified **Better time** suggestion (`08`), and genuine PowerShell proof of AWS Amplify skill usage (`09`).
- **AWS Amplify Skill Usage Log:** [`docs/proof/10-amplify-skill-agent-usage.md`](docs/proof/10-amplify-skill-agent-usage.md) — Redacted execution log (not a screenshot) documenting the coding agent loading `aws-amplify/SKILL.md`, reading the relevant reference instructions (`core-env.md`, `backend-migrations-applied.md`), following the Amplify Gen 3 workflow, performing read-only preview and production deployment checks, and confirming active preview deployment `ohe0eqzrcv` (`1 applied, 0 pending` migrations) with zero production deployments.
- **Locally integration-tested (`6bb2dc9`):** `tsc --noEmit` (`0` errors) · `npm run lint` (`0` errors, `0` warnings) · `test:scheduler` **98/98** (25 suites) · `test:db` **26/26** (6 suites, including stale-baseline, fingerprint, timezone, isolation, and zero-write PostgreSQL 17 checks) · `npm run build` (passed). Clean-clone `tsc --noEmit` without `.next/` or `next-env.d.ts` was verified earlier at `96fc9c6`.
- **Production:** Untouched (no URL, no active deployment, `Deploy on push` disabled). Pending items before any production launch: authenticated smoke check on `ohe0eqzrcv`, upstream `better-auth` fix watch, optional nonce-based CSP, preview web access logging, and optional persistent cloud-save smoke check on a dedicated test account.

---

## Documentation & License

- [`docs/architecture/data-model.md`](docs/architecture/data-model.md) — Approved scheduling engine data model, balanced allocation, recovery cost formula, `ConstraintsFingerprint`, and Undo/Re-apply rules.
- [`docs/submission/aws-builder-center-article.md`](docs/submission/aws-builder-center-article.md) — Repository copy of the published AWS Builder Center article.
- Licensed under the **MIT License** — see [LICENSE](LICENSE).
