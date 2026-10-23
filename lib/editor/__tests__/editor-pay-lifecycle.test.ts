/**
 * THE EDITOR-PAY LIFECYCLE INVARIANT — asserted END TO END, never per-transition.
 *
 * ═══ THE ONE PROPERTY ══════════════════════════════════════════════════════
 * For ANY single edit request, across EVERY path (claim → deliver → revise →
 * release → late-repool → late-refund → escalate, in any order):
 *
 *     EXACTLY ONE EDITOR ENDS UP PAID, OR NONE DOES.
 *     NEVER TWO. NEVER A SECOND EDITOR WORKING FOR FREE.
 *
 * ═══ WHY IT IS WRITTEN THIS WAY AND NOT AS TRANSITION TESTS ════════════════
 * The defect this file exists to prevent is not reachable from any SINGLE
 * transition — every individual step is defensible on its own. It only appears
 * in a SEQUENCE: editor A claims (and is now paid, per the 2026-08-15 ruling),
 * the job is re-pooled, editor B claims and delivers, and
 * `EditorEarning.editRequestId`'s uniqueness silently pays B nothing. A suite of
 * per-transition tests passes that scenario with flying colours.
 *
 * So every test below drives a REAL sequence through the REAL functions and then
 * asks ONE question of the resulting database — `assertPayInvariant` — rather
 * than asserting intermediate shapes. The helper is deliberately the only place
 * that knows what "paid" means, so the definition cannot drift between cases.
 *
 * ⚠️ "PAID" MEANS A **LIVE** ACCRUAL. A forfeited accrual is money the editor
 * does NOT have: it is excluded from the withdrawable balance
 * (lib/editor/withdrawal.ts sums `status: "RECORDED"`) and refused by the payout
 * rail (lib/editor/payout.ts:215). The row survives for the audit trail, which
 * is exactly why the invariant counts LIVE rows and not rows.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createFakeMarketplacePrisma } from "@/lib/editor/__tests__/fake-marketplace-prisma";

const fake = createFakeMarketplacePrisma();

vi.mock("@/lib/prisma", () => ({
  get prisma() {
    return fake.client;
  },
}));

vi.mock("@/lib/notification-service", () => ({
  createNotification: vi.fn(async () => ({ ok: true, notificationId: "n1" })),
}));
vi.mock("@/lib/editor/request-emails", () => ({
  sendEditorClaimConfirmedEmail: vi.fn(async () => ({ sent: true, deduped: false })),
  sendEditorClaimReturnedEmail: vi.fn(async () => ({ sent: true, deduped: false })),
  sendCreatorRequestClaimedEmail: vi.fn(async () => ({ sent: true, deduped: false })),
  sendCreatorRequestDeliveredEmail: vi.fn(async () => ({ sent: true, deduped: false })),
  sendCreatorRequestReturnedEmail: vi.fn(async () => ({ sent: true, deduped: false })),
  sendCreatorRequestCancelledEmail: vi.fn(async () => ({ sent: true, deduped: false })),
  sendCreatorPostHeldEmail: vi.fn(async () => ({ sent: true, deduped: false })),
  sendCreatorPostRescheduleEmail: vi.fn(async () => ({ sent: true, deduped: false })),
  resolveMailableUser: vi.fn(async () => null),
}));
vi.mock("@/lib/alerts/editor-releases", () => ({
  alertEditorRevisionEscalated: vi.fn(async () => undefined),
}));

import { countActiveClaims } from "@/lib/editor/capacity";
import {
  EDITOR_EARNING_STATUS_FORFEITED,
  EDITOR_EARNING_STATUS_RECORDED,
  EDITOR_FORFEIT_REASON,
  getEditorEarningsSummary,
} from "@/lib/editor/earnings";
import {
  EDIT_REQUEST_STATUS,
  LATE_DECISION_REFUSAL,
  RELEASE_REFUSAL,
  claimEditRequest,
  createEditRequest,
  deliverEditRequest,
  refundLateEditRequest,
  releaseEditRequestByEditor,
  repoolLateEditRequest,
  requestEditRevision,
} from "@/lib/editor/requests";
import {
  EDIT_REQUEST_DELIVERY_WINDOW_MS,
  EDIT_REQUEST_LATE_DECISION_GRACE_MS,
} from "@/lib/editor/windows";
import { sweepEditRequestTimeouts } from "@/lib/editor/request-sweep";
import { editDeliveryPrefix } from "@/lib/editor/requests";

const CREATOR = "u_creator";
const ORG = "org_a";
const EDITOR_A = "ed_a";
const EDITOR_B = "ed_b";
const EDITOR_C = "ed_c";

let refCounter = 0;

async function seedWorld() {
  fake.seedUser({ id: CREATOR, plan: "MAX", brandId: ORG, name: "Nova" });
  await fake.seedCredits(CREATOR, 10_000);
  fake.seedEditor(EDITOR_A, { globalScope: true });
  fake.seedEditor(EDITOR_B, { globalScope: true });
  fake.seedEditor(EDITOR_C, { globalScope: true });
}

async function submit(videoCount = 1): Promise<string> {
  refCounter += 1;
  const created = await createEditRequest({
    creatorUserId: CREATOR,
    plan: "MAX",
    referenceVideoId: `https://www.tiktok.com/@ref/video/${refCounter}`,
    brandId: ORG,
    title: "A job",
    videoCount,
  });
  if (!created.ok) throw new Error(`setup failed: ${created.reason}`);
  return created.editRequestId;
}

async function deliver(id: string, editorUserId: string) {
  return deliverEditRequest(id, editorUserId, null, {
    assetPath: `${editDeliveryPrefix(id)}cut.mp4`,
  });
}

/** Push a CLAIMED job past its delivery deadline without waiting 24 real hours. */
function makeLate(id: string, byMs = 60_000) {
  const row = fake.editRequests.get(id);
  if (!row) throw new Error("makeLate: no such request");
  row.deliveryDeadlineAt = new Date(Date.now() - byMs);
}

/** Every accrual on one request, live and forfeited alike. */
function earningsFor(id: string) {
  return [...fake.editorEarnings.values()].filter((e) => e.editRequestId === id);
}

/**
 * ═══ THE INVARIANT, IN ONE PLACE ═══════════════════════════════════════════
 * Asserts the whole property, not a piece of it:
 *
 *   · AT MOST ONE editor holds a LIVE accrual (never two);
 *   · that editor, if any, is `expectPaid` (never the wrong one);
 *   · every OTHER editor who touched the job holds no live accrual, and any
 *     accrual they lost is FORFEITED WITH A REASON, A TIME AND AN ACTOR —
 *     never deleted, never silently left RECORDED;
 *   · the live accrual is worth what an accrual is worth (no zero-value stub).
 *
 * `expectPaid: null` asserts NOBODY is paid.
 */
function assertPayInvariant(id: string, expectPaid: string | null) {
  const all = earningsFor(id);
  const live = all.filter((e) => e.status === EDITOR_EARNING_STATUS_RECORDED);

  // NEVER TWO. This is the whole point of the file.
  expect(
    live.map((e) => e.editorUserId),
    "more than one editor holds a live accrual for one request",
  ).toHaveLength(expectPaid === null ? 0 : 1);

  if (expectPaid === null) {
    expect(live).toEqual([]);
  } else {
    expect(live[0]?.editorUserId).toBe(expectPaid);
    expect(live[0]?.amountCents).toBeGreaterThan(0);
  }

  // Every accrual that is NOT the live one must be a properly-stamped forfeit.
  for (const e of all) {
    if (e.status === EDITOR_EARNING_STATUS_RECORDED) continue;
    expect(
      e.status,
      "an accrual left this request neither live nor forfeited",
    ).toBe(EDITOR_EARNING_STATUS_FORFEITED);
    expect(e.forfeitedAt, "a forfeit with no timestamp").toBeInstanceOf(Date);
    expect(
      Object.values(EDITOR_FORFEIT_REASON),
      "a forfeit with an unrecognised reason",
    ).toContain(e.forfeitReason);
  }

  // Nothing is ever destroyed: an accrual that existed still exists.
  return { all, live };
}

/** What the editor's own dashboard would tell them they have earned. */
async function summaryCents(editorUserId: string): Promise<number> {
  return (await getEditorEarningsSummary(editorUserId)).totalCents;
}

beforeEach(async () => {
  fake.reset();
  vi.clearAllMocks();
  refCounter = 0;
  await seedWorld();
});

// ═══════════════════════════════════════════════════════════════════════════
// THE MINT MOVED TO CLAIM
// ═══════════════════════════════════════════════════════════════════════════

describe("pay on request — the earliest reachable mint is CLAIM", () => {
  it("a CLAIM alone pays the editor, with no delivery anywhere in sight", async () => {
    const id = await submit();
    // Nothing has been claimed, so nobody is owed anything.
    assertPayInvariant(id, null);

    const claim = await claimEditRequest(id, EDITOR_A, null);
    expect(claim.ok).toBe(true);

    // ⚠️ THE RULING: "for editor switch to paid on request not on delivery".
    // The job is still CLAIMED — no cut has been handed in — and the editor is
    // already paid.
    expect(fake.editRequests.get(id)?.status).toBe(EDIT_REQUEST_STATUS.CLAIMED);
    expect(fake.editRequests.get(id)?.deliveredAt).toBeNull();
    assertPayInvariant(id, EDITOR_A);
  });

  it("DELIVERING afterwards does not pay a second time", async () => {
    const id = await submit();
    await claimEditRequest(id, EDITOR_A, null);
    const paidAtClaim = await summaryCents(EDITOR_A);

    const delivered = await deliver(id, EDITOR_A);
    expect(delivered.ok).toBe(true);

    assertPayInvariant(id, EDITOR_A);
    // The @unique-backed no-op: one job, one accrual, whatever the retries.
    expect(earningsFor(id)).toHaveLength(1);
    expect(await summaryCents(EDITOR_A)).toBe(paidAtClaim);
  });

  it("a LOST claim race pays nobody but the winner", async () => {
    const id = await submit();
    const [a, b] = await Promise.all([
      claimEditRequest(id, EDITOR_A, null),
      claimEditRequest(id, EDITOR_B, null),
    ]);
    const winner = a.ok ? EDITOR_A : EDITOR_B;
    expect([a.ok, b.ok].filter(Boolean)).toHaveLength(1);

    // The loser matched 0 rows in the CAS, so they never reached the mint.
    assertPayInvariant(id, winner);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// THE THREE NON-DELIVERY PATHS — THE FIRST EDITOR LOSES THE PAYMENT
// ═══════════════════════════════════════════════════════════════════════════

describe("voluntary release — allowed now, and it forfeits the payment", () => {
  it("releases, forfeits with a stamped reason, and lets the NEXT editor be paid", async () => {
    const id = await submit();
    await claimEditRequest(id, EDITOR_A, null);
    assertPayInvariant(id, EDITOR_A);

    // ⚠️ THE BLANKET REFUSAL IS GONE. This used to return ALREADY_EARNED.
    const released = await releaseEditRequestByEditor(id, EDITOR_A, null, {
      reasonCode: "TOO_BUSY",
    });
    expect(released.ok).toBe(true);

    // A forfeits...
    assertPayInvariant(id, null);
    expect(await summaryCents(EDITOR_A)).toBe(0);
    const forfeited = earningsFor(id);
    expect(forfeited).toHaveLength(1);
    expect(forfeited[0].forfeitReason).toBe(
      EDITOR_FORFEIT_REASON.VOLUNTARY_RELEASE,
    );
    expect(forfeited[0].forfeitedByUserId).toBe(EDITOR_A);
    // ...and the accrual SURVIVES. It is history, not a deletion.
    expect(forfeited[0].editorUserId).toBe(EDITOR_A);

    // ⚠️ THE DEFECT THIS WHOLE FILE EXISTS FOR: editor B must be genuinely
    // payable. Under the old @unique this claim minted nothing at all.
    const reclaim = await claimEditRequest(id, EDITOR_B, null);
    expect(reclaim.ok).toBe(true);
    assertPayInvariant(id, EDITOR_B);
    expect(await summaryCents(EDITOR_B)).toBeGreaterThan(0);

    // B delivers and keeps it. One job, one paid editor, and it is the one who
    // actually did the work.
    expect((await deliver(id, EDITOR_B)).ok).toBe(true);
    assertPayInvariant(id, EDITOR_B);
    expect(await summaryCents(EDITOR_A)).toBe(0);
  });

  it("survives a THREE-editor chain: only the last one holds money", async () => {
    const id = await submit();
    for (const ed of [EDITOR_A, EDITOR_B]) {
      expect((await claimEditRequest(id, ed, null)).ok).toBe(true);
      expect(
        (await releaseEditRequestByEditor(id, ed, null, { reasonCode: "PERSONAL" }))
          .ok,
      ).toBe(true);
      assertPayInvariant(id, null);
    }
    expect((await claimEditRequest(id, EDITOR_C, null)).ok).toBe(true);
    expect((await deliver(id, EDITOR_C)).ok).toBe(true);

    assertPayInvariant(id, EDITOR_C);
    // Two forfeited rows plus one live one — the full history is on the table.
    expect(earningsFor(id)).toHaveLength(3);
    expect(await summaryCents(EDITOR_A)).toBe(0);
    expect(await summaryCents(EDITOR_B)).toBe(0);
  });

  it("a release AFTER delivering is refused — the work is in, the pay is earned", async () => {
    const id = await submit();
    await claimEditRequest(id, EDITOR_A, null);
    expect((await deliver(id, EDITOR_A)).ok).toBe(true);

    const res = await releaseEditRequestByEditor(id, EDITOR_A, null, {
      reasonCode: "TOO_BUSY",
    });
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.reason).toBe(RELEASE_REFUSAL.NOT_CLAIMED);
    assertPayInvariant(id, EDITOR_A);
  });
});

describe("past the deadline — the CREATOR chooses", () => {
  it("REFUSES either choice while the job is still inside its window", async () => {
    const id = await submit();
    await claimEditRequest(id, EDITOR_A, null);

    const early = await repoolLateEditRequest(id, CREATOR);
    expect(early.ok).toBe(false);
    if (!early.ok) expect(early.reason).toBe(LATE_DECISION_REFUSAL.NOT_LATE);

    const earlyRefund = await refundLateEditRequest(id, CREATOR);
    expect(earlyRefund.ok).toBe(false);

    // A refused choice must touch NOTHING — not the job, not the money.
    expect(fake.editRequests.get(id)?.status).toBe(EDIT_REQUEST_STATUS.CLAIMED);
    assertPayInvariant(id, EDITOR_A);
  });

  it("RE-POOL forfeits the late editor and makes the next one payable", async () => {
    const id = await submit();
    await claimEditRequest(id, EDITOR_A, null);
    makeLate(id);

    const res = await repoolLateEditRequest(id, CREATOR);
    expect(res.ok).toBe(true);

    assertPayInvariant(id, null);
    expect(earningsFor(id)[0].forfeitReason).toBe(
      EDITOR_FORFEIT_REASON.LATE_REPOOL,
    );
    // WHOSE ACTION: the creator's, not the editor's.
    expect(earningsFor(id)[0].forfeitedByUserId).toBe(CREATOR);
    // The slot frees, so a late editor stops occupying their own cap.
    expect(await countActiveClaims(EDITOR_A)).toBe(0);

    expect((await claimEditRequest(id, EDITOR_B, null)).ok).toBe(true);
    expect((await deliver(id, EDITOR_B)).ok).toBe(true);
    assertPayInvariant(id, EDITOR_B);
  });

  it("REFUND forfeits the late editor, cancels, and gives the credits back", async () => {
    const before = balance();
    const id = await submit();
    expect(balance()).toBeLessThan(before);
    await claimEditRequest(id, EDITOR_A, null);
    makeLate(id);

    const res = await refundLateEditRequest(id, CREATOR);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.refundedCredits).toBeGreaterThan(0);

    expect(fake.editRequests.get(id)?.status).toBe(EDIT_REQUEST_STATUS.CANCELLED);
    expect(balance()).toBe(before);
    assertPayInvariant(id, null);
    expect(earningsFor(id)[0].forfeitReason).toBe(
      EDITOR_FORFEIT_REASON.LATE_REFUND,
    );
  });

  it("a late editor who DELIVERS before the creator acts keeps the money", async () => {
    const id = await submit();
    await claimEditRequest(id, EDITOR_A, null);
    makeLate(id);

    // Late, but the work came in and the creator never chose. The deadline
    // passing is not itself a forfeiture — only the creator's CHOICE is.
    expect((await deliver(id, EDITOR_A)).ok).toBe(true);
    assertPayInvariant(id, EDITOR_A);

    // ...and the choice is no longer available on a delivered job.
    const late = await repoolLateEditRequest(id, CREATOR);
    expect(late.ok).toBe(false);
    assertPayInvariant(id, EDITOR_A);
  });

  it("only the OWNING creator may choose", async () => {
    fake.seedUser({ id: "u_stranger", plan: "MAX" });
    const id = await submit();
    await claimEditRequest(id, EDITOR_A, null);
    makeLate(id);

    const res = await repoolLateEditRequest(id, "u_stranger");
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.reason).toBe(LATE_DECISION_REFUSAL.NOT_FOUND);
    assertPayInvariant(id, EDITOR_A);
  });

  it("a double-clicked choice forfeits ONCE and refunds ONCE", async () => {
    const before = balance();
    const id = await submit();
    await claimEditRequest(id, EDITOR_A, null);
    makeLate(id);

    expect((await refundLateEditRequest(id, CREATOR)).ok).toBe(true);
    const second = await refundLateEditRequest(id, CREATOR);
    expect(second.ok).toBe(false);

    expect(balance()).toBe(before);
    expect(earningsFor(id)).toHaveLength(1);
    assertPayInvariant(id, null);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// THE JOB THAT NOBODY ACTS ON
// ═══════════════════════════════════════════════════════════════════════════

describe("a late job the creator never touches does not sit forever", () => {
  it("the sweep does NOT act during the creator's grace period", async () => {
    const id = await submit();
    await claimEditRequest(id, EDITOR_A, null);
    makeLate(id);

    await sweepEditRequestTimeouts(new Date());

    // The choice is the creator's. Sweeping it away immediately would take that
    // choice from them the instant the clock ticked over.
    expect(fake.editRequests.get(id)?.status).toBe(EDIT_REQUEST_STATUS.CLAIMED);
    assertPayInvariant(id, EDITOR_A);
  });

  it("auto-refunds once the grace expires, and forfeits the editor", async () => {
    const before = balance();
    const id = await submit();
    await claimEditRequest(id, EDITOR_A, null);
    makeLate(id, EDIT_REQUEST_LATE_DECISION_GRACE_MS + 60_000);

    await sweepEditRequestTimeouts(new Date());

    expect(fake.editRequests.get(id)?.status).toBe(EDIT_REQUEST_STATUS.CANCELLED);
    expect(balance()).toBe(before);
    assertPayInvariant(id, null);
    expect(earningsFor(id)[0].forfeitReason).toBe(
      EDITOR_FORFEIT_REASON.LATE_AUTO_REFUND,
    );
    // Nobody's deliberate act — the system's. Recorded as such, not blamed on
    // the creator who did nothing.
    expect(earningsFor(id)[0].forfeitedByUserId).toBeNull();
  });

  it("a repeated sweep tick refunds once and forfeits once", async () => {
    const before = balance();
    const id = await submit();
    await claimEditRequest(id, EDITOR_A, null);
    makeLate(id, EDIT_REQUEST_LATE_DECISION_GRACE_MS + 60_000);

    await sweepEditRequestTimeouts(new Date());
    await sweepEditRequestTimeouts(new Date());

    expect(balance()).toBe(before);
    expect(earningsFor(id)).toHaveLength(1);
    assertPayInvariant(id, null);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// REVISIONS AND ESCALATION — THE PATHS THAT MUST *NOT* MOVE MONEY
// ═══════════════════════════════════════════════════════════════════════════

describe("revisions and escalation leave the money exactly where it is", () => {
  it("keeps every prior cut when a three-video revision is redelivered", async () => {
    const id = await submit(3);
    expect((await claimEditRequest(id, EDITOR_A, null)).ok).toBe(true);
    const paths = (letter: string) => [0, 1, 2].map((index) => `${editDeliveryPrefix(id)}${letter}-${index}.mp4`);
    const first = paths("A");
    const second = paths("D");
    expect((await deliverEditRequest(id, EDITOR_A, null, { assetPaths: first })).ok).toBe(true);
    const balanceBeforeRevision = balance();
    const earningsBeforeRevision = earningsFor(id).map((earning) => earning.amountCents);
    expect(earningsBeforeRevision).toEqual([1050]);

    expect((await requestEditRevision(id, CREATOR, "Change the pacing.")).ok).toBe(true);
    expect((await deliverEditRequest(id, EDITOR_A, null, { assetPaths: second })).ok).toBe(true);

    const revision = [...fake.editRequestRevisions.values()][0];
    expect(revision.supersededAssetPath).toBe(first[0]);
    expect(revision.supersededAssetPaths).toEqual(first.map((assetPath, index) => ({ index, assetPath })));
    expect([...fake.editRequestDeliveries.values()].filter((delivery) => delivery.editRequestId === id)
      .map((delivery) => delivery.assetPath)).toEqual(second);
    expect(balance()).toBe(balanceBeforeRevision);
    expect(earningsFor(id).map((earning) => earning.amountCents)).toEqual(earningsBeforeRevision);
  });
  it("a revision round pays nothing extra and forfeits nothing", async () => {
    const id = await submit();
    await claimEditRequest(id, EDITOR_A, null);
    expect((await deliver(id, EDITOR_A)).ok).toBe(true);
    const paid = await summaryCents(EDITOR_A);

    const rev = await requestEditRevision(id, CREATOR, "tighten the first cut");
    expect(rev.ok).toBe(true);
    assertPayInvariant(id, EDITOR_A);
    expect(await summaryCents(EDITOR_A)).toBe(paid);

    // Re-delivering round two still pays exactly once.
    expect((await deliver(id, EDITOR_A)).ok).toBe(true);
    assertPayInvariant(id, EDITOR_A);
    expect(await summaryCents(EDITOR_A)).toBe(paid);
  });

  it("an editor in a revision round may still release — and forfeits by doing so", async () => {
    const id = await submit();
    await claimEditRequest(id, EDITOR_A, null);
    await deliver(id, EDITOR_A);
    await requestEditRevision(id, CREATOR, "again please");

    // The escalation path stays open (it is still the right exit for an
    // unreasonable ask) but it is no longer the ONLY one.
    const released = await releaseEditRequestByEditor(id, EDITOR_A, null, {
      reasonCode: "OTHER",
      reasonNote: "this has become a different video",
    });
    expect(released.ok).toBe(true);
    assertPayInvariant(id, null);

    // And the replacement editor is genuinely payable for the remake.
    expect((await claimEditRequest(id, EDITOR_B, null)).ok).toBe(true);
    assertPayInvariant(id, EDITOR_B);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// THE LONG PATH — EVERY TRANSITION, ONE REQUEST
// ═══════════════════════════════════════════════════════════════════════════

describe("the full lifecycle, in one sequence", () => {
  it("claim → release → claim → late-repool → claim → deliver → revise → deliver", async () => {
    const id = await submit();

    // 1. A claims and is paid.
    expect((await claimEditRequest(id, EDITOR_A, null)).ok).toBe(true);
    assertPayInvariant(id, EDITOR_A);

    // 2. A hands it back voluntarily and loses the money.
    expect(
      (await releaseEditRequestByEditor(id, EDITOR_A, null, { reasonCode: "TOO_BUSY" }))
        .ok,
    ).toBe(true);
    assertPayInvariant(id, null);

    // 3. B claims and is paid.
    expect((await claimEditRequest(id, EDITOR_B, null)).ok).toBe(true);
    assertPayInvariant(id, EDITOR_B);

    // 4. B goes late; the creator re-pools rather than refunding. B loses it.
    makeLate(id);
    expect((await repoolLateEditRequest(id, CREATOR)).ok).toBe(true);
    assertPayInvariant(id, null);

    // 5. C claims, is paid, delivers, survives a revision round, re-delivers.
    expect((await claimEditRequest(id, EDITOR_C, null)).ok).toBe(true);
    assertPayInvariant(id, EDITOR_C);
    expect((await deliver(id, EDITOR_C)).ok).toBe(true);
    expect((await requestEditRevision(id, CREATOR, "one tweak")).ok).toBe(true);
    expect((await deliver(id, EDITOR_C)).ok).toBe(true);

    // THE WHOLE POINT: three editors touched this job. Exactly one has money,
    // and it is the one who finished it.
    assertPayInvariant(id, EDITOR_C);
    expect(earningsFor(id)).toHaveLength(3);
    expect(await summaryCents(EDITOR_A)).toBe(0);
    expect(await summaryCents(EDITOR_B)).toBe(0);
    expect(await summaryCents(EDITOR_C)).toBeGreaterThan(0);

    // And the creator was charged exactly once for the whole saga. Three
    // editors were paid in turn and two of them lost it, but the person who
    // PAID saw one debit — the charge is keyed by request, not by claim.
    const ledger = fake.ledgerFor("EDIT_REQUEST", id);
    expect(ledger.filter((e) => e.type === "DEBIT")).toHaveLength(1);
    expect(ledger.filter((e) => e.type === "REFUND")).toHaveLength(0);
  });

  it("the same request can never end with two editors holding money, whatever the order", async () => {
    // A deliberately adversarial interleaving: deliver, revise, release mid-round,
    // re-claim, go late, re-pool, re-claim, deliver.
    const id = await submit();
    await claimEditRequest(id, EDITOR_A, null);
    await deliver(id, EDITOR_A);
    await requestEditRevision(id, CREATOR, "r1");
    await releaseEditRequestByEditor(id, EDITOR_A, null, { reasonCode: "PERSONAL" });
    await claimEditRequest(id, EDITOR_B, null);
    makeLate(id);
    await repoolLateEditRequest(id, CREATOR);
    await claimEditRequest(id, EDITOR_C, null);
    await deliver(id, EDITOR_C);

    assertPayInvariant(id, EDITOR_C);
  });
});

/** The balance the ledger actually holds — never a spy count. */
function balance(): number {
  const acct = [...fake.credits.accounts.values()][0];
  return acct ? Number(acct.balanceCredits) : 0;
}

// ═══════════════════════════════════════════════════════════════════════════
// THE DEADLINE
// ═══════════════════════════════════════════════════════════════════════════

describe("the delivery deadline is 24 hours, from ONE constant", () => {
  it("is 24h", () => {
    expect(EDIT_REQUEST_DELIVERY_WINDOW_MS / 3_600_000).toBe(24);
  });

  it("is what a claim actually writes onto the row", async () => {
    const id = await submit();
    const before = Date.now();
    await claimEditRequest(id, EDITOR_A, null);
    const deadline = fake.editRequests.get(id)?.deliveryDeadlineAt;
    expect(deadline).toBeInstanceOf(Date);
    // Derived from the constant, not from a literal, so re-tuning the constant
    // moves the enforcement rather than only the copy.
    expect(deadline!.getTime() - before).toBeGreaterThanOrEqual(
      EDIT_REQUEST_DELIVERY_WINDOW_MS - 5_000,
    );
    expect(deadline!.getTime() - before).toBeLessThanOrEqual(
      EDIT_REQUEST_DELIVERY_WINDOW_MS + 5_000,
    );
  });
});
