/**
 * PATCH /api/brand/maturity-payments/[id] — recovery lane for a
 * PayCycleMaturityPayment.
 *
 * SCOPE is deliberately narrow (brief item 8): the ONLY transition this route
 * performs is FAILED → PENDING — re-arming a definitively-failed maturity
 * payout so the owner can retry it via the Wise/PayPal dispatch route. This is
 * the maturity-window analogue of the per-Payment PATCH recovery branch, but
 * trimmed to the one transition maturity payments actually need:
 *   - No paid-state advance (SENT/CONFIRMED) — maturity payouts reach SENT only
 *     through the atomic-claim dispatch route, never a manual hand-flip.
 *   - No APPROVED lane — maturity payments are dispatched straight from PENDING.
 *
 * Four invariants protect the money path:
 *   1. FORWARD-ONLY status CAS: the flip is an `updateMany` guarded on
 *      `status = "FAILED"`, so a SENT/PENDING row (or a row that changed under a
 *      concurrent request) matches 0 rows → 409. A SENT row can NEVER be flipped
 *      back to PENDING to re-arm a SECOND real send.
 *   2. VERIFY-ON-RETRY fingerprint (brief item 5): the recipient fingerprint was
 *      frozen at the first dispatch attempt. Before re-arming, recompute it from
 *      the CURRENT CreatorPayoutInfo and refuse the retry if the destination
 *      changed — so a failed payout cannot be re-armed toward a destination that
 *      was edited while the row sat FAILED. The fingerprint itself is LEFT frozen
 *      (never cleared), so the subsequent dispatch also verifies (not refreezes).
 *   3. RE-ARM OVER-COMMIT GUARD (round 1 M1, tightened to PER-CREATOR in round 2 —
 *      single-owner rule): the settlement WAVES own re-attempts of a failed top-up.
 *      A FAILED row is excluded from the engine's baseline
 *      (`computeMaturitySettlementDelta`) BY DESIGN, so the next wave RE-MINTS its
 *      amount as a fresh PENDING row. Re-arming the FAILED row on top of that
 *      re-mint would leave TWO live rows for the same owed cents → double-pay once
 *      dispatch is wired (and could grow the escrow reservation twice). So this
 *      route FAILS CLOSED: before flipping FAILED→PENDING it checks that after the
 *      re-arm, THIS ROW'S CREATOR's live (non-FAILED) payment total on this
 *      settlement would not exceed what THAT CREATOR is owed
 *      (`computeMaturitySettlementOwedCentsForCreator`, the engine's OWN math —
 *      same reads, same per-creator formula, so the ceiling can never fork from the
 *      delta). If it would over-commit → 409; the row stays FAILED and the waves
 *      alone re-cover the amount.
 *
 *      WHY PER-CREATOR, NOT AGGREGATE (round 2): the invariant has to mean the same
 *      thing the ENGINE means, and the engine's delta is per creator with a floor at
 *      0 — a creator whose current total regressed to (or below) their close
 *      baseline is owed exactly nothing, and no other creator's growth changes that.
 *      An AGGREGATE ceiling (the round-1 form) let headroom belonging to creator B
 *      be consumed by a stale FAILED row of creator A: baseline A=100/B=100, A grows
 *      to 130 → a wave mints A:$30 → that payment FAILS; A then regresses to 100 (A
 *      owed 0) while B grows to 200 (B owed $100) with a wave having minted B:$60.
 *      Aggregate owed 100 vs live total 60 leaves $40 of headroom, so re-arming A's
 *      stale $30 passed (90 ≤ 100) and paid A money A is not owed. Scoping BOTH
 *      halves to `locked.creatorId` closes that: A's owed is 0, A's live rows sum to
 *      0, so 30 > 0 → 409. This deliberately refuses some re-arms the aggregate form
 *      allowed — those are exactly the over-paying ones.
 *
 *      RACE-SAFETY: every mint of a PayCycleMaturityPayment goes through exactly ONE
 *      writer — `settleCycleMaturity` (reached from `settleMaturityOnClose` on the
 *      next cycle close, and from the brand's manual confirm route; the nightly
 *      `sweepMaturitySettlements` never mints). That writer takes
 *      `acquirePayCycleBoundaryLock(tx, campaignId)` as the first statement of its
 *      transaction, so this guard takes the SAME per-campaign advisory lock, on the
 *      SAME campaign, and does the owed recompute + live-total sum + the flip inside
 *      ONE transaction under it. A concurrent wave mint (or a concurrent re-arm of a
 *      SECOND failed row on the same settlement) is therefore serialised: whichever
 *      takes the lock first defines the state the other reads, and the loser can never
 *      over-commit.
 *
 *      Minting is not the only thing this guard races, though (round 4, MAJOR-1). The
 *      nightly sweep never mints, but it IS the other path to terminality, and on a
 *      terminal outcome it writes `settledOwedByCreatorJson` — the very ceiling the
 *      TERMINALITY BOUND below reads. While that write sat outside any transaction,
 *      this guard could take the lock in the gap between the sweep's delta read and
 *      its write, still see a non-terminal status, pass against a LIVE ceiling that a
 *      view sync had since raised, and leave two live rows against books the sweep
 *      then froze at the older, lower figure. The sweep now performs its terminal
 *      decision and that write inside ONE transaction under this SAME lock, so this
 *      guard observes either the pre-sweep state or the fully-frozen post-sweep state
 *      and never the gap between them.
 *
 *      TERMINALITY BOUND (round 3, B1): "owed" is the ENGINE'S OWN BOOKS, not a live
 *      metric read. On a NON-terminal settlement the two coincide — the next wave will
 *      re-derive owed from current view counts, so tracking them is right. On a TERMINAL
 *      settlement (SETTLED/SKIPPED) they diverge and the live read is WRONG: no wave will
 *      EVER mint again (`settleCycleMaturity` fast-fails on SETTLED and throws on SKIPPED;
 *      `sweepMaturitySettlements` only scans PENDING/PARTIAL), yet a live ceiling keeps
 *      climbing as views sync post-window. That invented headroom re-opened the exact
 *      double-pay this guard exists to close: wave 1 mints $30 → dispatch FAILS (escrow
 *      reversed); wave 2 re-mints $30 → SENT; the final wave sees delta $0 and marks the
 *      settlement SETTLED with its books closed at $30; views then climb post-window, a
 *      live ceiling reads $90, and re-arming the ORIGINAL FAILED $30 passes (60 ≤ 90) —
 *      two live rows covering ONE $30 accrual. So the ceiling FREEZES at terminality:
 *      `computeMaturitySettlementOwedCentsForCreator` returns the per-creator snapshot
 *      persisted into `PayCycleMaturitySettlement.settledOwedByCreatorJson` in the same
 *      boundary-locked tx that marked it terminal. The legitimate mirror image still
 *      passes: when the FINAL wave's OWN mint is the row that failed, nothing else is
 *      live for that creator, so projected == frozen owed → allowed.
 *
 *      A row whose creator was deleted (`creatorId` is nullable — ON DELETE SET NULL
 *      keeps the financial record) is owed 0 by that same math and therefore can no
 *      longer be re-armed: fail-closed, and consistent with the fingerprint branch
 *      below, which already refuses a retry once the creator account is gone.
 *
 *      ── KNOWN DEAD-ENDS (accepted, fail-closed — not bugs, but not silent either) ──
 *      Four states make a FAILED row permanently un-re-armable THROUGH THIS LANE. In
 *      every one the engine would not mint for that creator either, so the guard is not
 *      inventing a refusal — but there is currently NO other recovery lane, so a real
 *      unpaid debt can end up with no in-product path. Each is pinned by a test.
 *
 *        (a) VANISHED METRICS (round 3, M2). If the creator's metrics drop out of the
 *            recompute — the connected account gets `disconnectedAt`, or every matching
 *            video is `excludeFromEarnings` / `markedIrrelevantAt` (all filtered inside
 *            `computePayCycleEntryValues`) — their current total collapses toward 0, so
 *            owed floors to 0 and EVERY re-arm 409s. A genuine $30 FAILED debt is then
 *            stuck: the next wave mints nothing for the same reason. Resolving it means
 *            fixing the underlying data (reconnect the account, un-exclude the video) so
 *            owed comes back, or paying out-of-band. ACCEPTED: paying against metrics the
 *            engine no longer recognises is the worse failure.
 *        (a') FROZEN-TOO-LOW (round 4, MINOR-3) — the SAME trap as (a) under a different
 *            name, and worth naming separately because (a) reads as "the metrics VANISHED"
 *            and this one needs no vanishing at all, just a PARTIAL DROP. If
 *            `current − closeBaseline` falls between the moment a top-up was minted and
 *            the moment the settlement goes terminal (a DOWNWARD `manualEarningsOverride`,
 *            one video flipped `excludeFromEarnings`, one account picking up
 *            `disconnectedAt` while others stay), the ceiling FREEZES at the lower figure.
 *            A $30 FAILED row against a frozen $20 ceiling then 409s ENTIRELY — the guard
 *            compares whole rows, so the row is refused outright rather than re-armed for
 *            the $20 that is still genuinely owed. NOT A REGRESSION: pre-freeze, the live
 *            ceiling read that same lower number and refused identically; freezing only
 *            fixes the number in place. Recovery is the same as (a) — restore the
 *            underlying figure, or pay out-of-band. A partial re-arm (splitting the row
 *            down to the surviving ceiling) is deliberately NOT implemented: it would
 *            mint money on a route whose entire safety argument is that it only ever
 *            re-arms an amount the engine already minted.
 *        (b) DELETED CREATOR — `creatorId` is NULL, owed is 0 (see above).
 *        (c) LEGACY TERMINAL SETTLEMENT — terminal with no `settledOwedByCreatorJson`
 *            snapshot (it went terminal before that column shipped). The ceiling is 0,
 *            i.e. zero headroom, so any positive re-arm 409s. Deliberate: a legacy row
 *            cannot prove what it settled, and guessing high on a money path re-opens B1.
 *
 *   4. ESCROW HEADROOM GUARD (rolling settlement). This route WRITES no escrow
 *      state — the reversal that returned a failed payout's cents to the
 *      reservation was posted by the dispatch route, and the retry re-consumes
 *      them there (BEFORE its send). But it must READ that state, because being
 *      OWED the money and the reservation still HOLDING it are two different
 *      facts, and rolling settlement pulled them apart.
 *
 *      The old comment here claimed reservation state could be ignored outright,
 *      on the premise that reversed cents had exactly one possible consumer: the
 *      retry of the payment they belonged to. That was true while a settlement
 *      settled in ONE wave. Now `evaluateMaturityWaveGate` tops up only the
 *      shortfall between a new wave's owed and the reservation's un-consumed
 *      `remaining`, and reversal-re-opened cents are indistinguishable from free
 *      headroom — so a LATER WAVE can consume a FAILED payment's funding. Owed
 *      says yes (the ceiling grew with the creator's metrics); the reservation
 *      says there is nothing left. Invariant 3 alone would re-arm such a row and
 *      hand the owner a PENDING payment that can only ever be refused at
 *      dispatch. So the guard ALSO reads the settlement's reservation, inside the
 *      SAME boundary-locked transaction (no second lock, no escrow-account lock —
 *      the repo-wide boundary → escrow-account ordering is never exercised, let
 *      alone inverted, from here) and refuses when the un-consumed balance cannot
 *      cover this row. A row whose escrow debit still STANDS (nothing reversed
 *      it) needs no headroom and is unaffected; so is any `escrowBacked: false`
 *      row.
 *
 *      NOT the safety boundary — an EARLINESS one. The money-safe refusal is the
 *      dispatch route's pre-send consume, which aborts with zero money moved.
 *      This guard exists so the refusal happens where the owner asked, with a
 *      message that says what to do about it. Being read-only and lock-light, it
 *      can go stale against a concurrent retry of a DIFFERENT payment on the same
 *      settlement; that costs a late 409, never a payout.
 */
import { NextRequest, NextResponse } from "next/server";
import { Prisma } from "@prisma/client";
import { z } from "zod";
import { requireBrandSession } from "@/lib/brand-auth";
import { guardAdminImpersonation } from "@/lib/admin/impersonation";
import { prisma } from "@/lib/prisma";
import { toNum } from "@/lib/money";
import { decrypt } from "@/lib/encrypt";
import { blockIfCommunityOrg } from "@/lib/community";
import { recipientFingerprint } from "@/lib/payout/recipient-fingerprint";
import { acquirePayCycleBoundaryLock } from "@/lib/pay-cycle-boundary-lock";
import { computeMaturitySettlementOwedCentsForCreator } from "@/lib/pay-cycle-service";
import { checkMaturityRearmEscrowHeadroomInTx } from "@/lib/escrow/maturity-dispatch";

const patchSchema = z.object({
  // Recovery-only: PENDING is the sole legal target on this route.
  status: z.literal("PENDING"),
});

interface CreatorPayoutDetails {
  paypalEmail?: string;
  wiseEmail?: string;
  wisePaymentLink?: string;
}

export async function PATCH(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
): Promise<NextResponse> {
  const { brandId, teamRole, error } = await requireBrandSession();
  if (error) return error;

  // Same money-action stack as the dispatch routes: re-arming a FAILED payout is
  // a money action (it makes the row payable again), so it is OWNER-only, blocks
  // admin act-as, and blocks metrics-only community orgs.
  if (teamRole !== "OWNER") {
    return NextResponse.json(
      { error: "Only owners can update a maturity payment's status" },
      { status: 403 },
    );
  }
  const guarded = await guardAdminImpersonation();
  if (guarded) return guarded;
  const communityBlocked = await blockIfCommunityOrg(brandId!);
  if (communityBlocked) return communityBlocked;

  const { id } = await params;

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }
  const parsed = patchSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      {
        error:
          parsed.error.issues[0]?.message ??
          "Only a FAILED → PENDING recovery is supported on this route",
      },
      { status: 400 },
    );
  }

  const existing = await prisma.payCycleMaturityPayment.findFirst({
    where: { id, brandId: brandId! },
    select: {
      brandId: true,
      creatorId: true,
      // NOTE (round 3, MI3): `status` is deliberately NOT selected here. The
      // authoritative FAILED check is the re-read INSIDE the boundary-locked
      // transaction below (plus the updateMany CAS); a pre-lock status read is
      // stale by construction and was dead code.
      recipientFingerprint: true,
      // Round 1 (M1): the origin pay cycle + campaign the over-commit guard needs
      // — payCycleId to recompute the owed ceiling for this row's creator,
      // campaignId to take the SAME boundary lock the settlement waves mint under.
      settlement: {
        select: {
          payCycleId: true,
          payCycle: { select: { campaignId: true } },
        },
      },
    },
  });
  if (!existing) {
    return NextResponse.json({ error: "Maturity payment not found" }, { status: 404 });
  }

  // Defensive org-root self-payment backstop (mirrors the dispatch routes).
  if (existing.creatorId && existing.brandId && existing.creatorId === existing.brandId) {
    return NextResponse.json({ error: "This payment is not payable." }, { status: 422 });
  }

  // ── VERIFY-ON-RETRY fingerprint (brief item 5) ─────────────────────────────
  // Only when a fingerprint was frozen (i.e. the row was actually dispatched
  // before). Recompute from the CURRENT payout destination and refuse if it
  // drifted. Fail-closed: an unreadable/missing destination blocks the retry
  // rather than silently re-arming toward an unknown target.
  if (existing.recipientFingerprint) {
    if (!existing.creatorId) {
      return NextResponse.json(
        { error: "This payment's creator account no longer exists." },
        { status: 409 },
      );
    }
    const payoutInfo = await prisma.creatorPayoutInfo.findUnique({
      where: { creatorId_brandId: { creatorId: existing.creatorId, brandId: brandId! } },
    });
    if (!payoutInfo || (payoutInfo.method !== "WISE" && payoutInfo.method !== "PAYPAL")) {
      return NextResponse.json(
        { error: "Creator has not provided payout details for this brand" },
        { status: 400 },
      );
    }
    let details: CreatorPayoutDetails;
    try {
      details = JSON.parse(decrypt(payoutInfo.details)) as CreatorPayoutDetails;
    } catch {
      return NextResponse.json(
        { error: "Unable to read creator payout details. Ask the creator to re-enter them" },
        { status: 500 },
      );
    }
    let current: string;
    try {
      current = recipientFingerprint({
        method: payoutInfo.method,
        wiseEmail: details.wiseEmail?.trim(),
        paypalEmail: details.paypalEmail?.trim(),
      });
    } catch (err: unknown) {
      // fingerprintKey() fails closed on a missing/malformed ENCRYPTION_KEY.
      return NextResponse.json(
        {
          error:
            err instanceof Error ? err.message : "Unable to fingerprint recipient",
        },
        { status: 500 },
      );
    }
    if (current !== existing.recipientFingerprint) {
      return NextResponse.json(
        {
          error:
            "Payout destination changed since this payout was first attempted — refusing to re-arm it toward the new destination. Ask the creator to confirm their details, then dispatch a fresh payment.",
        },
        { status: 409 },
      );
    }
  }

  // ── RE-ARM OVER-COMMIT GUARD + FORWARD-ONLY recovery CAS (round 1 M1;
  //    per-creator since round 2) ───────────────────────────────────────────
  // Single-owner rule (see invariant 3 in the module doc): the settlement waves
  // own re-attempts of a failed top-up, so re-arming a FAILED row is legal ONLY
  // while it would not push THIS ROW'S CREATOR's live (non-FAILED) payment total
  // over what THAT CREATOR is owed — per creator, matching the engine's own
  // per-creator floor-at-0 delta (round 2). The owed recompute, the live-total
  // sum and the FAILED→PENDING flip all run inside ONE transaction under the SAME
  // per-campaign boundary advisory lock the waves take
  // (`acquirePayCycleBoundaryLock`) — so a concurrent wave mint is serialised
  // against this guard: whichever grabs the lock first defines the state the
  // other reads, and the loser can never over-commit.
  const payCycleId = existing.settlement.payCycleId;
  const campaignId = existing.settlement.payCycle.campaignId;

  const outcome = await prisma.$transaction(
    async (tx) => {
      // MUST be the FIRST statement in this tx, keyed on the settlement's OWN
      // pay cycle's campaignId — the same key `settleCycleMaturity` locks on.
      // Pinned by route.rearm-lock.test.ts (a wrong key, a brandId key, or a
      // lock moved after the reads all fail that suite).
      //
      // ACCEPTED COST (round 3, MI1): this per-campaign advisory lock is held
      // across the owed recompute, which scans the brand's posts for the cycle,
      // inside a 30s tx. That is latency/liveness only — it briefly serialises
      // this campaign's cycle-boundary writers behind a recovery action — and is
      // accepted rather than narrowed, because reading owed OUTSIDE the lock is
      // exactly the TOCTOU the guard exists to close.
      await acquirePayCycleBoundaryLock(tx, campaignId);

      // Re-read FRESH under the lock — a concurrent dispatch could have moved
      // this row out of FAILED, or a wave could have minted alongside it, since
      // the pre-lock reads above.
      const locked = await tx.payCycleMaturityPayment.findFirst({
        where: { id, brandId: brandId! },
        select: {
          status: true,
          settlementId: true,
          amount: true,
          creatorId: true,
          escrowBacked: true,
        },
      });
      if (!locked) return { kind: "notfound" as const };
      if (locked.status !== "FAILED") return { kind: "not_failed" as const };

      // BOTH halves of the comparison are scoped to the locked row's creator:
      // that creator's owed (the engine's per-creator delta entry, floored at 0)
      // vs that creator's live rows. `creatorId: null` is a legitimate scope of
      // its own here — Prisma renders it as IS NULL, so a deleted-creator row is
      // summed against other deleted-creator rows and against an owed of 0.
      const owedCents = await computeMaturitySettlementOwedCentsForCreator(
        payCycleId,
        locked.creatorId,
        tx,
      );
      const liveRows = await tx.payCycleMaturityPayment.findMany({
        where: {
          settlementId: locked.settlementId,
          creatorId: locked.creatorId,
          status: { not: "FAILED" },
        },
        select: { amount: true },
      });
      // Σ this creator's non-FAILED amounts, INCLUDING this row as if it were
      // re-armed. Stay in Decimal to the last step (money columns are
      // Decimal(12,2)); only the whole-cent projection collapses to a number for
      // the ≤ owed compare, rounded the SAME way the engine rounds its
      // per-creator delta.
      let projected = new Prisma.Decimal(locked.amount);
      for (const row of liveRows) projected = projected.plus(row.amount);
      const projectedCents = projected
        .mul(100)
        .toDecimalPlaces(0, Prisma.Decimal.ROUND_HALF_UP)
        .toNumber();
      if (projectedCents > owedCents) {
        return { kind: "over_commit" as const, owedCents, projectedCents };
      }

      // ── ESCROW HEADROOM GUARD ──────────────────────────────────────────────
      // Being OWED the money is not the same as the escrow reservation still
      // HOLDING it. `escrowBacked === false` is off-escrow and never touches a
      // reservation; `true` or NULL (legacy) probes, exactly as
      // `getMaturityEscrowContext` routes the dispatch.
      //
      // Rolling settlement is what makes this reachable: a definitive failure
      // credits the payment's cents back into the settlement's reservation, and
      // `evaluateMaturityWaveGate` cannot tell those re-opened cents from free
      // headroom — so a LATER WAVE can consume them, leaving a row that is still
      // owed but no longer funded. Re-arming it would produce a PENDING row whose
      // retry is refused at dispatch (fail-closed, before any send). Refuse HERE
      // instead, where the owner is actually asking and can be told why.
      //
      // Read-only and INSIDE this same boundary-locked transaction — no second
      // lock, and no escrow-account lock, so the repo-wide boundary → escrow
      // ordering cannot be inverted from here. That makes it advisory against a
      // concurrent retry of a DIFFERENT payment on the same settlement; the
      // pre-send consume remains the authoritative, money-safe refusal.
      if (locked.escrowBacked !== false) {
        const headroom = await checkMaturityRearmEscrowHeadroomInTx(tx, {
          maturityPaymentId: id,
          settlementId: locked.settlementId,
          amountCents: new Prisma.Decimal(locked.amount)
            .mul(100)
            .toDecimalPlaces(0, Prisma.Decimal.ROUND_HALF_UP)
            .toNumber(),
        });
        if (!headroom.ok) {
          return {
            kind: "escrow_unfunded" as const,
            remainingCents: headroom.remainingCents,
            requiredCents: headroom.requiredCents,
          };
        }
      }

      const recovered = await tx.payCycleMaturityPayment.updateMany({
        where: { id, brandId: brandId!, status: "FAILED" },
        data: { status: "PENDING", failureReason: null },
      });
      // The CAS still backstops the status re-read above against a same-lock race
      // (belt-and-suspenders — the lock already serialises us).
      if (recovered.count === 0) return { kind: "not_failed" as const };
      return { kind: "ok" as const };
    },
    { timeout: 30_000, maxWait: 5_000 },
  );

  if (outcome.kind === "notfound") {
    return NextResponse.json({ error: "Maturity payment not found" }, { status: 404 });
  }
  if (outcome.kind === "over_commit") {
    return NextResponse.json(
      {
        error:
          "This maturity payment cannot be re-armed — this creator's amount was already " +
          "re-covered by a later settlement wave (or this creator is no longer owed anything " +
          "on this settlement), so re-arming it would over-commit what this creator is owed " +
          "and pay the same top-up twice. The settlement waves own re-attempts of a failed " +
          "top-up; there is nothing left for this row to pay.",
        // Same keys as round 1; the NUMBERS are now scoped to this row's creator
        // (that creator's owed, and that creator's live total incl. this row).
        owedCents: outcome.owedCents,
        liveTotalCents: outcome.projectedCents,
      },
      { status: 409 },
    );
  }
  if (outcome.kind === "escrow_unfunded") {
    return NextResponse.json(
      {
        error:
          "This maturity payment cannot be re-armed — the escrow funds reserved for it were " +
          "released back when it failed and have since been drawn down by a later settlement " +
          "wave, so this settlement's escrow reservation no longer covers it. No money can be " +
          "sent against it. Add escrow funds for this UGC deal and a later settlement wave " +
          "will re-cover this amount.",
        reason: "ESCROW_UNFUNDED",
        reservationRemainingCents: outcome.remainingCents,
        requiredCents: outcome.requiredCents,
      },
      { status: 409 },
    );
  }
  if (outcome.kind === "not_failed") {
    return NextResponse.json(
      {
        error:
          "This maturity payment cannot be re-armed — it is not in a FAILED state.",
      },
      { status: 409 },
    );
  }

  const updated = await prisma.payCycleMaturityPayment.findUniqueOrThrow({
    where: { id },
    include: { creator: { select: { id: true, name: true, email: true } } },
  });
  return NextResponse.json({ ...updated, amount: toNum(updated.amount) });
}
