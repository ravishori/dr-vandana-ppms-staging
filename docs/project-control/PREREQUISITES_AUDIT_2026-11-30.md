# Development Task 0 – initial repository audit (before any change)

Date: 2026-11-30. Repository root `C:/Users/ravin/dr-vandana-ppms` (git worktree of `D:\ravishori\Dr-vandana`), branch `integration/ppms-phase1`, **HEAD `fe0b581`**, private `staging` remote at `fe0b581` (in sync), working tree clean, 6 worktrees intact, no PPMS branch on `origin`. Node v24.15.0; drive D: has 14 GB free.

## Baseline discrepancy
- `ENQUIRY_INTAKE_ASSESSMENT.md` cites `447dc0e`; `ENQUIRY_MODULES_AB_TECHNICAL_DESIGN.md` cites `47b4c5a`; the actual HEAD is `fe0b581`. Both citations are stale but harmless: the commits after `447dc0e` changed documentation only (no change under `src`, `scripts`, `drizzle`, `package.json` or CI). The authoritative baseline for this task is `fe0b581`.

## Status of the prerequisites (from the registers and the repository, not from memory)
| Item | Status | Evidence |
|---|---|---|
| M14 S1-S4 | Complete | commits `ddb912b`, `6f70b2d`, `aae6d8f`, `dfd7818`/`0cfc0de` |
| M14 S5 (real-PostgreSQL concurrency tests of the availability work) | **Not started.** AVAIL-007 is `IN_PROGRESS`. Existing `*.pg.test.ts` cover booking, lifecycle, schema and notification claims only (6 tests, ran once on PostgreSQL 18.6 at `a4d93a2`). | register, `M14_AVAILABILITY_PLAN.md` |
| M14 S6 (full quality gates) | **Not run as a formal gate.** Last full-suite run on 2026-11-30: 782/782 at `0cfc0de` (run 1) and 751/752 (run 2, one worker out-of-memory crash). | `TESTING_QA_STATUS.md` |
| Q1 personas and factories | **Not started.** `src/lib/testing/` does not exist; the second-psychologist helper is duplicated in several test files. | repository |
| Q2 generated credentials | **Partial.** The destructive-test guard is done (`a4d93a2`). The literal `correct-horse-battery` is still present in **18 test files**; no generator and no `qa:*` commands exist. | grep |
| Q3 catalogue and test IDs | **Not started.** `docs/qa/` does not exist; no test uses an ID. | repository |
| Migrations | 0001-0008 only; `0009`/`0010` do not exist and are not to be created in this task. | `drizzle/` |

## Other findings that affect this task
- Whole-suite parallel runs occasionally lose a test worker to a V8 out-of-memory crash or `PGlite failed to initialize` (documented technical debt, planned for Q4). It can make a full run non-clean without any code defect, so every gate result here will be reported with the exact outcome of each run.
- STAFF can be provisioned (`provisionPrivilegedUser` accepts it) but has no permissions and no practice login path; MFA policy does not yet cover it. Persona work must reflect that boundary and not invent a login path.
- No existing test ID convention to preserve.

## Plan for this task (order as instructed)
A. S5 real-PostgreSQL tests for the availability service (no schema change). B. S6 gates with exact commands and results. C. Q1 personas and factories (`staff`, `administrator`, anonymous public submitter) in a shared `src/lib/testing/` module, replacing the duplicated helper. D. Q2 generated credentials and the local `qa:*` commands. E. Q3 catalogue, `TC-ENQ-nnn` namespace and validator. Final gates are re-run after Q3 on the final commit.
