# PPMS – hosted staging plan (DEFERRED – nothing here is approved or created)

**Decision (owner): zero paid services.** Development continues locally; see `ZERO_COST_DEVELOPMENT.md`.
No paid subscription, paid team, paid add-on, overage billing or payment details are approved for development
infrastructure. This document is a *contingency* describing a hosted staging run **only if the owner later approves it**
and every service stays on its free tier. It replaces the earlier plan, which assumed a paid Vercel plan.

## 1. Approved vs not approved
| Service | Status |
|---|---|
| Private GitHub repo `ravishori/dr-vandana-ppms-staging` | Exists (free). Only branch `integration/ppms-phase1`. Keep it private. |
| Local PostgreSQL, in-memory limiter, local mail sink | Approved; the day-to-day development stack. |
| Neon Free, Upstash Free | Optional, **not created**. Create only on explicit request. |
| Gmail SMTP (existing account, App Password entered privately by the owner) | Optional, not configured. |
| Vercel Hobby | Allowed only within Vercel's personal/non-commercial terms. **Not created.** A Hobby deployment must never be presented as approved commercial hosting. |
| Vercel Pro / paid team / paid add-ons | **Not approved. Do not subscribe.** |

## 2. Safety facts about the existing production setup (verified)
- The existing Vercel project's production branch is `feature/dr-vandana-production-5d`; its Preview environment builds *all other branches*
  pushed to the production repo. Therefore PPMS work is **never pushed to the production repo**; only to the private staging repo.
- Any hosted staging project would be a **separate** project on a separate (free) account/team, with its own variables. Never reuse production
  variables, domains or the production database.

## 3. What a free hosted run could and could not prove
Could add: real HTTPS `Secure` cookies, real Gmail delivery, real Upstash fail-closed behaviour, Neon/PG 16 behaviour.
Could not make it production-ready: Hobby terms, free-tier limits (cold starts, monthly caps, no backups) and the fact that real clinical or patient
data is not allowed on this stack. Free-tier numbers are unverified; confirm on each vendor's page before any signup.

## 4. If ever approved (each step needs explicit owner approval; costs must stay ₹0)
1. Confirm free-tier terms for the vendor in question. 2. Create the resource with staging-only credentials, entered by the owner.
3. Guarded steps already exist: `db:migrate` (staging guard), `db:seed:staging` (three independent 12+ character credentials, runbook in
`STAGING_SEED_RUNBOOK.md`). 4. Run `STAGING_ACCEPTANCE_CHECKLIST.md`. 5. Tear down afterwards.
Variables are listed by name in `GMAIL_SMTP_AND_UPSTASH_SETUP.md` and the checklist; never commit values.

## 5. Never without separate approval
Production deployment, merge into the production branch, production migrations, production environment-variable changes,
real psychologist account provisioning, real patient data, clinical features.
