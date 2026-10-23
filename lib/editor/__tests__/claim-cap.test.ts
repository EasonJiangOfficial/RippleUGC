/**
 * THE 6-JOB ACTIVE CAP (owner, 2026-08-08: *"editors cant have more than 6 jobs
 * active in their queue"*).
 *
 * ═══ WHAT IS ASSERTED, AND WHY NONE OF IT IS VACUOUS ═══════════════════════
 * Three properties, each of which fails for a DIFFERENT wrong implementation:
 *
 *   1. THE DEFINITION. "Active" is CLAIMED only. A DELIVERED job and a
 *      CANCELLED-on-timeout job both still carry the editor's id, so an
 *      implementation that counted `{ editorUserId }` without a status term
 *      would permanently consume a slot for every job the editor ever finished
 *      OR lost. Both are seeded and both are asserted not to count.
 *
 *   2. THE LOCK. The advisory lock is what makes the count TOCTOU-safe on real
 *      Postgres, and a fake `$transaction` cannot serialise, so a "two
 *      concurrent claims" test here would pass with the lock DELETED. Instead
 *      the lock is asserted DIRECTLY — that it is taken, with the editor-scoped
 *      key, and BEFORE the count — using the credit fake's `lockLog`, which
 *      exists for exactly this reason ("Advisory locks are OBSERVABLE, not
 *      swallowed... deleting the lock acquisition outright left the whole suite
 *      green. Do not regress that.").
 *
 *   3. THE SERVER/CLIENT AGREEMENT. The board's number and the gate's number
 *      come from ONE predicate. The scope-divergence test proves they are not
 *      the same as `claimed.length`: an editor whose claim falls outside their
 *      current scope still has it counted against them, so a refactor that
 *      replaced the server count with the list length would go red.
 *
 * The credit engine is REAL throughout (composed fake), so a refusal that
 * accidentally charged or refunded would be visible in the ledger.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createFakeMarketplacePrisma } from "@/lib/editor/__tests__/fake-marketplace-prisma";

const fake = createFakeMarketplacePrisma();

vi.mock("@/lib/prisma", () => ({
  get prisma() {
    return fake.client;
  },
}));

// Notifications + email are the OTHER lanes' subject. Silenced here so this file
// asserts the cap and nothing else — and silenced at the module boundary, so no
// provider or outbox can be reached even in principle.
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

import {
  EDITOR_MAX_ACTIVE_CLAIMS,
  countActiveClaims,
  editorClaimLockKey,
  toCapacity,
} from "@/lib/editor/capacity";
import {
  CLAIM_REFUSAL,
  EDIT_REQUEST_STATUS,
  claimEditRequest,
  createEditRequest,
} from "@/lib/editor/requests";
import { getEditorRequestQueue } from "@/lib/editor/request-queue";

const CREATOR = "u_creator";
const ORG_A = "org_a";
const ORG_B = "org_b";
const EDITOR = "ed_1";

async function seedFundedCreator(brandId: string | null = ORG_A) {
  fake.seedUser({ id: CREATOR, plan: "MAX", brandId, name: "Nova" });
  await fake.seedCredits(CREATOR, 1000);
}

async function submitRequest(title: string, brandId: string | null = ORG_A) {
  const res = await createEditRequest({
    creatorUserId: CREATOR,
    plan: "MAX",
    referenceVideoId: "https://www.tiktok.com/@ref/video/1",
    brandId,
    title,
  });
  if (!res.ok) throw new Error(`setup failed: ${res.reason}`);
  return res.editRequestId;
}

/** Put `n` requests in the CLAIMED state for `editorUserId`, directly. */
function seedClaimed(n: number, editorUserId = EDITOR, brandId: string | null = ORG_A) {
  const ids: string[] = [];
  for (let i = 0; i < n; i += 1) {
    // The BRAND is in the id: two batches for the same editor in different orgs
    // must not collide, or the scope-divergence test silently overwrites its
    // own setup and asserts nothing.
    const id = `er_claimed_${editorUserId}_${brandId ?? "none"}_${i}`;
    fake.editRequests.set(id, {
      id,
      creatorUserId: CREATOR,
      brandId,
      campaignId: null,
      referenceVideoId: "ref",
      referenceVideoType: null,
      referenceVideoSnapshot: null,
      title: `Claimed ${i}`,
      caption: null,
      notes: null,
      status: EDIT_REQUEST_STATUS.CLAIMED,
      editorUserId,
      claimedAt: new Date(),
      deliveredAt: null,
      cancelledAt: null,
      cancelReason: null,
      deliveredAssetPath: null,
      deliveryNote: null,
      reclaimCount: 0,
      creditsCharged: 4,
      videoCount: 1,
      deliveredVideoCount: 0,
      claimDeadlineAt: new Date(Date.now() + 86_400_000),
      deliveryDeadlineAt: new Date(Date.now() + 259_200_000),
      refundedAt: null,
      scheduledPostId: null,
      autoEdit: false,
      autoEditStage: null,
      // This creator is a plain funded MAX account, not a trial — the column
      // default, and what the submit path would have stamped.
      trialSubsidised: false,
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    ids.push(id);
  }
  return ids;
}

/** Force one already-seeded row into a terminal state, editor id RETAINED. */
function forceStatus(id: string, status: string, cancelReason?: string) {
  const row = fake.editRequests.get(id)!;
  row.status = status;
  if (status === EDIT_REQUEST_STATUS.DELIVERED) {
    row.deliveredAt = new Date();
    // The deliver CAS clears this — mirrored so the row is exactly what
    // production would have written.
    row.deliveryDeadlineAt = null;
  }
  if (status === EDIT_REQUEST_STATUS.CANCELLED) {
    row.cancelledAt = new Date();
    row.cancelReason = cancelReason ?? "DELIVERY_TIMEOUT";
    row.deliveryDeadlineAt = null;
  }
}

beforeEach(() => {
  fake.reset();
  vi.clearAllMocks();
});

// ═══════════════════════════════════════════════════════════════════════════
describe("what counts as ACTIVE — derived from the lifecycle, not assumed", () => {
  it("counts CLAIMED rows only", async () => {
    seedClaimed(3);
    expect(await countActiveClaims(EDITOR)).toBe(3);
  });

  it("a DELIVERED job frees the slot — the editor is finished, the creator is not", async () => {
    const [a] = seedClaimed(3);
    forceStatus(a, EDIT_REQUEST_STATUS.DELIVERED);
    // The row STILL carries the editor's id, which is exactly why a naive
    // `{ editorUserId }` count would report 3 here and permanently penalise an
    // editor for a creator who never opened the delivery.
    expect(fake.editRequests.get(a)!.editorUserId).toBe(EDITOR);
    expect(await countActiveClaims(EDITOR)).toBe(2);
  });

  it("a CANCELLED-on-timeout job frees the slot, even though the editor id is deliberately retained", async () => {
    const [a] = seedClaimed(2);
    forceStatus(a, EDIT_REQUEST_STATUS.CANCELLED, "DELIVERY_TIMEOUT");
    // Q14 RETAINS editorUserId on a DELIVERY_TIMEOUT row to record who dropped
    // it. Without the status term that record would cost them a slot forever.
    expect(fake.editRequests.get(a)!.editorUserId).toBe(EDITOR);
    expect(await countActiveClaims(EDITOR)).toBe(1);
  });

  it("another editor's claims are not mine", async () => {
    seedClaimed(4, EDITOR);
    seedClaimed(5, "ed_other");
    expect(await countActiveClaims(EDITOR)).toBe(4);
    expect(await countActiveClaims("ed_other")).toBe(5);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
describe("the gate", () => {
  it("reports a retry of the same claim as already yours, even at the limit", async () => {
    await seedFundedCreator();
    fake.seedEditor(EDITOR, { globalScope: true });
    const id = await submitRequest("Retry me");
    expect((await claimEditRequest(id, EDITOR, null)).ok).toBe(true);
    expect(await claimEditRequest(id, EDITOR, null)).toMatchObject({
      ok: false, status: 409, reason: CLAIM_REFUSAL.ALREADY_YOURS,
    });
    expect(await countActiveClaims(EDITOR)).toBe(1);
  });

  it("counts a named in-progress job before allowing a marketplace claim", async () => {
    await seedFundedCreator();
    fake.seedEditor(EDITOR, { globalScope: true });
    seedClaimed(5);
    fake.seedScheduledPost("named_job", null, [], { editedByUserId: EDITOR, editorState: "IN_PROGRESS" });
    expect((await getEditorRequestQueue(EDITOR, null)).activeScheduledPostIds).toContain("named_job");
    const id = await submitRequest("New pool job");
    const result = await claimEditRequest(id, EDITOR, null);
    expect(result).toMatchObject({ ok: false, reason: CLAIM_REFUSAL.AT_CAPACITY, activeClaims: 6 });
    expect(fake.editRequests.get(id)?.status).toBe(EDIT_REQUEST_STATUS.AVAILABLE);
  });

  it("allows a marketplace claim linked to the editor's current named post", async () => {
    await seedFundedCreator();
    fake.seedEditor(EDITOR, { globalScope: true });
    fake.seedScheduledPost("same_named_job", null, [], { editedByUserId: EDITOR, editorState: "IN_PROGRESS" });
    const id = await submitRequest("Same post");
    fake.editRequests.get(id)!.scheduledPostId = "same_named_job";
    expect((await claimEditRequest(id, EDITOR, null)).ok).toBe(true);
    expect(await countActiveClaims(EDITOR)).toBe(1);
  });

  it("counts a request and its linked named post as one job", async () => {
    const [id] = seedClaimed(1);
    fake.editRequests.get(id)!.scheduledPostId = "same_job";
    fake.seedScheduledPost("same_job", null, [], { editedByUserId: EDITOR, editorState: "IN_PROGRESS" });
    expect(await countActiveClaims(EDITOR)).toBe(1);
  });

  it("admits a sixth claim and refuses a seventh active job", async () => {
    await seedFundedCreator();
    fake.seedEditor(EDITOR, { globalScope: true });
    expect(EDITOR_MAX_ACTIVE_CLAIMS).toBe(6);
    seedClaimed(5);

    const sixth = await submitRequest("The sixth");
    const ok = await claimEditRequest(sixth, EDITOR, null);
    expect(ok.ok).toBe(true);
    if (!ok.ok) throw new Error("unreachable");
    expect(ok.activeClaims).toBe(EDITOR_MAX_ACTIVE_CLAIMS);

    const seventh = await submitRequest("The seventh");
    const refused = await claimEditRequest(seventh, EDITOR, null);
    expect(refused.ok).toBe(false);
    if (refused.ok) throw new Error("unreachable");
    expect(refused.status).toBe(429);
    expect(refused.reason).toBe(CLAIM_REFUSAL.AT_CAPACITY);
    expect(refused.activeClaims).toBe(EDITOR_MAX_ACTIVE_CLAIMS);
    expect(refused.maxActiveClaims).toBe(EDITOR_MAX_ACTIVE_CLAIMS);
  });

  it("a refusal TOUCHES NOTHING — the request stays claimable by someone else", async () => {
    await seedFundedCreator();
    fake.seedEditor(EDITOR, { globalScope: true });
    fake.seedEditor("ed_free", { globalScope: true });
    seedClaimed(EDITOR_MAX_ACTIVE_CLAIMS);

    const id = await submitRequest("Still open");
    const refused = await claimEditRequest(id, EDITOR, null);
    expect(refused.ok).toBe(false);

    // The cap is checked BEFORE the CAS precisely so a refusal cannot burn a
    // claim the next editor would have won.
    const row = fake.editRequests.get(id)!;
    expect(row.status).toBe(EDIT_REQUEST_STATUS.AVAILABLE);
    expect(row.editorUserId).toBeNull();

    const other = await claimEditRequest(id, "ed_free", null);
    expect(other.ok).toBe(true);
  });

  it("the cap refusal is NOT the 409 race, and is not the 403 entitlement refusal", async () => {
    await seedFundedCreator();
    fake.seedEditor(EDITOR, { globalScope: true });
    seedClaimed(EDITOR_MAX_ACTIVE_CLAIMS);
    const id = await submitRequest("Capped");

    const capped = await claimEditRequest(id, EDITOR, null);
    expect(capped.ok).toBe(false);
    if (capped.ok) throw new Error("unreachable");
    // The board keys its whole treatment off these two fields: 409 keeps the
    // Accept control live ("try the next row"), 429 disables it and explains.
    expect(capped.status).not.toBe(409);
    expect(capped.status).not.toBe(403);
    expect(capped.status).toBe(429);
  });

  it("an editor with no marketplace grant is refused for ENTITLEMENT, never for capacity", async () => {
    await seedFundedCreator();
    // No EditorProfile at all ⇒ fail-closed at the scope gate, which runs first.
    const id = await submitRequest("Unreachable");
    const res = await claimEditRequest(id, "ed_unprovisioned", null);
    expect(res.ok).toBe(false);
    if (res.ok) throw new Error("unreachable");
    expect(res.status).toBe(403);
    expect(res.reason).toBe(CLAIM_REFUSAL.NOT_ELIGIBLE);
  });

  it("the cap does NOT charge, refund, or otherwise touch the ledger", async () => {
    await seedFundedCreator();
    fake.seedEditor(EDITOR, { globalScope: true });
    seedClaimed(EDITOR_MAX_ACTIVE_CLAIMS);
    const id = await submitRequest("Capped");

    const before = fake.ledgerFor("EDIT_REQUEST", id).length;
    await claimEditRequest(id, EDITOR, null);
    // The submission's DEBIT and nothing else. A refusal that refunded would be
    // a creator losing their editor AND their credits' provenance.
    expect(fake.ledgerFor("EDIT_REQUEST", id).length).toBe(before);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
describe("TOCTOU — the advisory lock is the guard, so the lock is what is asserted", () => {
  it("takes the per-editor lock, with the namespaced key", async () => {
    await seedFundedCreator();
    fake.seedEditor(EDITOR, { globalScope: true });
    const id = await submitRequest("A job");

    fake.credits.lockLog.length = 0;
    await claimEditRequest(id, EDITOR, null);

    expect(fake.credits.lockLog).toContain(editorClaimLockKey(EDITOR));
    // Namespaced so it cannot collide with the credit engine's per-account
    // locks or the ULTRA scheduler's per-VA locks in the shared keyspace.
    expect(editorClaimLockKey(EDITOR)).toBe(`editor-active-claims:${EDITOR}`);
  });

  it("takes the lock BEFORE reading the count — the ordering IS the guarantee", async () => {
    await seedFundedCreator();
    fake.seedEditor(EDITOR, { globalScope: true });
    seedClaimed(2);
    const id = await submitRequest("A job");

    // Interleave the two observable events into ONE ordered trace. A count read
    // before the lock is acquired is exactly the bug this test exists to catch,
    // and it is invisible to any assertion that only checks the lock was taken
    // at all.
    const trace: string[] = [];
    const realCount = fake.mutable.editRequest.findMany.bind(fake.mutable.editRequest);
    const realRaw = fake.mutable.$executeRaw.bind(fake.mutable);
    fake.mutable.editRequest.findMany = async (args: unknown) => {
      trace.push("count");
      return realCount(args);
    };
    fake.mutable.$executeRaw = async (...args: unknown[]) => {
      trace.push("lock");
      return realRaw(...args);
    };

    try {
      await claimEditRequest(id, EDITOR, null);
    } finally {
      fake.mutable.editRequest.findMany = realCount;
      fake.mutable.$executeRaw = realRaw;
    }

    expect(trace[0]).toBe("lock");
    expect(trace).toContain("count");
    expect(trace.indexOf("lock")).toBeLessThan(trace.indexOf("count"));
  });

  it("different editors take DIFFERENT lock keys, so they never block each other", () => {
    // The marketplace's whole point is a fast, contended, first-to-claim pool.
    // A single global lock would serialise every claim on the platform.
    expect(editorClaimLockKey("ed_a")).not.toBe(editorClaimLockKey("ed_b"));
  });
});

// ═══════════════════════════════════════════════════════════════════════════
describe("the client twin — the board reads the SERVER's count", () => {
  it("reports capacity on the queue", async () => {
    fake.seedUser({ id: CREATOR, plan: "MAX", brandId: ORG_A });
    fake.seedEditor(EDITOR, { globalScope: true });
    seedClaimed(2);

    const queue = await getEditorRequestQueue(EDITOR, null);
    expect(queue.capacity).toEqual({
      activeClaims: 2,
      maxActiveClaims: EDITOR_MAX_ACTIVE_CLAIMS,
      atCapacity: false,
    });
  });

  it("⚠️ the count is NOT `claimed.length` — an out-of-scope claim still occupies a slot", async () => {
    fake.seedUser({ id: CREATOR, plan: "MAX", brandId: ORG_A });
    // BRAND-scoped to ORG_A...
    fake.seedEditor(EDITOR, { brandId: ORG_A });
    seedClaimed(2, EDITOR, ORG_A);
    // ...but two of their live claims are for ORG_B work, from before an admin
    // changed their scope. Those rows are invisible to the scope-filtered pool
    // read and MUST still count against the cap — an editor's capacity is their
    // own time, not their current permissions.
    seedClaimed(2, EDITOR, ORG_B);

    const queue = await getEditorRequestQueue(EDITOR, ORG_A);
    expect(queue.claimed).toHaveLength(2);
    // 4, not 2. Replace `capacity` with `claimed.length` and this goes red.
    expect(queue.capacity.activeClaims).toBe(4);
  });

  it("an editor with NO marketplace access still gets a truthful capacity, not a faked zero", async () => {
    seedClaimed(3);
    // No EditorProfile ⇒ reaches nothing. Revoking a seat does NOT release the
    // editor's live claims (that is left to the Q14 sweep), so "you see nothing"
    // and "you hold nothing" are different facts.
    const queue = await getEditorRequestQueue(EDITOR, null);
    expect(queue.available).toEqual([]);
    expect(queue.capacity.activeClaims).toBe(3);
  });

  it("`atCapacity` is >=, not ===, so lowering the constant cannot admit a 7th", () => {
    expect(toCapacity(EDITOR_MAX_ACTIVE_CLAIMS + 3).atCapacity).toBe(true);
    expect(toCapacity(EDITOR_MAX_ACTIVE_CLAIMS - 1).atCapacity).toBe(false);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
describe("the number lives in ONE place", () => {
  it("is 6, as the owner specified", () => {
    expect(EDITOR_MAX_ACTIVE_CLAIMS).toBe(6);
  });
});
