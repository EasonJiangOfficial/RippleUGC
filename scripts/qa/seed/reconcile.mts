/**
 * scripts/qa/seed/reconcile.mts — THE MONEY INVARIANTS, CHECKED AGAINST THE DB.
 *
 * Methodology §7. This runs BETWEEN hunt rounds and after every chaos round.
 * It is the answer to "did that round of failure injection quietly lose or
 * duplicate money", asked of the database rather than of a test.
 *
 * Six invariants, each with the failure it is watching for:
 *
 *   1. Σ ledger == cached balance, per account.
 *      `CreditAccount.balanceCredits` is a CACHE over an append-only ledger.
 *      Drift means a write bypassed `postCreditEntryInTx`, or a CAS lost.
 *
 *   2. Σ REFUND ≤ Σ |DEBIT|, per (account, refType, refId).
 *      A refund that exceeds its charge is credits minted from nothing. The
 *      bound is per REFERENCE, not per account, because that is where
 *      `refundCredits` enforces it.
 *
 *   3. Every EditRequest with creditsCharged > 0 has a DEBIT at
 *      (EDIT_REQUEST, its id). A paid request with no charge on the ledger is
 *      work the platform is doing for free — or a charge that vanished.
 *
 *   4. At most ONE CreditCycleEvent GRANT per (account, cycle).
 *      A UNIQUE index enforces this today. It is checked anyway: an index is a
 *      migration away from not existing, and a double allotment is silent.
 *
 *   5. Every SHEET_PENDING post has its credit hold.
 *      The boosted charge lands BEFORE the sheet row is confirmed written, so a
 *      pending post with no DEBIT means the charge was lost while the post
 *      still cannot publish. Unmetered owners (LITE/FREE — no CreditAccount)
 *      are reported separately as SKIPPED, never as failures.
 *
 *   6. No duplicate PlatformPost per handoff row.
 *      Two minted platform posts for one handoff row is one video posted twice,
 *      which is the severity-BLOCKER shape for the boosted rail.
 *
 * ═══ EXIT CODE ═════════════════════════════════════════════════════════════
 * 0 = every invariant held. Non-zero = at least one did not, and every
 * offending row is printed with the ids a repro needs. Nothing is summarised
 * away: a truncated list of violations is a list that hid the important one.
 *
 * ═══ RUN ═══════════════════════════════════════════════════════════════════
 *   set -a; . .env.qa; set +a
 *   npx tsx scripts/qa/seed/reconcile.mts
 *
 * `QA_RECONCILE_IGNORE` takes a comma-separated list of USER ids to exclude
 * from invariant 1 only. It exists for exactly one row — the deliberately
 * drifted account `scripts/qa/seed/seed.mts` creates so that a green reconciler
 * is evidence rather than an absence of data. Use it for nothing else.
 */
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { assertLoopbackDatabaseUrl } from "@/lib/local-db-guard";

const IGNORED_USER_IDS = new Set(
  (process.env.QA_RECONCILE_IGNORE ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean),
);

interface Violation {
  readonly invariant: string;
  readonly detail: string;
}

const violations: Violation[] = [];
const notes: string[] = [];

function fail(invariant: string, detail: string) {
  violations.push({ invariant, detail });
}

const d = (v: Prisma.Decimal | number | null | undefined) =>
  v == null ? new Prisma.Decimal(0) : new Prisma.Decimal(v.toString());

// ── 1. cached balance vs the ledger ─────────────────────────────────────────

async function checkBalances() {
  const accounts = await prisma.creditAccount.findMany({
    select: { id: true, userId: true, balanceCredits: true },
  });
  const sums = await prisma.creditLedgerEntry.groupBy({
    by: ["creditAccountId"],
    _sum: { amountCredits: true },
  });
  const byAccount = new Map(sums.map((s) => [s.creditAccountId, d(s._sum.amountCredits)]));

  let checked = 0;
  for (const a of accounts) {
    if (IGNORED_USER_IDS.has(a.userId)) {
      notes.push(`invariant 1: SKIPPED account ${a.id} (user ${a.userId}) — named in QA_RECONCILE_IGNORE`);
      continue;
    }
    checked += 1;
    const ledger = byAccount.get(a.id) ?? new Prisma.Decimal(0);
    if (!d(a.balanceCredits).equals(ledger)) {
      fail(
        "1 — cached balance vs ledger sum",
        `account ${a.id} (user ${a.userId}): balanceCredits=${a.balanceCredits.toString()} but Σ ledger=${ledger.toString()} (drift ${d(a.balanceCredits).minus(ledger).toString()})`,
      );
    }
  }
  notes.push(`invariant 1: ${checked} account(s) checked`);
}

// ── 2. refunds bounded by their own reference's debits ──────────────────────

async function checkRefundBounds() {
  const rows = await prisma.creditLedgerEntry.groupBy({
    by: ["creditAccountId", "refType", "refId", "type"],
    _sum: { amountCredits: true },
    where: { type: { in: ["DEBIT", "REFUND"] } },
  });
  // JSON, not a delimiter. A refType or refId is arbitrary text, so any
  // separator character could appear inside one — and a NUL separator (the
  // trick `handoffSheetRowKey` uses) makes this source file read as BINARY to
  // git, which silently costs every future reviewer the diff.
  const key = (r: { creditAccountId: string; refType: string | null; refId: string | null }) =>
    JSON.stringify([r.creditAccountId, r.refType ?? "", r.refId ?? ""]);

  const debited = new Map<string, Prisma.Decimal>();
  const refunded = new Map<string, Prisma.Decimal>();
  for (const r of rows) {
    const target = r.type === "DEBIT" ? debited : refunded;
    target.set(key(r), d(r._sum.amountCredits).abs());
  }

  for (const [k, refund] of refunded) {
    const debit = debited.get(k) ?? new Prisma.Decimal(0);
    if (refund.greaterThan(debit)) {
      const [accountId, refType, refId] = JSON.parse(k) as [string, string, string];
      fail(
        "2 — Σ REFUND ≤ Σ |DEBIT| per reference",
        `account ${accountId}, ${refType || "(no refType)"}/${refId || "(no refId)"}: refunded ${refund.toString()} against a charge of ${debit.toString()}`,
      );
    }
  }
  notes.push(`invariant 2: ${refunded.size} refunded reference(s) checked`);
}

// ── 3. a charged EditRequest has its debit ──────────────────────────────────

const EDIT_REQUEST_REF_TYPE = "EDIT_REQUEST";

async function checkChargedEditRequests() {
  const charged = await prisma.editRequest.findMany({
    where: { creditsCharged: { gt: 0 } },
    select: { id: true, creatorUserId: true, creditsCharged: true, status: true },
  });
  if (charged.length === 0) {
    notes.push("invariant 3: no EditRequest carries creditsCharged > 0");
    return;
  }
  const debits = await prisma.creditLedgerEntry.findMany({
    where: {
      type: "DEBIT",
      refType: EDIT_REQUEST_REF_TYPE,
      refId: { in: charged.map((c) => c.id) },
    },
    select: { refId: true, amountCredits: true },
  });
  const byRef = new Map<string, Prisma.Decimal>();
  for (const e of debits) {
    if (!e.refId) continue;
    byRef.set(e.refId, (byRef.get(e.refId) ?? new Prisma.Decimal(0)).plus(d(e.amountCredits).abs()));
  }
  for (const c of charged) {
    const posted = byRef.get(c.id);
    if (!posted) {
      fail(
        "3 — a charged EditRequest has a matching DEBIT",
        `EditRequest ${c.id} (creator ${c.creatorUserId ?? "?"}, status ${c.status}) says creditsCharged=${c.creditsCharged} but no DEBIT exists at ${EDIT_REQUEST_REF_TYPE}/${c.id}`,
      );
      continue;
    }
    if (!posted.equals(new Prisma.Decimal(c.creditsCharged))) {
      fail(
        "3 — a charged EditRequest has a matching DEBIT",
        `EditRequest ${c.id}: creditsCharged=${c.creditsCharged} but Σ|DEBIT|=${posted.toString()}`,
      );
    }
  }
  notes.push(`invariant 3: ${charged.length} charged EditRequest(s) checked`);
}

// ── 4. one grant per account per cycle ──────────────────────────────────────

async function checkCycleGrants() {
  const grouped = await prisma.creditCycleEvent.groupBy({
    by: ["creditAccountId", "cycleKey", "kind"],
    _count: { _all: true },
    where: { kind: "GRANT" },
  });
  for (const g of grouped) {
    if (g._count._all > 1) {
      fail(
        "4 — one GRANT per (account, cycle)",
        `account ${g.creditAccountId}, cycle ${g.cycleKey}: ${g._count._all} GRANT events`,
      );
    }
  }
  notes.push(`invariant 4: ${grouped.length} (account, cycle) grant bucket(s) checked`);
}

// ── 5. a SHEET_PENDING post has its hold ────────────────────────────────────

const SCHEDULED_POST_REF_TYPE = "SCHEDULED_POST";

async function checkSheetPendingHolds() {
  const pending = await prisma.scheduledPost.findMany({
    where: { publishHandoff: "SHEET_PENDING" },
    select: { id: true, userId: true, scheduledAt: true },
  });
  if (pending.length === 0) {
    notes.push("invariant 5: no SHEET_PENDING posts");
    return;
  }
  // A user with no CreditAccount is not credit-metered, so there is no hold to
  // find. That is SKIPPED, never a violation — reporting it as one would train
  // everyone to ignore this invariant.
  const metered = new Set(
    (
      await prisma.creditAccount.findMany({
        where: { userId: { in: pending.map((p) => p.userId) } },
        select: { userId: true },
      })
    ).map((a) => a.userId),
  );
  const holds = new Set(
    (
      await prisma.creditLedgerEntry.findMany({
        where: {
          type: "DEBIT",
          refType: SCHEDULED_POST_REF_TYPE,
          refId: { in: pending.map((p) => p.id) },
        },
        select: { refId: true },
      })
    ).map((e) => e.refId ?? ""),
  );
  let skipped = 0;
  for (const p of pending) {
    if (!metered.has(p.userId)) {
      skipped += 1;
      continue;
    }
    if (!holds.has(p.id)) {
      fail(
        "5 — every SHEET_PENDING post has its credit hold",
        `ScheduledPost ${p.id} (user ${p.userId}, slot ${p.scheduledAt.toISOString()}) is SHEET_PENDING but no DEBIT exists at ${SCHEDULED_POST_REF_TYPE}/${p.id}`,
      );
    }
  }
  notes.push(
    `invariant 5: ${pending.length - skipped} metered SHEET_PENDING post(s) checked, ${skipped} skipped (owner is not credit-metered)`,
  );
}

// ── 6. one minted platform post per handoff row ─────────────────────────────

async function checkHandoffMints() {
  const handedOff = await prisma.scheduledPost.findMany({
    where: { publishHandoff: { not: null } },
    select: {
      id: true,
      publishHandoff: true,
      scheduledAt: true,
      targets: {
        select: {
          id: true,
          connectedAccountId: true,
          platformPost: { select: { id: true, platformPostId: true } },
        },
      },
    },
  });
  for (const post of handedOff) {
    const minted = post.targets
      .map((t) => t.platformPost)
      .filter((p): p is { id: string; platformPostId: string } => p != null);

    if (minted.length > post.targets.length) {
      fail(
        "6 — no duplicate PlatformPost per handoff row",
        `ScheduledPost ${post.id} (${post.publishHandoff}) has ${minted.length} minted platform posts for ${post.targets.length} target(s)`,
      );
    }
    // The same platform video claimed by two targets of one post IS a double
    // post, even though each target holds only one row.
    const seen = new Map<string, string>();
    for (const m of minted) {
      const prior = seen.get(m.platformPostId);
      if (prior) {
        fail(
          "6 — no duplicate PlatformPost per handoff row",
          `ScheduledPost ${post.id} (${post.publishHandoff}, slot ${post.scheduledAt.toISOString()}): platformPostId ${m.platformPostId} is minted twice (${prior} and ${m.id})`,
        );
      }
      seen.set(m.platformPostId, m.id);
    }
  }
  notes.push(`invariant 6: ${handedOff.length} handed-off post(s) checked`);
}

// ── main ────────────────────────────────────────────────────────────────────

async function main() {
  const target = assertLoopbackDatabaseUrl(process.env.DATABASE_URL);
  console.log(`[qa-reconcile] target ${target}`);
  if (IGNORED_USER_IDS.size > 0) {
    console.log(`[qa-reconcile] QA_RECONCILE_IGNORE: ${[...IGNORED_USER_IDS].join(", ")}`);
  }

  await checkBalances();
  await checkRefundBounds();
  await checkChargedEditRequests();
  await checkCycleGrants();
  await checkSheetPendingHolds();
  await checkHandoffMints();
  await prisma.$disconnect();

  console.log("");
  for (const n of notes) console.log(`  ${n}`);
  console.log("");

  if (violations.length === 0) {
    console.log("[qa-reconcile] ALL SIX INVARIANTS HELD.");
    return;
  }

  console.error(`[qa-reconcile] ${violations.length} VIOLATION(S):`);
  console.error("");
  for (const v of violations) {
    console.error(`  ✗ invariant ${v.invariant}`);
    console.error(`      ${v.detail}`);
  }
  console.error("");
  process.exitCode = 1;
}

await main();
