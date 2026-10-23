# Coverage ledger: credits-plans-billing (Fable hunter, 2026-09-05)
Lane: QA_LANE=credits_plans_billing QA_PORT=3102 QA_STUB_PORT=4102, DB ripplev2_qa_credits_plans_billing, Redis 63803, stub http://localhost:4102.
Worker: NOT running for most lines (sweeps invoked directly with injected clocks). WORKER_ROLES=housekeeping when started by hand (see harness note H1).
Checkout: .claude/worktrees/v2-qa @ 3f126cb2b (v2/qa).
Seed accounts: creator-credits-billing@qa.ripple.local (PRO, 174 credits, no Stripe ids), legacy-pro@ (PRO, sub_qa_legacy_pro), cancelled@ (FREE), creator-journey@ (MAX trial, 190), creator-tenancy@ (LITE). Password qa-ripple-123.

## Harness notes (not product findings)
- H1: `.env.qa` hardcodes `WORKER_ROLES="publish"` and env.sh loads it under `set -a`, so `WORKER_ROLES=housekeeping scripts/qa/infra/up.sh` silently starts a PUBLISH worker (banner said roles=publish). It ran publish-recovery and sheet-handoff-recovery against my lane DB before I noticed; lane reset. Same trap class as REDIS_URL/NODE_OPTIONS in QA-ENV §16. Workaround: source env.sh, then `export WORKER_ROLES=housekeeping`, then `qa.sh worker`.
- H2: seed.mts grants cycle credits under MONTH keys (`2026-09`) not billing-period date keys (`2026-09-05`); the credits-billing creator's currentCycleKey is left at `2026-08` (the previous-cycle grant ran last). Affects any line that reads currentCycleKey ordering; I mint fresh users where it matters.
- H3: seed accounts carry no stripeCustomerId; webhook lines set `cus_qa_*` by hand on lane users.

## Verdicts (one line per checklist line)
