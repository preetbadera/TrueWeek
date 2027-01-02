# AWS Amplify Gen 3 Skill Usage Log — TrueWeek

This log records an authentic, read-only execution where the coding agent explicitly loaded the locally installed `aws-amplify` skill, followed its reference-routing instructions, and verified TrueWeek's existing AWS Amplify Gen 3 `preview` environment.

- **Project:** `C:\Users\hp\Documents\TrueWeek` (`trueweek`)
- **Region:** `ap-southeast-2`
- **Target environment:** `preview` (production intentionally untouched)
- **Expected active deployment:** `ohe0eqzrcv`
- **Execution window:** `2027-01-02T19:11+05:30` to `2027-01-02T19:12+05:30` (`13:42:06Z` completion)
- **Redaction notice:** Sensitive/account-identifying values returned by `deployment get` (`AMPLIFY_BACKEND_BRANCH_ARN`, `AMPLIFY_BACKEND_PUBLISHABLE_KEY`, and backend/database hostnames) are explicitly redacted below. No secrets, tokens, or AWS account IDs are included.

---

## 1. Skill & Project Inspection (Agent Tool Calls)

1. `read_file` → `C:\Users\hp\.agents\skills\aws-amplify\SKILL.md` (`125` lines read, `version: 3`).
2. `read_file` → `C:\Users\hp\Documents\TrueWeek\amplify.jsonc` (`20` lines read).
   - **Skill decision (`Gen 3 or Gen 2: Decide First`):** Detected `amplify.jsonc` in project root → **AWS Amplify Gen 3** (`aws amplifygen3` CLI only; do not mix with Gen 2 `ampx`).
3. `read_file` → `C:\Users\hp\Documents\TrueWeek\docs\architecture\data-model.md` (lines `1–30`, untouched).
4. **Skill routing (`Which Reference to Load`):** Loaded task-relevant reference files before issuing cloud commands:
   - `read_file` → `C:\Users\hp\.agents\skills\aws-amplify\references\core-env.md` (`85` lines read) — confirmed `-e`/`--env` defaults, `env get --env preview`, `deployment get --id <id> --env <env>`, and `deployment list` rules.
   - `read_file` → `C:\Users\hp\.agents\skills\aws-amplify\references\backend-migrations-applied.md` (`17` lines read) — confirmed `migration list --env preview` for deployed schema verification.

---

## 2. Read-Only Cloud Verification Executed

Following Critical Rule #1 (`Verify credentials first: aws amplifygen3 app list`), `core-env.md`, and `backend-migrations-applied.md`, the agent executed five read-only commands with zero mutations, zero deployments, and zero production changes (exit code `0`, duration `21s`):

```powershell
aws amplifygen3 app list --region ap-southeast-2
aws amplifygen3 env get --env preview --region ap-southeast-2
aws amplifygen3 deployment get --id ohe0eqzrcv --env preview --region ap-southeast-2
aws amplifygen3 deployment list --env production --region ap-southeast-2
aws amplifygen3 migration list --env preview --region ap-southeast-2
```

### Real Output (Sensitive Values Redacted)

```text
NAME      UPDATED AT
trueweek  2026-12-28 20:08 UTC+05:30

Environment: preview
App:         trueweek
URL:         https://preview-4hyk--trueweek.amplify.app

Active deployment:
  ID:        ohe0eqzrcv
  Status:    SUCCEEDED

Settings:
  Rollout:           Instant
  Auto-promote:      Enabled
  Permissions:       Scoped
  Git branches:      None
  Deploy on push:    Disabled
  Deploy on PR:      Disabled
  Deploy on fork PR: Disabled
  Database logs:     Enabled

Applied backend config (branch 'source-upload'):
  Max capacity (BCU):    1
  Backup retention days: 1
  Auth:                  {
                           "appName": "trueweek",
                           "emailAndPassword": {
                             "enabled": true
                           }
                         }

Deployment
  Deployment id:   ohe0eqzrcv
  Status:          SUCCEEDED
  CreatedAt:       2027-01-02 17:12 UTC+05:30
  Branch:          source-upload
  Deployment URL:  https://ohe0eqzrcv--trueweek.amplify.app

Migrations
  Status:   SUCCEEDED
  Applied:  -
  Skipped:  20261228080959_init_trueweek_schema

Backend config
  Auth:  {
           "appName": "trueweek",
           "emailAndPassword": {
             "enabled": true
           }
         }

Environment variables
  AMPLIFY_BACKEND_BRANCH_ARN      = [REDACTED]
  AMPLIFY_BACKEND_PUBLISHABLE_KEY = [REDACTED]
  AMPLIFY_BACKEND_URL             = [REDACTED]
  AMPLIFY_BACKEND_PUBLIC_URL      = [REDACTED]
  AMPLIFY_DATABASE_HOST           = [REDACTED]
  AMPLIFY_DATABASE_PORT           = 5432
  AMPLIFY_DATABASE_NAME           = amplify

No deployments in environment 'production' of app 'trueweek'.
Deploy with 'aws amplifygen3 deploy'.

Migrations for environment 'preview' of app 'trueweek': 1 applied, 0 pending
  Latest migration run: SUCCEEDED (deployment ohe0eqzrcv)

  MIGRATION                            STATUS   APPLIED AT                  DEPLOYMENT
  20261228080959_init_trueweek_schema  applied  2026-12-28 20:09 UTC+05:30  sdx1wtz7rt
```

---

## 3. Summary of Verified Facts

- **App verified:** `trueweek` in `ap-southeast-2` (Amplify Gen 3).
- **Preview environment verified:** `https://preview-4hyk--trueweek.amplify.app`, active deployment **`ohe0eqzrcv`** (`SUCCEEDED`, created `2027-01-02 17:12 UTC+05:30`, branch `source-upload`, `Permissions: Scoped`, `Deploy on push: Disabled`, `emailAndPassword` auth enabled).
- **Migrations verified:** `1 applied, 0 pending` (`20261228080959_init_trueweek_schema`, latest run `SUCCEEDED` on `ohe0eqzrcv`).
- **Production verified untouched:** `No deployments in environment 'production' of app 'trueweek'.`
- **Mutations performed:** None (strictly read-only).
