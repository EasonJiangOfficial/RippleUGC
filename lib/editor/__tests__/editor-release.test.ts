/**
 * THE EDITOR RELEASE PATH — handing a CLAIMED job back to the pool with a
 * required reason (owner, 2026-08-15).
 *
 * ═══ WHAT IS ASSERTED, AND WHY NONE OF IT IS VACUOUS ═══════════════════════
 *   1. THE TRANSITION. A released job is genuinely re-claimable by SOMEONE
 *      ELSE — asserted by actually claiming it with a second editor, not by
 *      reading `status === "AVAILABLE"`. An implementation that flipped the
 *      status but left `editorUserId` set would pass a status check and fail
 *      this one, because the claim CAS requires `editorUserId: null`.
 *   2. THE SLOT. The concurrency slot frees. Asserted through
 *      `countActiveClaims` — the SAME predicate the claim gate uses — so a
 *      release that left the row counted would immediately show up as an editor
 *      stuck at capacity.
 *   3. THE REASON IS MANDATORY, and "OTHER" with no sentence is not a reason.
 *      Both refusals must leave the job UNTOUCHED, or a rejected release would
 *      still have dropped the editor's claim.
 *   4. ⚠️ THE MONEY — REVERSED ON 2026-08-15, AND THIS FILE RECORDS BOTH HALVES.
 *      Pay is now minted at CLAIM, so EVERY claimed job carries an accrual and
 *      the old blanket "a job with an earning cannot be released" would refuse
 *      every release there is. A release now FORFEITS instead: the accrual is
 *      stamped FORFEITED (never deleted) and the partial unique
 *      `EditorEarning_editRequestId_live_key` lets the NEXT editor mint a real
 *      one. The tests prove the forfeit, the trail, AND that the replacement is
 *      genuinely paid — the last of those is the assertion that would have gone
 *      red under the old plain `@unique`.
 *      The ONE case still refused is a PAID-OUT accrual, because money that has
 *      left cannot be clawed back and re-pooling would strand the next editor.
 *   5. CREATOR CREDITS. Nothing is refunded and nothing is re-charged by a
 *      release. The REAL credit engine runs against the REAL credit fake, so
 *      this is asserted as a LEDGER BALANCE, never as a spy call count.
 *
 * The creator-withdraw invariants (AVAILABLE-only, one refund for two cancels)
 * are re-asserted here too, because this unit added a reason argument to that
 * function and a regression there would be a money regression.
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
// The escalation raises an admin alert. Silenced at the module boundary so this
// file asserts the LIFECYCLE and nothing else — the alert's own behaviour is
// asserted in lib/alerts/__tests__/editor-release-alerts.test.ts.
vi.mock("@/lib/alerts/editor-releases", () => ({
  alertEditorRevisionEscalated: vi.fn(async () => undefined),
}));

import { countActiveClaims } from "@/lib/editor/capacity";
import {
  CLAIM_REFUSAL,
  EDIT_REQUEST_STATUS,
  RELEASE_REFUSAL,
  cancelEditRequestByCreator,
  claimEditRequest,
  createEditRequest,
  escalateEditRequestByEditor,
  releaseEditRequestByEditor,
} from "@/lib/editor/requests";
import { EDIT_REQUEST_ISSUE_KIND } from "@/lib/editor/issue-reasons";

const CREATOR = "u_creator";
const ORG = "org_a";
const EDITOR = "ed_1";
const OTHER_EDITOR = "ed_2";

async function seedWorld() {
  fake.seedUser({ id: CREATOR, plan: "MAX", brandId: ORG, name: "Nova" });
  await fake.seedCredits(CREATOR, 1000);
  fake.seedEditor(EDITOR, { globalScope: true });
  fake.seedEditor(OTHER_EDITOR, { globalScope: true });
}

async function submitAndClaim(editorUserId = EDITOR) {
  const created = await createEditRequest({
    creatorUserId: CREATOR,
    plan: "MAX",
    referenceVideoId: "https://www.tiktok.com/@ref/video/1",
    brandId: ORG,
    title: "A job",
  });
  if (!created.ok) throw new Error(`setup failed: ${created.reason}`);
  const claim = await claimEditRequest(created.editRequestId, editorUserId, null);
  if (!claim.ok) throw new Error(`setup claim failed: ${claim.reason}`);
  return created.editRequestId;
}

/** The balance the ledger actually holds — never a spy count. */
function balance(): number {
  const acct = [...fake.credits.accounts.values()][0];
  return acct ? Number(acct.balanceCredits) : 0;
}

beforeEach(async () => {
  fake.reset();
  vi.clearAllMocks();
  await seedWorld();
});

describe("releaseEditRequestByEditor — the transition", () => {
  it("returns the job to the pool so ANOTHER editor can claim it, and frees the slot", async () => {
    const id = await submitAndClaim();
    expect(await countActiveClaims(EDITOR)).toBe(1);

    const released = await releaseEditRequestByEditor(id, EDITOR, null, {
      reasonCode: "TOO_BUSY",
    });
    expect(released.ok).toBe(true);
    if (!released.ok) return;
    expect(released.activeClaims).toBe(0);

    // ⚠️ THE REAL PROOF: a SECOND editor can now claim it. A status flip that
    // left `editorUserId` set would fail here and only here — the claim CAS
    // requires `editorUserId: null`.
    const reclaim = await claimEditRequest(id, OTHER_EDITOR, null);
    expect(reclaim.ok).toBe(true);

    // The slot is measured with the SAME predicate the claim gate uses.
    expect(await countActiveClaims(EDITOR)).toBe(0);
    expect(await countActiveClaims(OTHER_EDITOR)).toBe(1);
  });

  it("records WHY, in the same transaction as the transition", async () => {
    const id = await submitAndClaim();
    await releaseEditRequestByEditor(id, EDITOR, null, {
      reasonCode: "SOURCE_UNUSABLE",
      reasonNote: "  the raw clips are 480p  ",
    });

    const issues = [...fake.editRequestIssues.values()];
    expect(issues).toHaveLength(1);
    expect(issues[0]).toMatchObject({
      editRequestId: id,
      kind: EDIT_REQUEST_ISSUE_KIND.EDITOR_RELEASE,
      actorUserId: EDITOR,
      reasonCode: "SOURCE_UNUSABLE",
      // Trimmed by the shared validator, not stored raw.
      reasonNote: "the raw clips are 480p",
    });
  });

  it("does NOT burn the creator's automatic second chance (reclaimCount is untouched)", async () => {
    const id = await submitAndClaim();
    await releaseEditRequestByEditor(id, EDITOR, null, { reasonCode: "PERSONAL" });
    // `reclaimCount` counts ABANDONMENTS by the sweep. A voluntary hand-back is
    // the opposite, and spending the counter here would let one honest release
    // plus one ghosting cancel the creator's paid-for job.
    expect(fake.editRequests.get(id)?.reclaimCount).toBe(0);
  });

  it("neither refunds nor re-charges the creator", async () => {
    const before = balance();
    const id = await submitAndClaim();
    const afterCharge = balance();
    expect(afterCharge).toBeLessThan(before); // the submit charge really happened

    await releaseEditRequestByEditor(id, EDITOR, null, { reasonCode: "TOO_BUSY" });
    // The job is going back to the pool to be done by someone else, so the
    // credits stay spent. Asserted on the LEDGER balance.
    expect(balance()).toBe(afterCharge);
  });
});

describe("releaseEditRequestByEditor — the reason is required", () => {
  it("refuses with no reason, and leaves the claim intact", async () => {
    const id = await submitAndClaim();
    const res = await releaseEditRequestByEditor(id, EDITOR, null, {});
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.status).toBe(400);
    expect(res.reason).toBe(RELEASE_REFUSAL.BAD_REASON);

    // A refused release must touch NOTHING.
    expect(fake.editRequests.get(id)?.status).toBe(EDIT_REQUEST_STATUS.CLAIMED);
    expect(fake.editRequests.get(id)?.editorUserId).toBe(EDITOR);
    expect(await countActiveClaims(EDITOR)).toBe(1);
    expect(fake.editRequestIssues.size).toBe(0);
  });

  it('refuses an unknown code, and refuses "OTHER" with no sentence', async () => {
    const id = await submitAndClaim();

    const bogus = await releaseEditRequestByEditor(id, EDITOR, null, {
      reasonCode: "BECAUSE_I_SAID_SO",
    });
    expect(bogus.ok).toBe(false);

    const bareOther = await releaseEditRequestByEditor(id, EDITOR, null, {
      reasonCode: "OTHER",
    });
    expect(bareOther.ok).toBe(false);

    // …and the same code WITH a sentence is accepted, so the refusal above is
    // about the missing note and not about "OTHER" being rejected outright.
    const withNote = await releaseEditRequestByEditor(id, EDITOR, null, {
      reasonCode: "OTHER",
      reasonNote: "my drive died",
    });
    expect(withNote.ok).toBe(true);
  });
});

describe("releaseEditRequestByEditor — ownership and state", () => {
  it("refuses when the job belongs to another editor", async () => {
    const id = await submitAndClaim(EDITOR);
    const res = await releaseEditRequestByEditor(id, OTHER_EDITOR, null, {
      reasonCode: "TOO_BUSY",
    });
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.status).toBe(403);
    expect(res.reason).toBe(RELEASE_REFUSAL.NOT_YOURS);
    expect(fake.editRequests.get(id)?.editorUserId).toBe(EDITOR);
  });

  it("refuses a job that is not CLAIMED", async () => {
    const created = await createEditRequest({
      creatorUserId: CREATOR,
      plan: "MAX",
      referenceVideoId: "https://www.tiktok.com/@ref/video/2",
      brandId: ORG,
      title: "Unclaimed",
    });
    if (!created.ok) throw new Error("setup");
    const res = await releaseEditRequestByEditor(created.editRequestId, EDITOR, null, {
      reasonCode: "TOO_BUSY",
    });
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.status).toBe(409);
    expect(res.reason).toBe(RELEASE_REFUSAL.NOT_CLAIMED);
  });

  it("is not idempotent-by-accident: releasing twice refuses the second time", async () => {
    const id = await submitAndClaim();
    expect((await releaseEditRequestByEditor(id, EDITOR, null, { reasonCode: "TOO_BUSY" })).ok).toBe(true);
    const second = await releaseEditRequestByEditor(id, EDITOR, null, { reasonCode: "TOO_BUSY" });
    expect(second.ok).toBe(false);
    // ONE reason row for ONE release — a double-click must not inflate the stat
    // the owner's alert is computed from.
    expect(fake.editRequestIssues.size).toBe(1);
  });
});

describe("⚠️ releaseEditRequestByEditor — the money, under the pay-on-claim model", () => {
  /** Every accrual on one job, live and forfeited alike. */
  function earningsFor(id: string) {
    return [...fake.editorEarnings.values()].filter((e) => e.editRequestId === id);
  }

  /**
   * Push the job's live accrual to PAID — the one state a release is still
   * refused in. Reached by flipping the accrual the CLAIM already minted,
   * because a second `create` would (correctly) collide with the partial
   * unique. UNREACHABLE in production while payouts are off; seeded here so the
   * refusal is proven before it can ever matter.
   */
  async function markPaidOut(id: string) {
    const row = earningsFor(id)[0];
    row.status = "PAID";
    row.payoutProviderId = "wise_test_1";
    row.paidAt = new Date();
  }

  it("⚠️ REVERSED 2026-08-15: a RECORDED accrual no longer blocks the release — it is FORFEITED", async () => {
    const id = await submitAndClaim();
    // The claim paid the editor. Under the OLD model this exact state returned
    // ALREADY_EARNED and the release was impossible.
    expect(earningsFor(id)).toHaveLength(1);
    expect(earningsFor(id)[0].status).toBe("RECORDED");

    const res = await releaseEditRequestByEditor(id, EDITOR, null, {
      reasonCode: "TOO_BUSY",
    });
    expect(res.ok).toBe(true);

    // The accrual is NOT deleted — it survives, stamped with why, when and who.
    const after = earningsFor(id);
    expect(after).toHaveLength(1);
    expect(after[0].status).toBe("FORFEITED");
    expect(after[0].editorUserId).toBe(EDITOR);
    expect(after[0].forfeitReason).toBe("VOLUNTARY_RELEASE");
    expect(after[0].forfeitedByUserId).toBe(EDITOR);
    expect(after[0].forfeitedAt).toBeInstanceOf(Date);
    // …and the amount is untouched, so the history still says what was lost.
    expect(after[0].amountCents).toBeGreaterThan(0);
  });

  it("and the NEXT editor is genuinely paid, not silently working for free", async () => {
    const id = await submitAndClaim();
    await releaseEditRequestByEditor(id, EDITOR, null, { reasonCode: "TOO_BUSY" });

    const reclaim = await claimEditRequest(id, OTHER_EDITOR, null);
    expect(reclaim.ok).toBe(true);

    // ⚠️ THE WHOLE POINT OF THE PARTIAL UNIQUE. A plain `@unique` on
    // editRequestId would have made this claim mint NOTHING.
    const live = earningsFor(id).filter((e) => e.status === "RECORDED");
    expect(live).toHaveLength(1);
    expect(live[0].editorUserId).toBe(OTHER_EDITOR);
    expect(live[0].amountCents).toBeGreaterThan(0);
    // Exactly one editor holds money, and it is the one on the job.
    expect(earningsFor(id)).toHaveLength(2);
  });

  it("⛔ but a PAID-OUT accrual still refuses — that money cannot be clawed back", async () => {
    const id = await submitAndClaim();
    await markPaidOut(id);

    const res = await releaseEditRequestByEditor(id, EDITOR, null, {
      reasonCode: "TOO_BUSY",
    });
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.status).toBe(409);
    expect(res.reason).toBe(RELEASE_REFUSAL.ALREADY_PAID_OUT);

    // The job stays with the editor who was paid for it…
    expect(fake.editRequests.get(id)?.status).toBe(EDIT_REQUEST_STATUS.CLAIMED);
    expect(fake.editRequests.get(id)?.editorUserId).toBe(EDITOR);
    // …the money is untouched and still PAID, never forfeited…
    expect(earningsFor(id)).toHaveLength(1);
    expect(earningsFor(id)[0].status).toBe("PAID");
    // …and no reason row: a refused release is not a release.
    expect(fake.editRequestIssues.size).toBe(0);
  });

  it("so a second editor can never work a PAID job for nothing", async () => {
    const id = await submitAndClaim();
    await markPaidOut(id);
    await releaseEditRequestByEditor(id, EDITOR, null, { reasonCode: "TOO_BUSY" });

    // The refusal is what makes this impossible: the accrual could not be
    // forfeited, so the slot never re-opened and the job never went back.
    const reclaim = await claimEditRequest(id, OTHER_EDITOR, null);
    expect(reclaim.ok).toBe(false);
    if (reclaim.ok) return;
    expect(reclaim.reason).toBe(CLAIM_REFUSAL.ALREADY_CLAIMED);
  });

  it("the escalation still moves NOTHING, and still costs the editor nothing", async () => {
    const id = await submitAndClaim();
    const res = await escalateEditRequestByEditor(id, EDITOR, null, {
      reasonCode: "TOO_MANY_ROUNDS",
    });
    expect(res.ok).toBe(true);

    // Flagging must never become a second release path — and unlike a release
    // it must never take the editor's pay.
    expect(fake.editRequests.get(id)?.status).toBe(EDIT_REQUEST_STATUS.CLAIMED);
    expect(fake.editRequests.get(id)?.editorUserId).toBe(EDITOR);
    expect(await countActiveClaims(EDITOR)).toBe(1);
    expect(earningsFor(id)[0].status).toBe("RECORDED");

    const issues = [...fake.editRequestIssues.values()];
    expect(issues).toHaveLength(1);
    expect(issues[0].kind).toBe(EDIT_REQUEST_ISSUE_KIND.EDITOR_ESCALATION);
  });
});

describe("cancelEditRequestByCreator — the reason is OPTIONAL, the money is not", () => {
  async function submitOnly(): Promise<string> {
    const created = await createEditRequest({
      creatorUserId: CREATOR,
      plan: "MAX",
      referenceVideoId: "https://www.tiktok.com/@ref/video/3",
      brandId: ORG,
      title: "Withdrawable",
    });
    if (!created.ok) throw new Error("setup");
    return created.editRequestId;
  }

  it("still refuses on a CLAIMED request — an editor's started work is not withdrawable", async () => {
    const id = await submitAndClaim();
    const res = await cancelEditRequestByCreator(id, CREATOR, { reasonCode: "CHANGED_MIND" });
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.status).toBe(409);
    expect(fake.editRequests.get(id)?.status).toBe(EDIT_REQUEST_STATUS.CLAIMED);
  });

  it("cancels with NO reason at all", async () => {
    const id = await submitOnly();
    const res = await cancelEditRequestByCreator(id, CREATOR);
    expect(res.ok).toBe(true);
    expect(fake.editRequests.get(id)?.status).toBe(EDIT_REQUEST_STATUS.CANCELLED);
    // Nothing stored — a code-less note would be un-aggregatable noise.
    expect(fake.editRequestIssues.size).toBe(0);
  });

  it("stores the reason when one is given", async () => {
    const id = await submitOnly();
    await cancelEditRequestByCreator(id, CREATOR, {
      reasonCode: "WRONG_FOOTAGE",
      reasonNote: "wrong clips",
    });
    const issues = [...fake.editRequestIssues.values()];
    expect(issues).toHaveLength(1);
    expect(issues[0]).toMatchObject({
      kind: EDIT_REQUEST_ISSUE_KIND.CREATOR_CANCEL,
      actorUserId: CREATOR,
      reasonCode: "WRONG_FOOTAGE",
    });
  });

  it("refuses an invalid reason BEFORE cancelling anything", async () => {
    const id = await submitOnly();
    const res = await cancelEditRequestByCreator(id, CREATOR, { reasonCode: "NOPE" });
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.status).toBe(400);
    // ⚠️ The order matters: validating AFTER the CAS would leave the creator
    // refunded with no recorded reason and no way to tell that from a plain one.
    expect(fake.editRequests.get(id)?.status).toBe(EDIT_REQUEST_STATUS.AVAILABLE);
  });

  it("REFUNDS ONCE for two cancels — the ledger bound, not a flag", async () => {
    const before = balance();
    const id = await submitOnly();
    const charged = balance();
    expect(charged).toBeLessThan(before);

    const first = await cancelEditRequestByCreator(id, CREATOR, { reasonCode: "CHANGED_MIND" });
    expect(first.ok).toBe(true);
    const afterFirst = balance();
    expect(afterFirst).toBe(before);

    // The second cancel loses the CAS and never reaches the refund.
    const second = await cancelEditRequestByCreator(id, CREATOR, { reasonCode: "CHANGED_MIND" });
    expect(second.ok).toBe(false);
    expect(balance()).toBe(before);
    // …and did not append a second, contradictory reason.
    expect(fake.editRequestIssues.size).toBe(1);
  });
});
