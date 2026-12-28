# TrueWeek

**Make room for what matters.**

> **Your week just broke. TrueWeek shows you what it will cost to fix it.**

TrueWeek is a realistic weekly planner for college students across **every academic discipline**. Instead of pretending everything fits into an overloaded week, TrueWeek locks non-negotiable classes and shifts, balances coursework and ongoing goals fairly, surfaces honest shortfalls when time runs out, and helps recover calmly through **Week Rescue** — where *cost* means real trade-offs in **time, goals, and commitments** (never money).

---

## Core Features

- **Balanced Weekly Planning** — A deterministic TypeScript scheduling engine ([`src/lib/scheduler/`](src/lib/scheduler/)) allocates time in three passes: fixed commitments and protected breaks first, fixed targets and minimum floors second, and remaining flexible effort third, with round-robin fairness so ongoing goals are not starved by urgent deadlines.
- **Availability & Fixed Commitments** — Configure daily open hours (Monday–Sunday), preferred rest days, weekly/daily caps, inter-session breaks, and protected breaks. Keep lectures, labs, seminars, exams, work shifts, appointments, and overnight (midnight-split, linked-segment) commitments strictly locked so they are never moved automatically.
- **Activities, Goals & Progress Tracking** — Manage discipline-neutral activities with minute-based or output-count targets (`fixed`, `minimum`, or `flexible` modes; `daily`, `weekly`, or `total` periods), deadlines, priorities, session preferences, and recorded progress.
- **Week Rescue** — Describe an unexpected disruption (with an optional blocked time window), and TrueWeek calculates realistic recovery options using the deterministic engine. A centred recovery modal presents up to three plain-English choices (including the engine's `Recommended` option when available) with single-option selection and an optional expandable **See detailed trade-offs** view.
- **Safe Undo & Re-apply** — Schedule history stores full snapshots with a canonical SHA-256 `constraintsFingerprint` covering every scheduling-relevant input and active blocked window. Schedule version numbers strictly increase (`v1 → v2 → v3 → …`), and stale restorations are rejected rather than overwriting newer commitments, goals, or progress.
- **Guest Mode & Authenticated Cloud Persistence** — Start immediately in guest mode with browser `localStorage` persistence, or sign up / sign in with email and password for PostgreSQL persistence via HTTP-only server-verified sessions.
- **Explicit Guest-to-Cloud Import** — Signing in with existing local guest data never auto-imports or overwrites either side. Students review a side-by-side preview and explicitly confirm importing into an empty account or replacing an existing cloud plan (with deterministic per-user UUID mapping in an atomic transaction).
- **Guided First-Time Setup** — Optional four-step onboarding (Availability, Fixed Commitments, Goals & Activities, Generate First Plan) with a discipline-neutral sample week preset.

---

## Technology Stack

Verified from [`package.json`](package.json), [`amplify.jsonc`](amplify.jsonc), and [`next.config.ts`](next.config.ts):

| Layer | Technology |
|---|---|
| **Framework & UI** | Next.js `16.5.3` (App Router, Turbopack), React `19.3.1`, TypeScript `^5`, Tailwind CSS `4.3.3` |
| **Scheduling Engine** | Pure deterministic TypeScript modules (`src/lib/scheduler/`), tested with Node.js built-in test runner |
| **Hosting & Backend** | AWS Amplify Gen 3 (`@aws-amplifygen3/adapter-nextjs` `^1.1.1`) |
| **Database** | Managed PostgreSQL 17 via `@aws-amplifygen3/db-js` `^1.0.0` and `pg` `^8.23.1` (9 multi-week-ready tables with Row Level Security) |
| **Authentication** | AWS Amplify Gen 3 Auth (`emailAndPassword` enabled) via `@aws-amplifygen3/auth-js` `^1.0.0`, HTTP-only cookies verified server-side with `createServerAuth().getUser()` |
| **Client SDKs** | `@aws-amplifygen3/backend-client-js` `^1.0.0`, `@aws-amplifygen3/postgrest-js` `^1.0.0` |
| **Linting** | ESLint `^10` with `eslint-config-next` `16.5.3` |

---

## Project Structure

```text
├── amplify.jsonc                          # Amplify Gen 3 build, deploy, and auth configuration
├── migrations/
│   └── 20261228080959_init_trueweek_schema.sql  # 9-table PostgreSQL schema with RLS and grants
├── docs/
│   └── architecture/data-model.md         # Approved scheduling engine & Week Rescue data model
├── scripts/
│   ├── run-scheduler-tests.mjs            # Zero-dependency runner for scheduler unit & integration tests
│   └── run-db-tests.mjs                   # Runner for local PostgreSQL repository/CRUD/import tests
├── src/
│   ├── app/                               # Next.js App Router pages (/, /planner, /sign-in, /sign-up, /account, /api/auth/session)
│   ├── components/                        # Landing page, auth UI, and planner workspace components
│   └── lib/
│       ├── auth/                          # Server session boundary & shared validation
│       ├── db/                            # @aws-amplifygen3/db-js pool & transactional repository
│       ├── planner/                       # Formatting helpers, storage, dual-mode cloud service, import logic
│       └── scheduler/                     # types, validate, availability, engine, rescue, history
└── tests/
    ├── scheduler/                         # Deterministic scheduler & history test suites
    └── db/                                # Local PostgreSQL repository, cloud-service, & import tests
```

---

## Local Setup

### Prerequisites

- **Node.js** (with `npm`)
- **Docker** (running Linux containers — required for the local Amplify Gen 3 PostgreSQL 17 and Auth stack)
- **AWS CLI** with the `aws amplifygen3` command available

### 1. Install Dependencies

```bash
npm install
```

*(For clean reproducible installs matching CI/Amplify builds, use `npm ci`.)*

### 2. Start the Local Backend & Next.js Dev Server

This repository already includes `amplify.jsonc` and `migrations/`, so you do **not** need to re-run `local init`. With Docker running, start the local stack and dev server together:

```bash
aws amplifygen3 local run
```

This starts the local PostgreSQL 17 database, applies `migrations/`, starts the local auth service, injects local backend environment variables into the dev server, and runs Next.js on `http://localhost:3000`.

Verified local service URLs:

| Service | Local URL |
|---|---|
| TrueWeek Web App | `http://localhost:3000` |
| Local Amplify Backend Endpoint | `http://localhost:3001` |
| Local Mail UI | `http://localhost:8025` |
| Local Database GUI | `http://localhost:54323` |

To stop the local stack while keeping local data:

```bash
aws amplifygen3 local stop
```

*(Note: Running `npm run dev` alone starts only the frontend; cookie-less guest mode still works using browser `localStorage` and stateless server actions even when the backend is unconfigured or unavailable, while authentication and PostgreSQL persistence require `aws amplifygen3 local run`.)*

---

## Testing & Verification Commands

All commands below match [`package.json`](package.json):

```bash
# TypeScript type check
npx --no-install tsc --noEmit

# ESLint
npm run lint

# Scheduler & history tests (no Docker required)
npm run test:scheduler

# PostgreSQL repository, dual-mode service, import & CRUD tests (requires local stack running)
npm run test:db

# Production build
npm run build
```

> If `aws amplifygen3 local run` is running when you execute `npm run build`, restart `local run` afterward so the dev server reloads a fresh Next.js build manifest.

---

## Environment Configuration

TrueWeek keeps authentication and database access **strictly server-side** and requires **no custom secrets or `NEXT_PUBLIC_*` variables** in the current setup:

- `AMPLIFY_BACKEND_URL` — Backend endpoint URL read server-side by authentication (`src/lib/auth/server.ts`) and local `@aws-amplifygen3/db-js` connections.
- `AMPLIFY_BACKEND_PUBLISHABLE_KEY` — Publishable API key passed server-side in `apikey` headers to the Amplify Gen 3 auth endpoint.

Both variables are **automatically injected** by `aws amplifygen3 local run` locally and by AWS Amplify Gen 3 during cloud deployments. On deployed environments, `@aws-amplifygen3/db-js` also reads the Amplify-injected runtime connection variables (`AMPLIFY_BACKEND_BRANCH_ARN`, `AMPLIFY_DATABASE_HOST`, `AMPLIFY_DATABASE_PORT`, `AMPLIFY_DATABASE_NAME`) using the environment's scoped IAM role. Never commit `.secrets/`, `.env*`, or `amplify.local.json`, and do not configure a `DATABASE_URL` for application code.

---

## AWS Amplify Gen 3 Deployment

- **Region:** `ap-southeast-2`
- **App name:** `trueweek`
- **Config:** [`amplify.jsonc`](amplify.jsonc) (`install: "npm ci"`, `build: "npx @aws-amplifygen3/adapter-nextjs"`, `output_directory: ".amplify"`, `backend.auth.emailAndPassword.enabled: true`)
- **Exclusions:** `.amplifyignore` excludes `/docs/` from deployment uploads; `.gitignore` excludes `node_modules`, `.next/`, `.amplify/`, `.env*`, `.secrets/`, and `amplify.local.json`.

### Preview vs. Production

- **`preview` (default deployment target)** uses its own isolated database and sign-in users (`source-upload` branch).
  - Current preview URL: `https://preview-4hyk--trueweek.amplify.app`
- **`production`** is completely separate with its own database and sign-in users. It has **not** been deployed yet and should only be deployed after thorough preview verification and explicit approval.

### Standard Preview Deployment Workflow

```bash
# 1. Verify AWS credentials and app access
aws amplifygen3 app list --region ap-southeast-2

# 2. Build locally first
npm run build

# 3. Deploy to preview (default target)
aws amplifygen3 deploy --region ap-southeast-2

# 4. Check backend status, migrations, and RLS security lint
aws amplifygen3 app get --app trueweek --region ap-southeast-2 --output json
aws amplifygen3 migration list --env preview --region ap-southeast-2
aws amplifygen3 db lint --env preview --region ap-southeast-2
```

---

## Known Limitations

Verified from the current implementation and audit:

- **No AI or timetable OCR/PDF import yet** — Commitments, breaks, and activities are entered manually. No Amazon Bedrock integration is wired up.
- **Single-week UI focus** — The PostgreSQL schema is multi-week-ready (`week_start_date`), while the planner UI currently manages one week at a time.
- **No custom SMTP / email verification configuration** — Email/password sign-in uses Amplify Gen 3 defaults without a custom email sender configured.
- **Phone-number authentication not enabled** — `npm audit --omit=dev` currently reports a transitive high-severity `better-auth` advisory (`GHSA-q747-mqgr-4gh7`, no upstream fix yet) via `@aws-amplifygen3/auth-js`. Because phone-number auth is not enabled in TrueWeek, this code path is not active, but the dependency should be updated once an upstream fix ships.
- **Static CSP uses `'unsafe-inline'`** — Application-level HTTP security headers (`Content-Security-Policy` with `frame-ancestors 'none'` and `upgrade-insecure-requests` on HTTPS deployments, `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin`, and `Permissions-Policy`) are configured in `next.config.ts` and verified live on preview (`it5pfwrl6a`, with `'unsafe-eval'` and localhost WebSocket origins excluded). Because static `headers()` cannot emit per-request nonces without adding `proxy.ts` and forcing dynamic rendering on `/`, `'unsafe-inline'` remains in `script-src` and `style-src` for Next.js hydration scripts and inline React `style` attributes.
- **Free-plan idle pause** — Amplify Gen 3 backends on the free plan pause automatically after 7 days of inactivity across all branches (resumable via `aws amplifygen3 backend resume`).
- **Database tests target local Docker stack** — `npm run test:db` tests against the local Amplify Gen 3 PostgreSQL instance, not the live cloud database.

---

## Project Status

- **Preview environment deployed & live-verified (`it5pfwrl6a`):** The `preview` environment (`ap-southeast-2`, `https://preview-4hyk--trueweek.amplify.app`) is live with its managed PostgreSQL 17 backend ready, `migrations/20261228080959_init_trueweek_schema.sql` applied with zero drift and zero `db lint` findings, HTTP security headers & CSP verified (`0` CSP violations), and end-to-end live workflows verified (landing page, sign-up, polished `/account` page with accurate cloud-sync copy, planner cloud persistence across refresh, Week Rescue modal, Undo/Re-apply, sign-out, and sign-back-in).
- **Locally verified:** Automated suites pass locally (`npm run test:scheduler`: 39/39; `npm run test:db`: 12/12 against local Docker PostgreSQL; `tsc --noEmit`; `npm run lint`; `npm run build`).
- **Not yet declared production-ready:** Production has not been deployed. Remaining items (upstream `better-auth` watch for `GHSA-q747-mqgr-4gh7`, optional nonce-based strict CSP, preview web access logging, GitHub repository publication, and hackathon deliverables) remain tracked before any production launch.

---

## Documentation

- [`docs/architecture/data-model.md`](docs/architecture/data-model.md) — Approved scheduling engine data model, balanced allocation algorithm, recovery cost formula, `ConstraintsFingerprint`, and Undo/Re-apply rules.

---

## License

This project is licensed under the **MIT License**. See [LICENSE](LICENSE) for details.
