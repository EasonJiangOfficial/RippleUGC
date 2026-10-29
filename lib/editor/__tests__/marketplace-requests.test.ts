/**
 * The editing-marketplace behavioural contract (owner spec Q12–Q15).
 *
 * ═══ HOW TO KEEP THESE TESTS NON-VACUOUS ═══════════════════════════════════
 * The suite runs against a fake Prisma, so a badly-written test here can pass
 * while asserting nothing. Every test below was verified by DELETING the guard it
 * covers and observing the failure (the red counts are recorded in the unit
 * report). Two rules make that possible and must be preserved:
 *
 *   1. Assert on STATE, not on call counts. "Exactly one claim won" is asserted
 *      by reading the row's `editorUserId`, and "refunded once" by summing the
 *      LEDGER — not by counting spy invocations, which stay green when the guard
 *      is removed.
 *   2. The credit half is the REAL engine on the REAL credit fake. Nothing about
 *      debit/refund is mocked, so the per-reference refund bound is genuinely
 *      exercised.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createFakeMarketplacePrisma } from "@/lib/editor/__tests__/fake-marketplace-prisma";

const fake = createFakeMarketplacePrisma();

vi.mock("@/lib/prisma", () => ({
  get prisma() {
    return fakeRef.client;
  },
}));

// Indirection so the mock (captured once at module load) always sees the live
// fake, while `reset()` keeps the same client identity.
const fakeRef = fake;

// Included monthly edits (owner, 2026-10-23). `remaining: 0` = every video is
// over the limit and paid, which is the money this suite asserts. The real
// count runs on Postgres in lib/editor/__tests__/monthly-edit-budget.db.test.ts.
const monthlyEdits = vi.hoisted(() => ({ remaining: 0 as number | null | "PAUSED" }));
vi.mock("@/lib/editor/monthly-edit-budget", () => ({
  remainingMonthlyEdits: vi.fn(async () => monthlyEdits.remaining),
}));

// Notifications are best-effort side effects, not the contract under test.
vi.mock("@/lib/notification-service", () => ({
  createNotification: vi.fn(async () => ({ ok: true, notificationId: "n1" })),
}));

// The platform org is resolved by the provisioning path; keep it deterministic.
vi.mock("@/lib/platform-org", () => ({
  getOrCreatePlatformOrg: vi.fn(async () => ({
    id: "org_platform",
    isPlatformOrg: true,
  })),
  isPlatformOrgId: vi.fn(async (_tx: unknown, id: string) => id === "org_platform"),
}));

import {
  EDIT_REQUEST_CANCEL_REASON,
  EDIT_REQUEST_CLAIM_WINDOW_MS,
  EDIT_REQUEST_DELIVERY_WINDOW_MS,
  EDIT_REQUEST_LATE_DECISION_GRACE_MS,
  EDIT_REQUEST_REF_TYPE,
  EDIT_REQUEST_STATUS,
  claimEditRequest,
  canReuseCancelledBatchLink,
  createEditRequest,
  deliverEditRequest,
  editDeliveryPrefix,
} from "@/lib/editor/requests";
import { sweepEditRequestTimeouts } from "@/lib/editor/request-sweep";
import { provisionMarketplaceEditor } from "@/lib/editor/provisioning";
import {
  getEditorEarningsSummary,
  recordEditorEarningInTx,
  EDITOR_PAYOUTS_ENABLED,
} from "@/lib/editor/earnings";

const CREATOR = "u_creator";
const ORG_A = "org_a";
const ORG_B = "org_b";

/**
 * A delivery key inside the request's OWN namespace — the only shape
 * `deliverEditRequest` accepts. Derived here rather than hard-coded so these
 * tests break if the prefix rule ever changes, instead of silently testing a
 * string the production guard would now reject.
 */
const deliveryPath = (editRequestId: string) =>
  `${editDeliveryPrefix(editRequestId)}cut.mp4`;

async function seedFundedCreator(plan = "MAX", brandId: string | null = ORG_A) {
  fake.seedUser({ id: CREATOR, plan, brandId });
  await fake.seedCredits(CREATOR, 100);
  return brandId;
}

async function submitRequest(
  overrides: Partial<Parameters<typeof createEditRequest>[0]> = {},
) {
  return createEditRequest({
    creatorUserId: CREATOR,
    plan: "MAX",
    referenceVideoId: "ref_1",
    brandId: ORG_A,
    title: "A video",
    ...overrides,
  } as Parameters<typeof createEditRequest>[0]);
}

beforeEach(() => {
  fake.reset();
  vi.clearAllMocks();
  monthlyEdits.remaining = 0;
});

// ═══════════════════════════════════════════════════════════════════════════
describe("Q12.3 — a reference video is REQUIRED, server-side", () => {
  it("refuses a submit with no reference video, and charges NOTHING", async () => {
    await seedFundedCreator();

    for (const missing of [null, undefined, "", "   "]) {
      const res = await submitRequest({ referenceVideoId: missing });
      expect(res.ok).toBe(false);
      if (res.ok) throw new Error("unreachable");
      expect(res.reason).toBe("NO_REFERENCE_VIDEO");
      expect(res.status).toBe(400);
    }

    // No request row, and — critically — no DEBIT. A guard that refused AFTER
    // charging would leave a ledger entry here.
    expect(fake.editRequests.size).toBe(0);
    expect([...fake.credits.ledgerEntries.values()]).toHaveLength(0);
  });

  it("accepts a submit WITH a reference video (the positive control)", async () => {
    await seedFundedCreator();
    const res = await submitRequest();
    expect(res.ok).toBe(true);
    expect(fake.editRequests.size).toBe(1);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
describe("ingredient storage paths are OWNERSHIP-BOUND", () => {
  const ok = (p: string) => ({
    kind: "VIDEO" as const,
    storagePath: p,
    filename: "clip.mp4",
    contentType: "video/mp4",
    sizeBytes: 1024,
  });

  it("refuses a path outside the creator's own namespace, and charges NOTHING", async () => {
    await seedFundedCreator();

    const attacks = [
      // Another user's namespace — the whole point of the guard.
      "edit-requests/u_someone_else/clip.mp4",
      // Traversal out of the prefix.
      `edit-requests/${CREATOR}/../u_someone_else/clip.mp4`,
      // A different subsystem's bucket prefix entirely.
      "org-resources/org_a/abc/clip.mp4",
      "videos/u_someone_else/clip.mp4",
      // Absolute path.
      `/edit-requests/${CREATOR}/clip.mp4`,
      // Backslash separator (some storage layers normalise it).
      `edit-requests/${CREATOR}\\..\\other.mp4`,
      // The bare prefix names no object.
      `edit-requests/${CREATOR}/`,
      "",
    ];

    for (const path of attacks) {
      const res = await submitRequest({ assets: [ok(path)] });
      expect(res.ok, `expected rejection for ${JSON.stringify(path)}`).toBe(false);
      if (res.ok) throw new Error("unreachable");
      expect(res.reason).toBe("INVALID_ASSET_PATH");
    }

    // Rejected BEFORE money moved: no request, and no DEBIT.
    expect(fake.editRequests.size).toBe(0);
    expect(fake.credits.ledgerEntries.size).toBe(0);
  });

  it("accepts paths inside the creator's own namespace (positive control)", async () => {
    await seedFundedCreator();
    const res = await submitRequest({
      assets: [
        ok(`edit-requests/${CREATOR}/abc123/clip.mp4`),
        {
          kind: "AUDIO",
          storagePath: `edit-requests/${CREATOR}/abc123/sfx.mp3`,
          filename: "sfx.mp3",
          contentType: "audio/mpeg",
          sizeBytes: 2048,
        },
      ],
    });
    expect(res.ok).toBe(true);
    if (!res.ok) throw new Error("unreachable");
    expect(fake.editRequestAssets.size).toBe(2);
    expect(res.creditsCharged).toBe(4);
  });

  it("one bad path in a batch rejects the WHOLE request (no partial attach)", async () => {
    await seedFundedCreator();
    const res = await submitRequest({
      assets: [
        ok(`edit-requests/${CREATOR}/abc/good.mp4`),
        ok("edit-requests/u_other/bad.mp4"),
      ],
    });
    expect(res.ok).toBe(false);
    // Not even the good one landed, and nothing was charged.
    expect(fake.editRequestAssets.size).toBe(0);
    expect(fake.editRequests.size).toBe(0);
    expect(fake.credits.ledgerEntries.size).toBe(0);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
describe("Q8 — a LITE user NEVER reaches a credit check", () => {
  it("refuses LITE at the plan gate, touching no credit table at all", async () => {
    fake.seedUser({ id: CREATOR, plan: "LITE" });
    // Deliberately NO credit account: if any credit code ran and auto-provisioned
    // one, this test would notice.

    const res = await submitRequest({ plan: "LITE" });

    expect(res.ok).toBe(false);
    if (res.ok) throw new Error("unreachable");
    expect(res.reason).toBe("PLAN_NOT_ELIGIBLE");
    expect(res.status).toBe(403);

    // THE assertion: no account was read into existence, no ledger entry was
    // written, and no request was created. A LITE user is outside the credit
    // system, not a zero balance.
    expect(fake.credits.accounts.size).toBe(0);
    expect(fake.credits.ledgerEntries.size).toBe(0);
    expect(fake.editRequests.size).toBe(0);
  });

  it("also refuses FREE and an expired-trial effective plan", async () => {
    // FREE is what `effectivePlan` collapses a LAPSED MAX TRIAL to — 135 of 139
    // production MAX users are trial-created, so this is the common case, not an
    // edge case. A gate on the STORED column would let every one of them through.
    // ADMIN was here until the owner asked for admin access to the
    // marketplace; it is now an eligible plan alongside PRO/MAX, so refusing
    // it would contradict the gate. FREE remains the case that matters: it is
    // what effectivePlan collapses a lapsed MAX trial to.
    for (const plan of ["FREE"] as const) {
      fake.reset();
      fake.seedUser({ id: CREATOR, plan });
      const res = await submitRequest({ plan });
      expect(res.ok).toBe(false);
      expect(fake.credits.ledgerEntries.size).toBe(0);
    }
  });

  it("charges exactly 4 credits for an eligible PRO creator", async () => {
    await seedFundedCreator("PRO");
    const res = await submitRequest({ plan: "PRO" });
    expect(res.ok).toBe(true);
    if (!res.ok) throw new Error("unreachable");
    expect(res.creditsCharged).toBe(4);

    const debits = fake
      .ledgerFor(EDIT_REQUEST_REF_TYPE, res.editRequestId)
      .filter((e) => e.type === "DEBIT");
    expect(debits).toHaveLength(1);
    expect(debits[0].amountCredits).toBe(-4);
    // Balance moved by exactly the price.
    const acct = [...fake.credits.accounts.values()][0];
    expect(acct.balanceCredits).toBe(96);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
describe("Q12.2 — first-to-claim is ATOMIC", () => {
  it("two simultaneous claims: exactly ONE wins, the other gets 409", async () => {
    await seedFundedCreator();
    const created = await submitRequest();
    if (!created.ok) throw new Error("setup failed");

    fake.seedEditor("ed_1", { brandId: ORG_A });
    fake.seedEditor("ed_2", { brandId: ORG_A });

    const [a, b] = await Promise.all([
      claimEditRequest(created.editRequestId, "ed_1", ORG_A),
      claimEditRequest(created.editRequestId, "ed_2", ORG_A),
    ]);

    const winners = [a, b].filter((r) => r.ok);
    const losers = [a, b].filter((r) => !r.ok);
    expect(winners).toHaveLength(1);
    expect(losers).toHaveLength(1);
    expect((losers[0] as { status: number }).status).toBe(409);

    // STATE assertion (not a call count): the row is CLAIMED by exactly one of
    // them. Removing `editorUserId: null` from the CAS makes this fail.
    const row = fake.editRequests.get(created.editRequestId)!;
    expect(row.status).toBe(EDIT_REQUEST_STATUS.CLAIMED);
    expect(["ed_1", "ed_2"]).toContain(row.editorUserId);
    expect(row.claimedAt).toBeInstanceOf(Date);
    expect(row.deliveryDeadlineAt).toBeInstanceOf(Date);
  });

  /**
   * DEFENCE IN DEPTH, and it needs its OWN test.
   *
   * `status: AVAILABLE` alone already defeats a sequential second claim (the
   * first claim flips the status), so a naive race test leaves the
   * `editorUserId: null` term VACUOUS — removing it keeps the suite green. That
   * was measured, not assumed. The term's real job is refusing an INCOHERENT row
   * (AVAILABLE yet already holding an editor), which the DB CHECK
   * `EditRequest_claim_coherent` also forbids — this asserts the app layer echoes
   * it rather than trusting the database alone.
   */
  it("refuses an INCOHERENT row: AVAILABLE but already holding an editor", async () => {
    await seedFundedCreator();
    const created = await submitRequest();
    if (!created.ok) throw new Error("setup failed");

    // Force the state the CHECK constraint forbids, to prove the CAS term bites.
    const row = fake.editRequests.get(created.editRequestId)!;
    row.editorUserId = "ed_squatter";

    fake.seedEditor("ed_1", { brandId: ORG_A });
    const res = await claimEditRequest(created.editRequestId, "ed_1", ORG_A);

    expect(res.ok).toBe(false);
    expect(fake.editRequests.get(created.editRequestId)!.editorUserId).toBe(
      "ed_squatter",
    );
    expect(fake.editRequests.get(created.editRequestId)!.status).toBe(
      EDIT_REQUEST_STATUS.AVAILABLE,
    );
  });

  it("a second claim of an ALREADY-claimed request is refused", async () => {
    await seedFundedCreator();
    const created = await submitRequest();
    if (!created.ok) throw new Error("setup failed");
    fake.seedEditor("ed_1", { brandId: ORG_A });
    fake.seedEditor("ed_2", { brandId: ORG_A });

    expect((await claimEditRequest(created.editRequestId, "ed_1", ORG_A)).ok).toBe(true);
    const second = await claimEditRequest(created.editRequestId, "ed_2", ORG_A);
    expect(second.ok).toBe(false);
    expect(fake.editRequests.get(created.editRequestId)!.editorUserId).toBe("ed_1");
  });
});

// ═══════════════════════════════════════════════════════════════════════════
describe("Q15 — scope: global vs brand-scoped", () => {
  it("a GLOBAL editor claims across brands; a BRAND-scoped one cannot", async () => {
    await seedFundedCreator("MAX", ORG_B); // the request belongs to ORG_B
    const created = await submitRequest({ brandId: ORG_B });
    if (!created.ok) throw new Error("setup failed");

    // A brand editor seated in ORG_A — the WRONG org for this request.
    fake.seedEditor("ed_brand_a", { globalScope: false, brandId: ORG_A });
    const brandAttempt = await claimEditRequest(created.editRequestId, "ed_brand_a", ORG_A);
    expect(brandAttempt.ok).toBe(false);
    // 404, not 409 — an out-of-scope id must not leak that the request exists.
    expect((brandAttempt as { status: number }).status).toBe(404);
    expect(fake.editRequests.get(created.editRequestId)!.editorUserId).toBeNull();

    // A GLOBAL editor, seated in the platform org, reaches it.
    fake.seedEditor("ed_global", { globalScope: true, brandId: "org_platform" });
    const globalAttempt = await claimEditRequest(
      created.editRequestId,
      "ed_global",
      "org_platform",
    );
    expect(globalAttempt.ok).toBe(true);
    expect(fake.editRequests.get(created.editRequestId)!.editorUserId).toBe("ed_global");
  });

  it("a global editor can claim a BRAND-NULL (own-content) request", async () => {
    await seedFundedCreator("MAX", null);
    const created = await submitRequest({ brandId: null });
    if (!created.ok) throw new Error("setup failed");

    // A brand-scoped editor must NOT see a brand-null request: matching
    // `brandId: null` would hand them every own-content request on the platform.
    fake.seedEditor("ed_brand_a", { globalScope: false, brandId: ORG_A });
    expect((await claimEditRequest(created.editRequestId, "ed_brand_a", ORG_A)).ok).toBe(
      false,
    );

    fake.seedEditor("ed_global", { globalScope: true, brandId: "org_platform" });
    expect(
      (await claimEditRequest(created.editRequestId, "ed_global", "org_platform")).ok,
    ).toBe(true);
  });

  it("an INACTIVE or UNPROVISIONED editor reaches nothing (fail-closed)", async () => {
    await seedFundedCreator();
    const created = await submitRequest();
    if (!created.ok) throw new Error("setup failed");

    // ⚠️ THE KEY SEPARATION (Q15): this editor DOES hold a real EDITOR team seat
    // — the kind a shared org invite link can grant SELF-SERVE
    // (app/api/team-invite/[token]/accept) — but has NO admin-granted
    // EditorProfile. A team seat must NOT confer marketplace access, or the
    // invite link becomes a self-serve grant of editor status.
    fake.teamMembers.set("btm_seat_only", {
      id: "btm_seat_only",
      brandId: ORG_A,
      userId: "ed_seat_only",
      role: "EDITOR",
      invitedAt: new Date(),
    });
    const seatOnly = await claimEditRequest(created.editRequestId, "ed_seat_only", ORG_A);
    expect(seatOnly.ok).toBe(false);
    expect((seatOnly as { status: number }).status).toBe(403);

    // Unprovisioned and seatless: also nothing.
    const unprov = await claimEditRequest(created.editRequestId, "ed_nobody", ORG_A);
    expect(unprov.ok).toBe(false);
    expect((unprov as { status: number }).status).toBe(403);

    // Provisioned but switched off.
    fake.seedEditor("ed_off", { active: false, brandId: ORG_A });
    const off = await claimEditRequest(created.editRequestId, "ed_off", ORG_A);
    expect(off.ok).toBe(false);
    expect((off as { status: number }).status).toBe(403);

    expect(fake.editRequests.get(created.editRequestId)!.editorUserId).toBeNull();
  });
});

// ═══════════════════════════════════════════════════════════════════════════
describe("Q13 — delivery records earnings, and money is OFF", () => {
  it("prices twelve finished videos as one job and delivers only the complete unique set", async () => {
    await seedFundedCreator();
    const created = await submitRequest({ videoCount: 12 });
    expect(created).toMatchObject({ ok: true, creditsCharged: 48 });
    if (!created.ok) return;
    expect(fake.editRequests.get(created.editRequestId)?.videoCount).toBe(12);
    fake.seedEditor("ed_1", { brandId: ORG_A });
    expect((await claimEditRequest(created.editRequestId, "ed_1", ORG_A)).ok).toBe(true);
    expect([...fake.editorEarnings.values()]).toHaveLength(1);
    expect([...fake.editorEarnings.values()][0].amountCents).toBe(4200);

    const paths = Array.from({ length: 12 }, (_, index) =>
      `${editDeliveryPrefix(created.editRequestId)}cut-${index}.mp4`);
    expect((await deliverEditRequest(created.editRequestId, "ed_1", ORG_A,
      { assetPaths: paths.slice(0, 11) })).ok).toBe(false);
    expect((await deliverEditRequest(created.editRequestId, "ed_1", ORG_A,
      { assetPaths: [...paths.slice(0, 11), paths[0]] })).ok).toBe(false);
    expect(fake.editRequests.get(created.editRequestId)?.status).toBe("CLAIMED");
    expect(fake.editRequests.get(created.editRequestId)?.deliveredVideoCount).toBe(0);
    expect((await deliverEditRequest(created.editRequestId, "ed_1", ORG_A,
      { assetPaths: paths })).ok).toBe(true);
    expect(fake.editRequests.get(created.editRequestId)?.status).toBe("DELIVERED");
    expect(fake.editRequests.get(created.editRequestId)?.deliveredVideoCount).toBe(12);
    expect([...fake.editorEarnings.values()]).toHaveLength(1);
  });

  it("rejects invalid counts and an unaffordable multi-video job before creating a row", async () => {
    await seedFundedCreator();
    for (const videoCount of [0, 21, 1.5]) {
      expect(await submitRequest({ videoCount })).toMatchObject({ ok: false, reason: "INVALID_VIDEO_COUNT" });
    }
    expect(fake.editRequests.size).toBe(0);
    const result = await submitRequest({ videoCount: 20 });
    expect(result).toMatchObject({ ok: true, creditsCharged: 80 });
    const second = await submitRequest({ videoCount: 20 });
    expect(second).toMatchObject({
      ok: false,
      status: 402,
      reason: "MONTHLY_EDIT_LIMIT",
      message: "This month's edits are used. Buy a credit pack for more.",
    });
    expect(fake.editRequests.size).toBe(1);
  });

  it("retries a keyed multi-video submit without a second charge or changed count", async () => {
    await seedFundedCreator();
    const first = await submitRequest({ videoCount: 12, clientKey: "multi-video-retry" });
    const second = await submitRequest({ videoCount: 12, clientKey: "multi-video-retry" });
    expect(first).toMatchObject({ ok: true, creditsCharged: 48, duplicate: false });
    expect(second).toMatchObject({ ok: true, creditsCharged: 48, duplicate: true });
    expect(fake.editRequests.size).toBe(1);
    expect([...fake.credits.accounts.values()][0].balanceCredits).toBe(52);
    expect(await submitRequest({ videoCount: 1, clientKey: "multi-video-retry" }))
      .toMatchObject({ ok: false, status: 409 });
  });

  it("delivery is owner-scoped, leaves ONE earning, and never pays", async () => {
    await seedFundedCreator();
    const created = await submitRequest();
    if (!created.ok) throw new Error("setup failed");
    fake.seedEditor("ed_1", { brandId: ORG_A });
    fake.seedEditor("ed_2", { brandId: ORG_A });
    await claimEditRequest(created.editRequestId, "ed_1", ORG_A);

    // An editor who does NOT hold the claim cannot deliver it.
    const foreign = await deliverEditRequest(created.editRequestId, "ed_2", ORG_A, {
      assetPath: deliveryPath(created.editRequestId),
    });
    expect(foreign.ok).toBe(false);
    expect((foreign as { status: number }).status).toBe(403);
    // ⚠️ ONE accrual exists ALREADY — the CLAIM minted it (owner, 2026-08-15:
    // "paid on request not on delivery"). The guard here is that the REFUSED
    // delivery minted no SECOND one, and that the money still belongs to the
    // editor who actually holds the claim.
    expect(fake.editorEarnings.size).toBe(1);
    expect([...fake.editorEarnings.values()][0].editorUserId).toBe("ed_1");

    const ok = await deliverEditRequest(created.editRequestId, "ed_1", ORG_A, {
      assetPath: deliveryPath(created.editRequestId),
    });
    expect(ok.ok).toBe(true);

    const row = fake.editRequests.get(created.editRequestId)!;
    expect(row.status).toBe(EDIT_REQUEST_STATUS.DELIVERED);
    expect(row.deliveredAssetPath).toBe(deliveryPath(created.editRequestId));
    expect(row.deliveryDeadlineAt).toBeNull();

    // EXACTLY ONE accrual, and it is RECORDED — never PAID. Minted by the
    // CLAIM, not by this delivery; the delivery's own `recordEditorEarningInTx`
    // is a backstop that correctly no-ops here.
    const earnings = [...fake.editorEarnings.values()];
    expect(earnings).toHaveLength(1);
    expect(earnings[0].status).toBe("RECORDED");
    expect(earnings[0].editorUserId).toBe("ed_1");

    // ⛔ The payout flag is OFF, and the summary can never report a payout.
    expect(EDITOR_PAYOUTS_ENABLED).toBe(false);
    const summary = await getEditorEarningsSummary("ed_1", fake.client as never);
    expect(summary.paidOut).toBe(false);
    expect(summary.jobCount).toBe(1);
  });

  it("a RETRIED delivery never pays the editor twice", async () => {
    await seedFundedCreator();
    const created = await submitRequest();
    if (!created.ok) throw new Error("setup failed");
    fake.seedEditor("ed_1", { brandId: ORG_A });
    await claimEditRequest(created.editRequestId, "ed_1", ORG_A);

    await deliverEditRequest(created.editRequestId, "ed_1", ORG_A, {
      assetPath: deliveryPath(created.editRequestId),
    });
    // A retry: the CAS no longer matches (status is DELIVERED), so it 409s and no
    // second accrual is written. The unique on editRequestId is the backstop.
    const retry = await deliverEditRequest(created.editRequestId, "ed_1", ORG_A, {
      assetPath: deliveryPath(created.editRequestId),
    });
    expect(retry.ok).toBe(false);
    expect([...fake.editorEarnings.values()]).toHaveLength(1);
  });

  /**
   * The P2002 SWALLOW needs its own direct test.
   *
   * Via the public delivery path the swallow is UNREACHABLE — the delivery CAS
   * already refuses the retry, so breaking the swallow left the suite green
   * (measured). But the swallow is the guarantee that survives a caller which
   * reaches the accrual twice inside one retried transaction, so it is asserted
   * directly against the real unique constraint.
   */
  it("recordEditorEarningInTx is idempotent: the 2nd call creates nothing", async () => {
    await seedFundedCreator();
    const created = await submitRequest();
    if (!created.ok) throw new Error("setup failed");

    const first = await recordEditorEarningInTx(fake.client as never, {
      editorUserId: "ed_1",
      editRequestId: created.editRequestId,
    });
    const second = await recordEditorEarningInTx(fake.client as never, {
      editorUserId: "ed_1",
      editRequestId: created.editRequestId,
    });

    expect(first.created).toBe(true);
    // NOT an error, and NOT a second row: the unique constraint is the guarantee.
    expect(second.created).toBe(false);
    expect(second.earningId).toBeNull();
    expect([...fake.editorEarnings.values()]).toHaveLength(1);
    // Same amount reported both times, so a caller cannot double-count either.
    expect(second.amountCents).toBe(first.amountCents);
  });

  /**
   * ⚠️ THE DELIVERED PATH IS NOT INERT DATA.
   *
   * On the creator's "Add to Post Planner" press, `deliveredAssetPath` becomes
   * `Video.storagePath` on a row owned by the CREATOR
   * (lib/editor/creator-requests.ts). So an unguarded, client-supplied path lets
   * a claiming editor name ANY object in the bucket — another creator's private
   * upload — and have the platform mint a Video row pointing at it. Each case
   * below is a distinct escape shape, and each must be refused BEFORE the row
   * flips and BEFORE any earning is accrued.
   */
  it("refuses a delivery path outside THIS request's namespace", async () => {
    await seedFundedCreator();
    const created = await submitRequest();
    if (!created.ok) throw new Error("setup failed");
    fake.seedEditor("ed_1", { brandId: ORG_A });
    await claimEditRequest(created.editRequestId, "ed_1", ORG_A);

    const escapes = [
      // Somebody else's namespace entirely.
      "videos/u_other/private-cut.mp4",
      // Another REQUEST's delivery namespace.
      `${editDeliveryPrefix("er_someone_else")}cut.mp4`,
      // A creator's INGREDIENT namespace.
      "edit-requests/u_other/a1/raw.mp4",
      // Traversal out of a legitimate-looking prefix.
      `${editDeliveryPrefix(created.editRequestId)}../../videos/u_other/x.mp4`,
      // Absolute path.
      `/${editDeliveryPrefix(created.editRequestId)}cut.mp4`,
      // The prefix itself, naming no object.
      editDeliveryPrefix(created.editRequestId),
    ];

    for (const assetPath of escapes) {
      const res = await deliverEditRequest(created.editRequestId, "ed_1", ORG_A, {
        assetPath,
      });
      expect(res.ok, `expected refusal for ${assetPath}`).toBe(false);
      expect((res as { status: number }).status).toBe(400);
    }

    // STATE assertion: nothing moved, and no editor was ever paid for it.
    const row = fake.editRequests.get(created.editRequestId)!;
    expect(row.status).toBe(EDIT_REQUEST_STATUS.CLAIMED);
    expect(row.deliveredAssetPath).toBeNull();
    // The claim's accrual, and ONLY it — a rejected path creates no extra money.
    expect(fake.editorEarnings.size).toBe(1);

    // Positive control: the SAME editor, on the SAME request, with a key inside
    // the namespace — so the refusals above are about the path, not the caller.
    const good = await deliverEditRequest(created.editRequestId, "ed_1", ORG_A, {
      assetPath: deliveryPath(created.editRequestId),
    });
    expect(good.ok).toBe(true);
  });

  it("refuses a delivery with no finished asset", async () => {
    await seedFundedCreator();
    const created = await submitRequest();
    if (!created.ok) throw new Error("setup failed");
    fake.seedEditor("ed_1", { brandId: ORG_A });
    await claimEditRequest(created.editRequestId, "ed_1", ORG_A);

    const res = await deliverEditRequest(created.editRequestId, "ed_1", ORG_A, {
      assetPath: "  ",
    });
    expect(res.ok).toBe(false);
    expect((res as { status: number }).status).toBe(400);
    // The claim's accrual, and ONLY it — a rejected delivery creates no extra.
    expect(fake.editorEarnings.size).toBe(1);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
describe("Q14 — timeouts, return-to-pool, and IDEMPOTENT refunds", () => {
  it("unclaimed past the window ⇒ cancelled + 4 credits refunded", async () => {
    await seedFundedCreator();
    const created = await submitRequest();
    if (!created.ok) throw new Error("setup failed");

    const acct = [...fake.credits.accounts.values()][0];
    expect(acct.balanceCredits).toBe(96);

    const later = new Date(Date.now() + EDIT_REQUEST_CLAIM_WINDOW_MS + 1000);
    const summary = await sweepEditRequestTimeouts(later);

    expect(summary.cancelledUnclaimed).toBe(1);
    expect(summary.refundedCredits).toBe(4);
    expect(summary.failed).toBe(0);

    const row = fake.editRequests.get(created.editRequestId)!;
    expect(row.status).toBe(EDIT_REQUEST_STATUS.CANCELLED);
    expect(row.cancelReason).toBe(EDIT_REQUEST_CANCEL_REASON.CLAIM_TIMEOUT);
    // Balance is whole again.
    expect([...fake.credits.accounts.values()][0].balanceCredits).toBe(100);
  });

  it("a RETRIED sweep refunds ONCE — proven from the LEDGER, not a spy", async () => {
    await seedFundedCreator();
    const created = await submitRequest();
    if (!created.ok) throw new Error("setup failed");

    const later = new Date(Date.now() + EDIT_REQUEST_CLAIM_WINDOW_MS + 1000);

    // Run the sweep FIVE times, as a flapping worker would.
    const summaries = [];
    for (let i = 0; i < 5; i += 1) {
      summaries.push(await sweepEditRequestTimeouts(later));
    }

    // Only the FIRST tick transitioned the row; the rest matched 0 rows.
    expect(summaries[0].cancelledUnclaimed).toBe(1);
    expect(summaries.slice(1).every((s) => s.cancelledUnclaimed === 0)).toBe(true);
    expect(summaries.reduce((n, s) => n + s.refundedCredits, 0)).toBe(4);

    // THE authoritative assertion: exactly ONE REFUND entry of +4 in the ledger,
    // and the balance is exactly restored — never inflated.
    const entries = fake.ledgerFor(EDIT_REQUEST_REF_TYPE, created.editRequestId);
    const refunds = entries.filter((e) => e.type === "REFUND");
    expect(refunds).toHaveLength(1);
    expect(refunds[0].amountCredits).toBe(4);
    expect([...fake.credits.accounts.values()][0].balanceCredits).toBe(100);
  });

  it("refunds all 48 credits once when a twelve-video job times out before claim", async () => {
    await seedFundedCreator();
    const created = await submitRequest({ videoCount: 12 });
    if (!created.ok) throw new Error("setup failed");
    const later = new Date(Date.now() + EDIT_REQUEST_CLAIM_WINDOW_MS + 1000);
    await sweepEditRequestTimeouts(later);
    await sweepEditRequestTimeouts(later);
    const refunds = fake.ledgerFor(EDIT_REQUEST_REF_TYPE, created.editRequestId)
      .filter((entry) => entry.type === "REFUND");
    expect(refunds).toHaveLength(1);
    expect(refunds[0].amountCredits).toBe(48);
    expect([...fake.credits.accounts.values()][0].balanceCredits).toBe(100);
    const old = fake.editRequests.get(created.editRequestId);
    expect(old).toBeDefined();
    expect(canReuseCancelledBatchLink(old!)).toBe(true);
  });

  it("never replaces an active, delivered, or not-yet-refunded batch source link", () => {
    const refundedAt = new Date();
    for (const status of ["AVAILABLE", "CLAIMED", "DELIVERED"]) {
      expect(canReuseCancelledBatchLink({ status, creditsCharged: 8, refundedAt })).toBe(false);
    }
    expect(canReuseCancelledBatchLink({ status: "CANCELLED", creditsCharged: 8, refundedAt: null })).toBe(false);
    expect(canReuseCancelledBatchLink({ status: "CANCELLED", creditsCharged: 8, refundedAt })).toBe(true);
    expect(canReuseCancelledBatchLink({ status: "CANCELLED", creditsCharged: 0, refundedAt: null })).toBe(true);
  });

  /**
   * TRUE OVERLAP, and it needs its own test.
   *
   * The sequential retry test above does NOT exercise the sweep's CAS: by tick 2
   * the row no longer matches the `findMany`, so the guarded `updateMany` is never
   * reached, and removing its `status` term left the suite green (measured). This
   * runs TWO sweeps CONCURRENTLY so both READ the row before either WRITES —
   * which is the real cron-overlap scenario the CAS exists for.
   */
  it("two CONCURRENT sweeps: exactly one cancels, and it refunds exactly once", async () => {
    await seedFundedCreator();
    const created = await submitRequest();
    if (!created.ok) throw new Error("setup failed");

    const later = new Date(Date.now() + EDIT_REQUEST_CLAIM_WINDOW_MS + 1000);
    const [s1, s2] = await Promise.all([
      sweepEditRequestTimeouts(later),
      sweepEditRequestTimeouts(later),
    ]);

    // Both ticks saw the row; only ONE may have transitioned it.
    expect(s1.cancelledUnclaimed + s2.cancelledUnclaimed).toBe(1);
    expect(s1.refundedCredits + s2.refundedCredits).toBe(4);

    const refunds = fake
      .ledgerFor(EDIT_REQUEST_REF_TYPE, created.editRequestId)
      .filter((e) => e.type === "REFUND");
    expect(refunds).toHaveLength(1);
    expect([...fake.credits.accounts.values()][0].balanceCredits).toBe(100);
  });

  it("⚠️ REVERSED: a late job WAITS for the creator instead of being auto-re-pooled", async () => {
    // ═══ WHAT THIS TEST USED TO ASSERT, AND WHY IT NO LONGER DOES ══════════
    // It used to be "an ABANDONED job RETURNS TO THE POOL before it is ever
    // cancelled" — the sweep re-pooled once (reclaimCount 0 → 1) and only
    // cancelled on the second miss. Owner, 2026-08-15: past the deadline the
    // CREATOR chooses, refund or re-pool. So the sweep no longer decides, and
    // `returnedToPool` is permanently 0.
    await seedFundedCreator();
    const created = await submitRequest();
    if (!created.ok) throw new Error("setup failed");
    fake.seedEditor("ed_1", { brandId: ORG_A });
    await claimEditRequest(created.editRequestId, "ed_1", ORG_A);

    const afterDelivery = new Date(
      Date.now() + EDIT_REQUEST_DELIVERY_WINDOW_MS + 1000,
    );
    const first = await sweepEditRequestTimeouts(afterDelivery);

    // The deadline has passed and the sweep does NOTHING: this window belongs
    // to the creator. Taking the decision now would grant and remove their
    // choice in the same tick.
    expect(first.returnedToPool).toBe(0);
    expect(first.cancelledAbandoned).toBe(0);
    expect(first.refundedCredits).toBe(0);

    const row = fake.editRequests.get(created.editRequestId)!;
    expect(row.status).toBe(EDIT_REQUEST_STATUS.CLAIMED);
    expect(row.editorUserId).toBe("ed_1");
    expect(row.reclaimCount).toBe(0);
    // Still charged; nothing refunded.
    expect([...fake.credits.accounts.values()][0].balanceCredits).toBe(96);

    // ⚠️ AND IT DOES NOT SIT THERE FOREVER. Once the creator's grace expires the
    // sweep takes the SAFE half — cancel + refund — on their behalf.
    const afterGrace = new Date(
      afterDelivery.getTime() + EDIT_REQUEST_LATE_DECISION_GRACE_MS + 1000,
    );
    const second = await sweepEditRequestTimeouts(afterGrace);
    expect(second.cancelledAbandoned).toBe(1);
    expect(second.refundedCredits).toBe(4);

    const final = fake.editRequests.get(created.editRequestId)!;
    expect(final.status).toBe(EDIT_REQUEST_STATUS.CANCELLED);
    expect(final.cancelReason).toBe(EDIT_REQUEST_CANCEL_REASON.DELIVERY_TIMEOUT);
    // The late editor is recorded, and their pay is forfeited by the platform
    // rather than by any human.
    expect(final.editorUserId).toBe("ed_1");
    const earning = [...fake.editorEarnings.values()].find(
      (e) => e.editRequestId === created.editRequestId,
    )!;
    expect(earning.status).toBe("FORFEITED");
    expect(earning.forfeitReason).toBe("LATE_AUTO_REFUND");
    expect(earning.forfeitedByUserId).toBeNull();
    expect([...fake.credits.accounts.values()][0].balanceCredits).toBe(100);
  });

  it("the grace auto-refund is idempotent across overlapping ticks", async () => {
    await seedFundedCreator();
    const created = await submitRequest();
    if (!created.ok) throw new Error("setup failed");
    fake.seedEditor("ed_1", { brandId: ORG_A });
    await claimEditRequest(created.editRequestId, "ed_1", ORG_A);

    const t = new Date(
      Date.now() +
        EDIT_REQUEST_DELIVERY_WINDOW_MS +
        EDIT_REQUEST_LATE_DECISION_GRACE_MS +
        1000,
    );
    const [s1, s2] = await Promise.all([
      sweepEditRequestTimeouts(t),
      sweepEditRequestTimeouts(t),
    ]);

    // Both ticks saw the row; only ONE may have transitioned it, refunded it,
    // or forfeited the editor.
    expect(s1.cancelledAbandoned + s2.cancelledAbandoned).toBe(1);
    expect(s1.refundedCredits + s2.refundedCredits).toBe(4);
    expect([...fake.credits.accounts.values()][0].balanceCredits).toBe(100);

    const earnings = [...fake.editorEarnings.values()].filter(
      (e) => e.editRequestId === created.editRequestId,
    );
    expect(earnings).toHaveLength(1);
    expect(earnings[0].status).toBe("FORFEITED");
  });

  it("a DELIVERED request is never swept, cancelled, or refunded", async () => {
    await seedFundedCreator();
    const created = await submitRequest();
    if (!created.ok) throw new Error("setup failed");
    fake.seedEditor("ed_1", { brandId: ORG_A });
    await claimEditRequest(created.editRequestId, "ed_1", ORG_A);
    await deliverEditRequest(created.editRequestId, "ed_1", ORG_A, {
      assetPath: deliveryPath(created.editRequestId),
    });

    const wayLater = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000);
    const summary = await sweepEditRequestTimeouts(wayLater);

    expect(summary).toMatchObject({
      cancelledUnclaimed: 0,
      returnedToPool: 0,
      cancelledAbandoned: 0,
      refundedCredits: 0,
    });
    expect(fake.editRequests.get(created.editRequestId)!.status).toBe(
      EDIT_REQUEST_STATUS.DELIVERED,
    );
    // The creator stays charged for work that WAS delivered.
    expect([...fake.credits.accounts.values()][0].balanceCredits).toBe(96);
  });

  it("a request with NO ledger debit refunds 0 and does NOT crash the sweep", async () => {
    // ⚠️ Spec Q17 deleted ULTRA, which was the ONLY marketplace-eligible plan
    // that was not credit-metered — `EDIT_REQUEST_ELIGIBLE_PLANS` and
    // `CREDIT_METERED_PLANS` are now the SAME list (PRO, MAX), so a non-metered
    // eligible creator is no longer reachable through the plan.
    //
    // The guard it covered is NOT dead, so this test is rewritten rather than
    // deleted: `refundCredits` returns the typed NOTHING_TO_REFUND whenever the
    // LEDGER holds no debit for the reference — an admin-voided debit, a row
    // predating metering, or a partially-migrated request — and
    // `refundEditRequestCredits` must turn that into 0, not an exception. A
    // sweep that threw here would die on the FIRST such row and strand every
    // later timeout in the batch.
    await seedFundedCreator();
    const created = await submitRequest();
    if (!created.ok) throw new Error("setup failed");
    expect(created.creditsCharged).toBe(4);
    // Model "was never actually charged": remove the debit from the ledger, so
    // the per-reference refund bound computes Σ|DEBIT| = 0.
    fake.credits.ledgerEntries.clear();

    const later = new Date(Date.now() + EDIT_REQUEST_CLAIM_WINDOW_MS + 1000);
    const summary = await sweepEditRequestTimeouts(later);

    expect(summary.cancelledUnclaimed).toBe(1);
    expect(summary.refundedCredits).toBe(0);
    expect(summary.failed).toBe(0);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
describe("Q15 — editors are ONLY added in admin", () => {
  it("a non-admin actor cannot grant editor status", async () => {
    fake.seedUser({ id: "u_not_admin", plan: "MAX", adminRole: null });
    fake.seedUser({ id: "u_target", plan: "FREE" });

    const res = await provisionMarketplaceEditor({
      actorUserId: "u_not_admin",
      targetUserId: "u_target",
      source: "ADMIN_DIRECT",
    });

    expect(res.ok).toBe(false);
    if (res.ok) throw new Error("unreachable");
    expect(res.reason).toBe("NOT_ADMIN");
    expect(res.status).toBe(403);
    // STATE: no profile was created.
    expect(fake.editorProfiles.size).toBe(0);
  });

  it("an unknown actor cannot grant editor status (fail-closed)", async () => {
    fake.seedUser({ id: "u_target", plan: "FREE" });
    const res = await provisionMarketplaceEditor({
      actorUserId: "u_ghost",
      targetUserId: "u_target",
      source: "ADMIN_DIRECT",
    });
    expect(res.ok).toBe(false);
    expect(fake.editorProfiles.size).toBe(0);
  });

  /**
   * ⚠️ THIS TEST USED TO ASSERT THE OPPOSITE FOR `ADMIN_DIRECT`, and the change
   * is the owner's, not a convenience. 2026-08-11, verbatim: *"All the editors
   * on the platform should be already included in general for Ripple"* and
   * *"Don't limit them."* The old "conservative" brand-only default for an admin
   * grant is exactly the limit he removed.
   */
  it("EVERY admin grant lands in the general Ripple pool, whatever the source", async () => {
    fake.seedUser({ id: "u_admin", plan: "ADMIN", adminRole: "ADMIN" });
    fake.seedUser({ id: "u_target", plan: "FREE" });

    const direct = await provisionMarketplaceEditor({
      actorUserId: "u_admin",
      targetUserId: "u_target",
      source: "ADMIN_DIRECT",
    });
    expect(direct.ok).toBe(true);
    if (!direct.ok) throw new Error("unreachable");
    expect(direct.globalScope).toBe(true);
    expect(direct.created).toBe(true);

    const signup = await provisionMarketplaceEditor({
      actorUserId: "u_admin",
      targetUserId: "u_target",
      source: "EDITOR_SIGNUP_APPROVAL",
    });
    expect(signup.ok).toBe(true);
    if (!signup.ok) throw new Error("unreachable");
    expect(signup.globalScope).toBe(true);
    // Upsert, not a duplicate.
    expect(fake.editorProfiles.size).toBe(1);

    // Brand-only is still REACHABLE — it is now a deliberate admin downgrade
    // rather than a default anybody lands in by omission.
    const downgraded = await provisionMarketplaceEditor({
      actorUserId: "u_admin",
      targetUserId: "u_target",
      source: "ADMIN_DIRECT",
      globalScope: false,
    });
    expect(downgraded.ok).toBe(true);
    if (!downgraded.ok) throw new Error("unreachable");
    expect(downgraded.globalScope).toBe(false);
  });

  it("a global editor gets exactly ONE seat, in the PLATFORM org", async () => {
    fake.seedUser({ id: "u_admin", plan: "ADMIN", adminRole: "ADMIN" });
    fake.seedUser({ id: "u_target", plan: "FREE" });

    await provisionMarketplaceEditor({
      actorUserId: "u_admin",
      targetUserId: "u_target",
      source: "EDITOR_SIGNUP_APPROVAL",
    });

    const seats = [...fake.teamMembers.values()].filter((m) => m.userId === "u_target");
    // EXACTLY ONE seat — the one-org confined-staff rule is respected, not
    // bypassed. A global editor is NOT "a member of every org".
    expect(seats).toHaveLength(1);
    expect(seats[0].brandId).toBe("org_platform");
    expect(seats[0].role).toBe("EDITOR");
  });

  it("granting global scope to an EXISTING brand editor mints NO second seat", async () => {
    fake.seedUser({ id: "u_admin", plan: "ADMIN", adminRole: "ADMIN" });
    fake.seedUser({ id: "u_target", plan: "FREE" });
    // Already a brand editor in ORG_A.
    fake.seedEditor("u_target", { globalScope: false, brandId: ORG_A });

    const res = await provisionMarketplaceEditor({
      actorUserId: "u_admin",
      targetUserId: "u_target",
      source: "ADMIN_DIRECT",
      globalScope: true,
    });
    expect(res.ok).toBe(true);
    if (!res.ok) throw new Error("unreachable");
    expect(res.globalScope).toBe(true);
    expect(res.platformSeatId).toBeNull();

    // STILL exactly one seat — "both" is expressed by the PROFILE, never by a
    // second confined seat (which lib/team/provision.ts would refuse anyway).
    const seats = [...fake.teamMembers.values()].filter((m) => m.userId === "u_target");
    expect(seats).toHaveLength(1);
    expect(seats[0].brandId).toBe(ORG_A);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
describe("clientKey submit idempotency — same key must not double-charge", () => {
  function debitTotal(): number {
    return [...fake.credits.ledgerEntries.values()]
      .filter((e) => e.type === "DEBIT")
      .reduce((sum, e) => sum + Math.abs(e.amountCredits), 0);
  }

  it("the same clientKey twice creates ONE request and charges 4 credits once", async () => {
    await seedFundedCreator();
    const first = await submitRequest({ clientKey: "click-aaaa-1111" });
    const second = await submitRequest({ clientKey: "click-aaaa-1111" });

    expect(first.ok).toBe(true);
    expect(second.ok).toBe(true);
    if (!first.ok || !second.ok) throw new Error("unreachable");
    expect(second.duplicate).toBe(true);
    expect(second.editRequestId).toBe(first.editRequestId);
    expect(fake.editRequests.size).toBe(1);
    expect(debitTotal()).toBe(4);
    expect(first.creditsCharged).toBe(4);
    expect(second.creditsCharged).toBe(4);
  });

  it("two different clientKeys are two charges", async () => {
    await seedFundedCreator();
    const a = await submitRequest({ clientKey: "click-aaaa-1111" });
    const b = await submitRequest({ clientKey: "click-bbbb-2222" });
    expect(a.ok && b.ok).toBe(true);
    if (!a.ok || !b.ok) throw new Error("unreachable");
    expect(a.editRequestId).not.toBe(b.editRequestId);
    expect(fake.editRequests.size).toBe(2);
    expect(debitTotal()).toBe(8);
  });

  // ═════════════════════════════════════════════════════════════════════════
  // A DUPLICATE OF A **FINISHED** REQUEST IS NOT A SUCCESS.
  //
  // The key is a HASH, so it resolves to the same row forever. Until this was
  // fixed the short-circuit above answered `ok: true, duplicate: true` whatever
  // had since happened to that row — which is how a real creator was told
  // "Clips sent to Ripple editors" over and over on a post whose request had
  // been DELIVERED hours earlier, while the database gained no row and no
  // debit. A response that changed nothing must never render as sent.
  // ═════════════════════════════════════════════════════════════════════════
  function setStatus(id: string, status: string) {
    const row = fake.editRequests.get(id);
    if (!row) throw new Error(`no such request ${id}`);
    row.status = status;
  }

  it("REFUSES a repeat press whose key resolves to a DELIVERED request", async () => {
    await seedFundedCreator();
    const first = await submitRequest({ clientKey: "post-handoff:p1" });
    expect(first.ok).toBe(true);
    if (!first.ok) throw new Error("unreachable");
    setStatus(first.editRequestId, "DELIVERED");

    const again = await submitRequest({ clientKey: "post-handoff:p1" });

    // Not `ok`, so no client can render it as a send.
    expect(again.ok).toBe(false);
    if (again.ok) throw new Error("unreachable");
    expect(again.reason).toBe("REQUEST_ALREADY_FINISHED");
    expect(again.status).toBe(409);
    // It names the next real action instead of restating the price.
    expect(again.message).toMatch(/already been edited/i);
    // And it stayed a refusal all the way down: nothing created, nothing taken.
    expect(fake.editRequests.size).toBe(1);
    expect(debitTotal()).toBe(4);
  });

  it("REFUSES one whose key resolves to a CANCELLED request", async () => {
    await seedFundedCreator();
    const first = await submitRequest({ clientKey: "k-cancelled" });
    expect(first.ok).toBe(true);
    if (!first.ok) throw new Error("unreachable");
    setStatus(first.editRequestId, "CANCELLED");

    const again = await submitRequest({ clientKey: "k-cancelled" });
    expect(again.ok).toBe(false);
    if (again.ok) throw new Error("unreachable");
    expect(again.reason).toBe("REQUEST_ALREADY_FINISHED");
    expect(fake.editRequests.size).toBe(1);
    expect(debitTotal()).toBe(4);
  });

  // ⛳ THE PROPERTY THE DETERMINISTIC KEY EXISTS FOR, RESTATED AGAINST THE NEW
  // RULE. A CLAIMED job is LIVE, so a second press is still one request and
  // still one debit — the refusal above must never widen onto this.
  it("a CLAIMED request is still a duplicate, not a refusal", async () => {
    await seedFundedCreator();
    const first = await submitRequest({ clientKey: "k-live-claimed" });
    expect(first.ok).toBe(true);
    if (!first.ok) throw new Error("unreachable");
    setStatus(first.editRequestId, "CLAIMED");

    const again = await submitRequest({ clientKey: "k-live-claimed" });
    expect(again.ok).toBe(true);
    if (!again.ok) throw new Error("unreachable");
    expect(again.duplicate).toBe(true);
    expect(again.editRequestId).toBe(first.editRequestId);
    expect(fake.editRequests.size).toBe(1);
    expect(debitTotal()).toBe(4);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// INCLUDED MONTHLY EDITS (owner, 2026-10-23): "Just offer editing services for
// Pro and Max. Don't offer any credits." / "I want the credit packs live so
// people can buy editing if they want". Only the videos over the month's
// included edits are debited. `monthlyEdits.remaining` stands in for the count
// `remainingMonthlyEdits` takes under the lock (proven on Postgres in
// monthly-edit-budget.db.test.ts); the debit below is the REAL credit engine.
describe("included monthly edits: only the videos over the limit are paid", () => {
  const LIMIT_MESSAGE = "This month's edits are used. Buy a credit pack for more.";
  const debits = () => [...fake.credits.ledgerEntries.values()].filter((e) => e.type === "DEBIT");

  it("an edit inside the limit writes no ledger row and charges 0", async () => {
    await seedFundedCreator("PRO");
    monthlyEdits.remaining = 7;
    const res = await submitRequest({ plan: "PRO" });
    expect(res).toMatchObject({ ok: true, creditsCharged: 0, duplicate: false });
    expect(fake.credits.ledgerEntries.size).toBe(0);
    expect(fake.editRequests.size).toBe(1);
  });

  it("the first edit over the limit debits exactly 4 (EDIT, unitCount 1)", async () => {
    await seedFundedCreator("PRO");
    monthlyEdits.remaining = 0;
    const res = await submitRequest({ plan: "PRO" });
    expect(res).toMatchObject({ ok: true, creditsCharged: 4 });
    expect(debits()).toHaveLength(1);
    expect(debits()[0]).toMatchObject({ amountCredits: -4, action: "EDIT", unitCount: 1 });
  });

  it("a 3-video request with 2 included left debits exactly one video", async () => {
    await seedFundedCreator("PRO");
    monthlyEdits.remaining = 2;
    const res = await submitRequest({ plan: "PRO", videoCount: 3 });
    expect(res).toMatchObject({ ok: true, creditsCharged: 4 });
    expect(debits()).toHaveLength(1);
    expect(debits()[0]).toMatchObject({ amountCredits: -4, unitCount: 1 });
    expect(fake.editRequests.get((res as { editRequestId: string }).editRequestId)?.videoCount).toBe(3);
  });

  it("over the limit with too few credits: 402 MONTHLY_EDIT_LIMIT, nothing written", async () => {
    fake.seedUser({ id: CREATOR, plan: "PRO", brandId: ORG_A });
    await fake.seedCredits(CREATOR, 3);
    monthlyEdits.remaining = 0;
    const res = await submitRequest({ plan: "PRO" });
    expect(res).toMatchObject({
      ok: false, status: 402, reason: "MONTHLY_EDIT_LIMIT", message: LIMIT_MESSAGE,
      requiredCredits: 4, balanceCredits: 3, shortfallCredits: 1,
    });
    expect(fake.editRequests.size).toBe(0);
    expect(fake.credits.ledgerEntries.size).toBe(0);
  });

  // billing-F3 / ui-F2: "null = unlimited, 0 = editing paused". Purchased
  // credits do not unblock a paused plan, and nothing is debited or created.
  it("a paused plan (limit 0) is refused 403 before any debit, credits on hand or not", async () => {
    await seedFundedCreator("PRO");
    monthlyEdits.remaining = "PAUSED";
    const res = await submitRequest({ plan: "PRO" });
    expect(res).toMatchObject({
      ok: false, status: 403, reason: "EDITING_DISABLED", message: "Editing is paused right now.",
    });
    expect(fake.editRequests.size).toBe(0);
    expect(fake.credits.ledgerEntries.size).toBe(0);
  });

  it("null (unlimited) never debits, whatever the video count", async () => {
    await seedFundedCreator("MAX");
    monthlyEdits.remaining = null;
    const res = await submitRequest({ videoCount: 20 });
    expect(res).toMatchObject({ ok: true, creditsCharged: 0 });
    expect(fake.credits.ledgerEntries.size).toBe(0);
  });

  it("the kill switch: an in-limit edit still succeeds, an over-limit edit gets CREDITS_HALTED", async () => {
    await seedFundedCreator("PRO");
    fake.credits.setKillSwitch({ engaged: true, reason: "incident" });
    monthlyEdits.remaining = 3;
    expect(await submitRequest({ plan: "PRO" })).toMatchObject({ ok: true, creditsCharged: 0 });
    monthlyEdits.remaining = 0;
    expect(await submitRequest({ plan: "PRO" })).toMatchObject({ ok: false, status: 402, reason: "CREDITS_HALTED" });
    expect(fake.editRequests.size).toBe(1);
    expect(fake.credits.ledgerEntries.size).toBe(0);
  });

  it("the ADMIN plan and a full admin are never limited and never debited", async () => {
    const { remainingMonthlyEdits } = await import("@/lib/editor/monthly-edit-budget");
    fake.seedUser({ id: CREATOR, plan: "ADMIN", brandId: ORG_A });
    await fake.seedCredits(CREATOR, 0);
    monthlyEdits.remaining = 0;
    expect(await submitRequest({ plan: "ADMIN" })).toMatchObject({ ok: true, creditsCharged: 0 });

    fake.reset();
    fake.seedUser({ id: CREATOR, plan: "MAX", adminRole: "ADMIN", brandId: ORG_A });
    await fake.seedCredits(CREATOR, 0);
    expect(await submitRequest({ plan: "MAX" })).toMatchObject({ ok: true, creditsCharged: 0 });

    expect(remainingMonthlyEdits).not.toHaveBeenCalled();
    expect(fake.credits.ledgerEntries.size).toBe(0);
  });

  it("a trial with a 0 balance: five edits with no ledger row, the sixth is TRIAL_EDIT_LIMIT 403", async () => {
    fake.seedUser({ id: CREATOR, plan: "MAX", brandId: ORG_A, stripeSubscriptionId: null,
      trialEndsAt: new Date(Date.now() + 3 * 86_400_000) });
    await fake.seedCredits(CREATOR, 0);
    monthlyEdits.remaining = 0;
    for (let i = 0; i < 5; i += 1) {
      expect(await submitRequest()).toMatchObject({ ok: true, creditsCharged: 0 });
    }
    expect(await submitRequest()).toMatchObject({ ok: false, status: 403, reason: "TRIAL_EDIT_LIMIT" });
    expect(fake.editRequests.size).toBe(5);
    expect(fake.credits.ledgerEntries.size).toBe(0);
  });

  it("a LITE creator is refused PLAN_NOT_ELIGIBLE before anything is counted", async () => {
    const { remainingMonthlyEdits } = await import("@/lib/editor/monthly-edit-budget");
    fake.seedUser({ id: CREATOR, plan: "LITE", brandId: ORG_A });
    expect(await submitRequest({ plan: "LITE" })).toMatchObject({ ok: false, status: 403, reason: "PLAN_NOT_ELIGIBLE" });
    expect(remainingMonthlyEdits).not.toHaveBeenCalled();
    expect(fake.editRequests.size).toBe(0);
  });

  it("a paid over-limit request that times out is refunded its 4; an included one refunds nothing", async () => {
    await seedFundedCreator("PRO");
    monthlyEdits.remaining = 0;
    const paid = await submitRequest({ plan: "PRO" });
    monthlyEdits.remaining = 5;
    const included = await submitRequest({ plan: "PRO" });
    if (!paid.ok || !included.ok) throw new Error("setup failed");

    await sweepEditRequestTimeouts(new Date(Date.now() + EDIT_REQUEST_CLAIM_WINDOW_MS + 1000));

    const refunds = (id: string) => fake.ledgerFor(EDIT_REQUEST_REF_TYPE, id).filter((e) => e.type === "REFUND");
    expect(refunds(paid.editRequestId).map((e) => e.amountCredits)).toEqual([4]);
    expect(refunds(included.editRequestId)).toHaveLength(0);
    expect([...fake.credits.accounts.values()][0].balanceCredits).toBe(100);
  });
});
