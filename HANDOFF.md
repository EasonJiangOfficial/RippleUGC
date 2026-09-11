# Current handoff — PAUSED 2026-09-11, for local Claude

Read [handoffs/2026-09-11-paused/HANDOFF.md](handoffs/2026-09-11-paused/HANDOFF.md) first,
then [the 2026-09-10 session](handoffs/2026-09-10-swello-and-v2-admin/HANDOFF.md) for full history.

Two things to know before touching anything:

1. **The branch typecheck is RED** (6 errors, all in test files, diagnosed in §0
   of the paused handoff). Run `npx prisma generate` after pulling.
2. **The Swello partner answered**, and six of their answers contradict what the
   code currently assumes — including a per-submission lookup endpoint we did not
   know existed, and a lock window of 2 hours rather than 3.

**Swello is NOT on production.** Only PR #1660 merged. Nothing else is live.
