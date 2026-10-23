# METHOD: how to find and fix the bugs that hide between files, requests and clocks

This is the working method behind the V2 hunt, written so any model can run it. It is a set of
questions to ask on every write path, and the concrete way to answer each one with a measurement.
Do not skip a question because it "obviously" cannot happen here; every blocker the hunt found
was in a path someone had already judged safe.

## 1. The race protocol (ask all six on every write path, answer each with a test)
For each handler, worker job, sweep or cron that writes:
1. **Two at once.** Same user double-clicks, two workers claim, two crons overlap, two tabs.
   Guard shapes that hold: a unique index that the second writer hits, `SELECT ... FOR UPDATE`,
   a compare-and-set on a version or timestamp column, a Postgres advisory lock, an idempotency
   key whose scope matches the action. Anything else is a hope. Drive it: two concurrent calls
   through `Promise.all` against a real database (a QA lane), assert exactly one effect.
2. **Death between two steps.** A marker written, then the side effect (a mint, a refund, an
   append, an email). Kill the process between them (a thrown error injected after step one, or
   `kill -9` of a child) and run the path again: it must either finish idempotently or roll back.
   A marker that says "done" while the effect never happened is a blocker.
3. **Retry after partial success.** The same request lands twice (a client retry, a queue retry,
   a webhook redelivery). Check the idempotency key: does its scope cover the whole action, or
   only the first write? Drive it: replay with the same key and assert no second charge, row,
   or message.
4. **Read outside the transaction.** A value read before the transaction opens (an entitlement,
   a cap, a rule) can change before the write commits. Flip the rule between the read and the
   write in a test; the write must re-check inside the transaction or use the locked row.
5. **The clock.** Seconds that a formatter drops, DST fall-back (01:30 happens twice), the 29th
   to the 31st of a month, month and cycle boundaries at 23:59:59, the server zone versus the
   user's zone, and any identity or lookup built from a formatted time. Drive every one with an
   injected `now`; never wait for wall-clock.
6. **The row changed under you.** Between fetch and update, another actor cancelled, deleted,
   re-targeted or re-priced the row. The update must be conditional on the state it assumed
   (`where status = X`), and the code must handle zero rows updated.
Write the answers into the finding or the commit body: guard named, or gap named.

## 2. The money protocol
- Charge before the effect, refund bounded by what was charged, every ledger row carries a key
  that makes a replay a no-op, and a cached balance is never trusted over the ledger sum.
- After every scenario that moves credits or earnings, run the reconciler and paste its verdict.
  A green reconciler after a scenario that "should" have failed is itself a finding: it means the
  failure path never wrote what it claimed.
- A refund path is a write path: run section 1 on it too (a refund replayed twice is money lost).

## 3. The seam protocol (cross-file)
Before touching a function: `codegraph explore "<symbols>"` in this worktree; list every caller
and every sibling that carries the same rule (the other rail's route, the batch door beside the
single door, the sweep beside the handler, the guard the neighbour has); name the invariant that
spans them in one sentence; then trace what a graph cannot see (sections 1 and 2). Every seam
gets a test. A fix that closes one door and leaves its sibling open is the most common bug shape
this codebase produces.

## 4. The truth-to-user protocol
For every state and every refusal, read the exact copy the user sees and compare it with what
the database says. "In progress" on a cancelled row, "The new time was saved" on a refused
change, a cross beside the plan you just recommended, a padlock with "not checked" beside it:
each is a bug, and it is filed with the copy quoted verbatim. Screenshots at 1440 and 390, read
by you, are part of the evidence.

## 5. The self-refutation protocol
Before filing a finding, try twice to refute it: is it by design (check the rulings register and
the docblock at the site), and does a sibling path already handle it? Before claiming a fix, try
twice to break it: run the race test from section 1, and run the sibling from section 3. Write
the attempt and its result into the report. A round with no self-rejections is suspect.

## 6. Reading order for a subsystem you do not know
Entry points (routes, jobs, crons) -> the state machine (every status and the transitions between
them) -> persistence (which table, which unique index, which transaction) -> sweeps and recovery
(what picks up stranded rows, on what clock) -> notifications and copy (what each side is told)
-> then the checklist lines. Write the map down before hunting; the maps under
`scratchpad/qa-maps/` are the shape to copy.

## 7. What a finding must carry
Title; severity by the rubric (BLOCKER: silent money loss, a paid request that can strand, a post
published twice or never, cross-tenant read or write, a user stuck with nothing telling them;
SERIOUS: wrong status or amount shown, a missing notification, a flow completable only by reload;
MINOR: the rest); the user-visible symptom; the exact copy the user is told; a repro a stranger
can replay in a fresh lane (accounts, roles, knobs, commands); the suspected cause as file:line;
the invariant broken in one sentence; the failing test path. A finding without a replayable repro
is a note, not a finding.
