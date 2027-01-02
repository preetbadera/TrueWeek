# Know the Price of a Yes Before You Say It

**Category:** `#daily-life-enhancement`

**Know the price of a yes before you say it.**

Every college student knows the moment a solid weekly plan starts to unravel. A friend asks if you can cover a Saturday evening shift. A club adds an extra rehearsal. A group project runs late. On an ordinary calendar, checking whether you can take it on means eyeballing a blank rectangle of grid space. If nothing sits directly inside that box, the calendar says it is free.

What a blank box never tells you is what saying yes actually *costs* — not in money, but in **time, goals, and commitments**. Does that Saturday shift quietly push an essay past your comfort zone? Does it trim flexible reading time you still wanted to keep? Does it collide with a personal dinner break or extend two hours past your usual day? And if the slot you were offered looks messy, is there another time this week that fits without moving anything?

That is the problem I built **TrueWeek** to solve.

> **Your week just broke. TrueWeek shows you what it will cost to fix it.**

TrueWeek is a realistic weekly planner for college students across every academic discipline, built with Next.js, TypeScript, and **AWS Amplify Gen 3**.

- **Live App:** [https://preview-4hyk--trueweek.amplify.app](https://preview-4hyk--trueweek.amplify.app)
- **GitHub Repository:** [https://github.com/preetbadera/TrueWeek](https://github.com/preetbadera/TrueWeek)
- **Demo Video (< 3 min):** [https://youtu.be/TN7yJU5ijMM](https://youtu.be/TN7yJU5ijMM)

---

## Two Distinct Moments: Previewing vs. Recovering

Most planners only help after your schedule is already broken — or not at all. TrueWeek separates two everyday student decisions:

1. **Can I Say Yes?** *(before accepting something new)* — A read-only what-if simulation that previews whether a proposed commitment fits and explains the exact trade-offs before anything changes on your week.
2. **Week Rescue** *(after plans break or sessions are missed)* — A recovery workflow that generates up to three plain-English recovery plans (with a `Recommended` option when feasible), shows trade-offs upfront without exposing raw scoring formulas, and supports safe **Undo** and **Re-apply** backed by canonical schedule snapshots.

Both workflows run on the exact same deterministic TypeScript scheduling core under `src/lib/scheduler/`. There is no second hidden algorithm, no guesswork, and no black-box AI inventing fake open slots.

---

## How "Can I Say Yes?" Works Under the Hood

When a student clicks **Can I say yes?** on the Plan toolbar and enters a hypothetical commitment (title, day, start/end time, optional commitment type, and optional travel/buffer minutes), TrueWeek clones the baseline schedule and inputs, runs the real scheduler deterministically against that temporary copy, and returns one of three clear verdicts:

- **Yes, it fits** — No hard conflicts, no moved sessions, no deadline risks, and no new target shortfalls.
- **Yes, with trade-offs** — Physically workable, with honest consequences explained in plain language (for example, extending beyond your usual available hours, moving flexible sessions, trimming stretch effort, or spilling into late evenings or rest days).
- **Can't fit cleanly** — Blocked by a real hard constraint: a fixed commitment (lecture, lab, exam, shift, or appointment), a `ProtectedBreak`, an active blocked window, a deadline risk, or a shortfall below a fixed or minimum target.

### Respecting Real Constraints Without Rigidity

Getting the balance between honesty and realism took careful constraint modeling. Four details make the answer read the way a real student actually thinks:

- **Outside-availability trade-offs (without weakening hard locks):** If a Saturday 6–10 PM shift extends two hours past your usual 8 PM daily window — with no overlapping lecture, break, or deadline risk — TrueWeek treats it as **Yes, with trade-offs** and states the exact overhang (*"extends 2 hours beyond your usual available time"*), while keeping the warning and uncovered range visible. At the same time, **`ProtectedBreak`** entries remain strictly non-negotiable (`Can't fit cleanly`), alongside fixed commitments, blocked windows, deadline risks, and minimum-target floors. Scheduler-placed activity sessions can still never overlap a protected break or fall outside usable hours.
- **Exact moved-session details:** Instead of a vague `"Moves 1 session"`, TrueWeek shows the actual session title and exact original-to-proposed move (for example, *"Media readings: Monday 9:00 AM → Tuesday 1:00 PM"*), or a crisp **`Moves nothing`** pill when the schedule stays intact.
- **Verified better-time suggestions:** When a proposed slot has conflicts or trade-offs, TrueWeek runs a bounded, deterministic search (up to 18 candidate slots on 30-minute steps, starting from existing open `freeSlots` before conflict-free in-window slots). Every candidate is re-verified through the real `simulateCommitment()` function with the student's actual buffers, fixed commitments, protected breaks, deadlines, and current-time cutoff. A suggestion only appears if it genuinely improves the outcome, and it is clearly marked as a preview — never automatically saved or added.
- **Clean single-message validation:** Past-time errors (`COMMITMENT_IN_PAST`) are deduplicated so accessibility stays intact (`role="alert"`) without repeating the same message twice.

---

## Architecture on AWS Amplify Gen 3

TrueWeek keeps its architecture intentionally simple, auditable, and dual-mode:

- **Hosting & Build:** Deployed with **AWS Amplify Gen 3** (`amplify.jsonc` + `@aws-amplifygen3/adapter-nextjs`) in `ap-southeast-2`. The current live preview deployment (`ohe0eqzrcv`, built from commit `6bb2dc9`) serves the landing page, auth pages, **Week Rescue**, and the full **Can I Say Yes?** experience (including outside-availability trade-offs, exact moved sessions, verified **Better time** suggestions, and single-message past-time validation).
- **Database & Security:** Managed **PostgreSQL 17** (`@aws-amplifygen3/db-js` + `pg`) with **9 row-level-security (RLS) tables** defined in versioned migrations. Because the server connector runs with elevated database privileges, every repository method re-verifies the user's session before acquiring a client and explicitly scopes all SQL queries to the verified `user_id`.
- **Authentication:** Amplify Gen 3 `emailAndPassword` auth (`@aws-amplifygen3/auth-js`), with HTTP-only session cookies verified exclusively on the server via `createServerAuth().getUser()`.
- **Guest Mode & Explicit Cloud Import:** Visitors can start planning immediately in guest mode using `localStorage` and the pure browser-safe scheduler engine — even if the auth backend is unreachable. Existing session cookies still fail closed on auth outages rather than silently downgrading. Signing in never auto-imports or overwrites local data; students preview and explicitly confirm importing into an empty account or replacing an existing cloud plan atomically.

---

## Keeping Simulations Truly Read-Only and Tested

A "what-if" check stops being trustworthy the moment it touches real data. On the guest path, `simulateCommitment()` runs completely in the browser with zero network requests and zero `localStorage` writes. On the cloud path, `simulateCommitmentAction` strictly requires an authenticated session, rejects client-supplied user IDs, fingerprints, baselines, and clocks, validates the account's configured IANA timezone without falling back to the host clock, computes the canonical SHA-256 `constraintsFingerprint` server-side from persisted inputs, and fails closed whenever `needsRecalculation` is true or the baseline fingerprint does not match.

Automated tests back every boundary:

- **98/98 scheduler tests across 25 suites** (including `what-if.test.ts` covering Option C overhang, non-negotiable `ProtectedBreak` overlaps, exact moved sessions, verified better-time suggestions, buffer/cutoff compliance, and deduplicated validation messages).
- **26/26 local PostgreSQL 17 integration tests across 6 suites** (including `what-if-cloud.test.ts` verifying cross-user isolation, tampered-fingerprint rejection, invalid timezone rejection, UTC-to-local past-time enforcement, sanitized `internal_error` handling, and a read-only repository spy confirming zero database writes).

---

## Actual Application Running Cost

TrueWeek currently runs in the AWS Amplify Gen 3 `preview` environment (`ap-southeast-2`) on the **Basic / Free tier** with no paid add-ons:

- **Hosting & Backend:** AWS Amplify Gen 3 preview (`max capacity: 1 BCU`, `1-day backup retention`, auto-pauses after 7 days of inactivity).
- **Database & Auth:** Managed PostgreSQL 17 and email/password authentication included with the Amplify Gen 3 backend.
- **Third-Party / AI / Extra AWS Services:** None — zero Amazon Bedrock calls, zero NAT/VPC gateways, zero custom domains, and zero external paid APIs.
- **Actual cost during development and preview:** **$0/month** within the Amplify Gen 3 free-tier allowances. *(Sustained production traffic beyond free-tier quotas, higher BCU capacity, or paid add-ons would incur standard AWS usage charges.)*

---

## Key Learning ("Aha" Moment)

My biggest **"aha" moment** came from separating *previewing a decision* from *recovering a broken week* — and discovering that both can share one deterministic engine.

Earlier in development, I thought a better-time suggestion or recovery view would need separate heuristics. Instead, once the core scheduler (`src/lib/scheduler/engine.ts`) was pure, deterministic, and side-effect-free, **Can I Say Yes?** became a tiny bounded loop calling `simulateCommitment()` on open `freeSlots` first. Every alternative slot shown to a student is actually *proven* conflict-free against their real fixed commitments, `ProtectedBreak`s, buffers, deadlines, and current-time cutoff — not guessed.

Checking the approved data model before editing also caught an important distinction: a student's *outside-availability* overhang on a proposed evening shift can honestly be a trade-off (**Yes, with trade-offs**), whereas `ProtectedBreak` entries are defined as non-negotiable (**Can't fit cleanly**). Separating those two prevented silently weakening a hard invariant just to make a demo look friendlier.

---

## A Practical Tip for Builders

If you build a timezone-sensitive app on **AWS Amplify Gen 3** (or any serverless Next.js backend), **never fall back silently to the server host's local clock** when formatting user dates.

- Validate every account's configured IANA timezone explicitly (`Intl.DateTimeFormat`) and **fail closed** if it is missing or invalid.
- Inject an optional clock (`now?: () => Date`) into your service layer so automated integration tests can deterministically exercise UTC-to-local midnight boundaries without flaky `Date.now()` hacks.
- Always compute your scheduling/state fingerprint **on the server** from persisted inputs — never trust a client-supplied fingerprint, clock, or `user_id`.

For getting started with full-stack Next.js, managed PostgreSQL 17, RLS, and auth in one CLI, the **`aws-amplify` Gen 3 agent skill** paired with `aws amplifygen3 local run` saved significant setup friction and kept local and cloud migrations identical.

---

## What I Learned & What I Would Do Differently

1. **Separating "soft preferences" from "hard invariants" is a product decision as much as a coding decision.** Checking the approved data model first prevented accidentally weakening `ProtectedBreak` guarantees.
2. **A deterministic engine pays dividends everywhere.** Sharing pure TypeScript functions across normal planning, **Week Rescue**, and **Can I Say Yes?** kept behaviour consistent without competing heuristics.
3. **Never lie about progress or persistence.** Explicit **Done** / **Missed** check-ins, honest shortfalls, read-only what-if previews, and fail-closed stale guards take extra discipline up front, but they are what make a planner trustworthy when a student's week falls apart.
4. **What I would do differently next time:** I would model explicit `flexibility: "hard" | "soft"` metadata on daily availability windows and personal breaks from day one, enforce optimistic `expectedVersion` checks on full-list commitment saves from the first repository draft, and run a clean-clone `tsc --noEmit` check (without `.next/` or `next-env.d.ts`) in CI from commit one.

---

## Try TrueWeek

- **Live Preview:** [https://preview-4hyk--trueweek.amplify.app](https://preview-4hyk--trueweek.amplify.app)
- **GitHub Repository:** [https://github.com/preetbadera/TrueWeek](https://github.com/preetbadera/TrueWeek)
- **Demo Video (< 3 min):** [https://youtu.be/TN7yJU5ijMM](https://youtu.be/TN7yJU5ijMM)

Category: `#daily-life-enhancement`
