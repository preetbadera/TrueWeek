# TrueWeek

**Make room for what matters.**

> **Your week just broke. TrueWeek shows you what it will cost to fix it.**

TrueWeek is a realistic weekly planner for college students across **every academic discipline**. When classes, shifts, and unexpected disruptions overload a week, TrueWeek locks non-negotiable commitments, balances coursework and ongoing goals fairly, shows honest shortfalls, and recovers through **Week Rescue** — where *cost* means trade-offs in **time, goals, and commitments** (never money). Try the live preview at **[https://preview-4hyk--trueweek.amplify.app](https://preview-4hyk--trueweek.amplify.app)**.

---

## How to Use TrueWeek

1. Open the live preview at [https://preview-4hyk--trueweek.amplify.app](https://preview-4hyk--trueweek.amplify.app).
2. Continue in guest mode (saved in your browser) or create an email/password account for cloud sync.
3. Set your weekly availability, rest days, breaks, and locked classes or shifts.
4. Add your coursework, projects, deadlines, and ongoing goals with flexible, minimum, or fixed targets.
5. Generate your weekly plan (or load the built-in sample week to try it immediately).
6. Open **Week Rescue** when plans change to compare recovery options and apply one with safe Undo/Re-apply.
7. Mark ended activity sessions **Done** or **Missed** to keep progress and shortfalls honest.

---

## Architecture

```mermaid
flowchart TD
  Student["Student (Browser)"] --> UI["Next.js App (Pages & UI)"]
  UI <-->|"Guest persistence"| Local["Browser localStorage"]
  UI --> Actions["Server Actions & Dual-Mode Service"]
  Actions -->|"Plan & Week Rescue"| Engine["Deterministic Scheduler (src/lib/scheduler)"]
  Actions -->|"Cloud: verify session"| Auth["Amplify Gen 3 Auth (createServerAuth.getUser)"]
  Actions -->|"Cloud: transactional, user-scoped"| Repo["PostgreSQL Repository (src/lib/db)"]
  Repo --> DB["PostgreSQL 17 (9 RLS Tables)"]
```

- **Shared deterministic core:** Normal planning and **Week Rescue** both run through the same pure TypeScript engine (`src/lib/scheduler/*`), invoked server-side via Next.js Server Actions.
- **Guest path:** Cookie-less guests run statelessly with zero database access and persist state in browser `localStorage` (working even if the auth backend is unavailable).
- **Cloud path:** Authenticated requests verify the HTTP-only session cookie via Amplify Gen 3 Auth (`createServerAuth().getUser()`), enforce `user_id` scoping and server-clock checks, and commit schedules, progress, rescue events, and history atomically in PostgreSQL 17.

---

## Core Features

- **Balanced Weekly Planning** — Three deterministic passes lock commitments and breaks first, protect fixed targets and minimum floors second, and distribute remaining flexible effort third with round-robin fairness.
- **Current-Week Cutoff & 15-Minute Start Alignment** — Current-week planning and regeneration never place new sessions in elapsed time (preserving completed, historical, and unaffected sessions), and newly generated flexible sessions align forward to **15-minute boundaries** (`1:16 PM → 1:30 PM`, `1:37 PM → 1:45 PM`, `2:08 PM → 2:15 PM`) without shifting existing or preserved sessions.
- **Availability & Locked Commitments** — Configure daily open hours, rest days, weekly/daily caps, and protected breaks. Lectures, labs, seminars, exams, work shifts, appointments, and linked overnight commitments remain strictly locked.
- **Activities, Goals & Explicit Check-ins** — Minute or output-count targets (`fixed`, `minimum`, `flexible`; `daily`, `weekly`, `total`) with deadlines and preferences. Eligible ended activity sessions show **Done** / **Missed** controls (never on fixed commitments, breaks, or upcoming sessions; server-clock enforced in cloud mode). Progress separates **Completed**, **Upcoming**, **Needs check-in**, **Missed**, **Rescheduled**, and **Recovered** — unfinished work never inflates `Completed %`, and direct **Missed** check-ins update shortfalls immediately.
- **Week Rescue & Direct Missed Recovery** — Describe a disruption, optionally block a future time window (unticked by default), or recover directly missed sessions (unresolved misses preselected; unconfirmed ended unchecked). The centred modal shows up to three plain-English choices (`Recommended` when available) with expandable detailed trade-offs, exact attribution (`movedSessions` / `addedSessions`), preserved missed history, and duplicate-recovery blocking.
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
│       └── scheduler/                     # types, validate, availability, engine, rescue, missed-recovery, history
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

- **Repository:** [https://github.com/preetbadera/TrueWeek](https://github.com/preetbadera/TrueWeek) (`main` at `922c27d40f1e5d29983abaa9c2743710c90dea78`).
- **Live Preview (`hokmvkziie`, `ap-southeast-2`, deployed from `3e3ad47`):** [https://preview-4hyk--trueweek.amplify.app](https://preview-4hyk--trueweek.amplify.app) — backend **`READY`** (`/health` HTTP `200`), `1 applied, 0 pending` migrations, `db lint`: **`0` findings**. *Note: `hokmvkziie` does not yet include newer commits on `main` (`9c3be8c`, `96fc9c6`, and `922c27d`).*
  - **Verified live on `hokmvkziie` (read-only guest audit):** `/`, `/sign-in`, `/sign-up`, and `/planner` return HTTP `200`; `0` console/hydration/CSP/page errors; mobile `390×844` zero page-level overflow; current-week planning avoids elapsed time; blocked-time checkbox starts unticked with a future default; all 10/10 generated flexible sessions aligned to exact **15-minute boundaries** (for example, during that audit at `1:43 PM` local time, the first generated session started at `1:45 PM`).
  - **Verified on earlier previews:** Authenticated cloud persistence/account flows and raw HTTP headers (`it5pfwrl6a`); direct `Missed` shortfall tracking, `Done` persistence, and Week Rescue Undo/Re-apply (`jquvd2klkp`). Authenticated cloud UI flows have not yet been re-run live on `hokmvkziie`.
- **Proof Screenshots:** Seven screenshots (`01`–`07`) are committed under `docs/proof/` (skill setup, landing page, Week Rescue section, planner overview, 7-day calendar, Week Rescue modal, and live Amplify preview deployment).
- **Locally verified (`922c27d`):** `tsc --noEmit` (`0` errors, including on a clean clone without `.next/` or `next-env.d.ts`) · `npm run lint` (`0` errors, `0` warnings) · `test:scheduler` **80/80** (24 suites) · `test:db` **20/20** (5 suites) · `npm run build` (passed).
- **Production:** Untouched (no URL, no active deployment, `Deploy on push` disabled). Pending items before any production launch: preview redeploy for `main`, upstream `better-auth` fix watch, optional nonce-based CSP, preview web access logging, and optional authenticated smoke test on preview.

---

## Documentation & License

- [`docs/architecture/data-model.md`](docs/architecture/data-model.md) — Approved scheduling engine data model, balanced allocation, recovery cost formula, `ConstraintsFingerprint`, and Undo/Re-apply rules.
- Licensed under the **MIT License** — see [LICENSE](LICENSE).
