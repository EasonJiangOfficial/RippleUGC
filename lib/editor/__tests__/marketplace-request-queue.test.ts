/**
 * The editor marketplace READ MODEL — four buckets, one scope predicate, and
 * Q14's two outcomes kept apart at the DATA layer.
 *
 * ═══ WHY THE Q14 ASSERTIONS LIVE HERE AS WELL AS IN THE COMPONENT TEST ═════
 * "The two timeout outcomes must not collapse into one grey row" can be broken
 * in two independent places: the read model can throw the cause away before the
 * UI ever sees it, or the UI can render both causes identically. A component
 * test cannot catch the first — it is handed a fixture. So the distinction is
 * asserted at BOTH layers, and the component test asserts the second.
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

import {
  LAPSED_WINDOW_MS,
  getEditorRequestQueue,
} from "@/lib/editor/request-queue";
import { EDIT_REQUEST_STATUS } from "@/lib/editor/requests";

const ORG_A = "org_a";
const ORG_B = "org_b";
const NOW = new Date("2026-07-31T12:00:00.000Z");
const ago = (ms: number) => new Date(NOW.getTime() - ms);

let seq = 0;
function seedRequest(over: Partial<Record<string, unknown>> = {}): string {
  seq += 1;
  const id = `er_${seq}`;
  fake.editRequests.set(id, {
    id,
    creatorUserId: "u_creator",
    brandId: ORG_A,
    campaignId: null,
    referenceVideoId: "https://www.tiktok.com/@ref/video/1",
    referenceVideoType: null,
    referenceVideoSnapshot: null,
    title: `Job ${seq}`,
    caption: null,
    notes: null,
    status: EDIT_REQUEST_STATUS.AVAILABLE,
    editorUserId: null,
    claimedAt: null,
    deliveredAt: null,
    cancelledAt: null,
    cancelReason: null,
    deliveredAssetPath: null,
    deliveryNote: null,
    reclaimCount: 0,
    creditsCharged: 4,
    claimDeadlineAt: new Date(NOW.getTime() + 3600_000),
    deliveryDeadlineAt: null,
    refundedAt: null,
    createdAt: ago(3600_000),
    updatedAt: NOW,
    ...over,
  } as never);
  return id;
}

beforeEach(() => {
  fake.reset();
  vi.clearAllMocks();
  seq = 0;
});

// ═══════════════════════════════════════════════════════════════════════════
describe("Q14 — the two timeout outcomes never collapse into one row", () => {
  it("keeps CLAIM_TIMEOUT and DELIVERY_TIMEOUT distinguishable, with ownership", async () => {
    fake.seedEditor("ed_1", { globalScope: true });

    const unclaimed = seedRequest({
      status: EDIT_REQUEST_STATUS.CANCELLED,
      cancelReason: "CLAIM_TIMEOUT",
      cancelledAt: ago(3600_000),
      // Nobody ever claimed it — this is precisely why the lapsed bucket
      // cannot be owner-scoped.
      editorUserId: null,
    });
    const abandonedByMe = seedRequest({
      status: EDIT_REQUEST_STATUS.CANCELLED,
      cancelReason: "DELIVERY_TIMEOUT",
      cancelledAt: ago(7200_000),
      editorUserId: "ed_1",
      reclaimCount: 1,
    });
    const abandonedBySomeoneElse = seedRequest({
      status: EDIT_REQUEST_STATUS.CANCELLED,
      cancelReason: "DELIVERY_TIMEOUT",
      cancelledAt: ago(9000_000),
      editorUserId: "ed_other",
      reclaimCount: 1,
    });

    const queue = await getEditorRequestQueue("ed_1", null, NOW);
    const byId = new Map(queue.lapsed.map((r) => [r.id, r]));

    expect(queue.lapsed).toHaveLength(3);
    // The CAUSE survives to the UI — this is the field the badge switches on.
    expect(byId.get(unclaimed)!.cancelReason).toBe("CLAIM_TIMEOUT");
    expect(byId.get(abandonedByMe)!.cancelReason).toBe("DELIVERY_TIMEOUT");
    // …and so does WHOSE claim it was, which turns "an editor missed this"
    // into "you missed this".
    expect(byId.get(abandonedByMe)!.mine).toBe(true);
    expect(byId.get(abandonedBySomeoneElse)!.mine).toBe(false);
    expect(byId.get(unclaimed)!.mine).toBe(false);
  });

  it("a CREATOR withdrawal is NOT a Q14 lapse and stays out of the bucket", async () => {
    fake.seedEditor("ed_1", { globalScope: true });
    seedRequest({
      status: EDIT_REQUEST_STATUS.CANCELLED,
      cancelReason: "CREATOR",
      cancelledAt: ago(3600_000),
    });

    const queue = await getEditorRequestQueue("ed_1", null, NOW);
    // A creator changing their mind is not a marketplace failure and is none of
    // the editors' business.
    expect(queue.lapsed).toHaveLength(0);
  });

  it("only lapses inside the window are shown", async () => {
    fake.seedEditor("ed_1", { globalScope: true });
    const recent = seedRequest({
      status: EDIT_REQUEST_STATUS.CANCELLED,
      cancelReason: "CLAIM_TIMEOUT",
      cancelledAt: ago(LAPSED_WINDOW_MS - 60_000),
    });
    seedRequest({
      status: EDIT_REQUEST_STATUS.CANCELLED,
      cancelReason: "CLAIM_TIMEOUT",
      cancelledAt: ago(LAPSED_WINDOW_MS + 60_000),
    });

    const queue = await getEditorRequestQueue("ed_1", null, NOW);
    expect(queue.lapsed.map((r) => r.id)).toEqual([recent]);
  });

  it("a re-offered request carries its reclaim count into the pool", async () => {
    fake.seedEditor("ed_1", { globalScope: true });
    const reoffered = seedRequest({ reclaimCount: 1 });

    const queue = await getEditorRequestQueue("ed_1", null, NOW);
    expect(queue.available.find((r) => r.id === reoffered)!.reclaimCount).toBe(1);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
describe("the four buckets", () => {
  it("projects only this editor's live recorded pay for claimed and delivered work", async () => {
    fake.seedEditor("ed_1", { globalScope: true });
    const open = seedRequest({ videoCount: 3 });
    const claimed = seedRequest({ status: EDIT_REQUEST_STATUS.CLAIMED, editorUserId: "ed_1", videoCount: 3 });
    const delivered = seedRequest({ status: EDIT_REQUEST_STATUS.DELIVERED, editorUserId: "ed_1", videoCount: 3 });
    const lapsed = seedRequest({ status: EDIT_REQUEST_STATUS.CANCELLED, editorUserId: "ed_1", cancelReason: "DELIVERY_TIMEOUT", cancelledAt: ago(1000) });
    const other = seedRequest({ status: EDIT_REQUEST_STATUS.CANCELLED, editorUserId: "ed_other", cancelReason: "DELIVERY_TIMEOUT", cancelledAt: ago(1000) });
    const earning = fake.client.editorEarning as { create(args: { data: Record<string, unknown> }): Promise<unknown> };
    await earning.create({ data: { editRequestId: claimed, editorUserId: "ed_1", amountCents: 900 } });
    await earning.create({ data: { editRequestId: delivered, editorUserId: "ed_1", amountCents: 900 } });
    await earning.create({ data: { editRequestId: lapsed, editorUserId: "ed_1", amountCents: 900, status: "FORFEITED", forfeitedAt: NOW, forfeitReason: "LATE_REFUND" } });
    await earning.create({ data: { editRequestId: other, editorUserId: "ed_other", amountCents: 900 } });

    const queue = await getEditorRequestQueue("ed_1", null, NOW);
    expect(queue.available.find((row) => row.id === open)?.recordedEditorPayCents).toBeNull();
    expect(queue.claimed.find((row) => row.id === claimed)?.recordedEditorPayCents).toBe(900);
    expect(queue.delivered.find((row) => row.id === delivered)?.recordedEditorPayCents).toBe(900);
    expect(queue.lapsed.find((row) => row.id === lapsed)?.recordedEditorPayCents).toBeNull();
    expect(queue.lapsed.find((row) => row.id === other)?.recordedEditorPayCents).toBeNull();
  });

  it("splits available / mine-claimed / mine-delivered / lapsed", async () => {
    fake.seedEditor("ed_1", { globalScope: true });

    const open = seedRequest();
    const mineClaimed = seedRequest({
      status: EDIT_REQUEST_STATUS.CLAIMED,
      editorUserId: "ed_1",
      claimedAt: ago(3600_000),
      deliveryDeadlineAt: new Date(NOW.getTime() + 7200_000),
    });
    const theirsClaimed = seedRequest({
      status: EDIT_REQUEST_STATUS.CLAIMED,
      editorUserId: "ed_other",
      claimedAt: ago(3600_000),
    });
    const mineDelivered = seedRequest({
      status: EDIT_REQUEST_STATUS.DELIVERED,
      editorUserId: "ed_1",
      deliveredAt: ago(600_000),
      deliveredAssetPath: "edit-deliveries/er/cut.mp4",
      deliveryNote: "Two versions in the folder.",
    });
    const theirsDelivered = seedRequest({
      status: EDIT_REQUEST_STATUS.DELIVERED,
      editorUserId: "ed_other",
      deliveredAt: ago(600_000),
      deliveredAssetPath: "edit-deliveries/er2/cut.mp4",
    });

    const queue = await getEditorRequestQueue("ed_1", null, NOW);

    expect(queue.available.map((r) => r.id)).toEqual([open]);
    // Another editor's IN-PROGRESS work is not this editor's business.
    expect(queue.claimed.map((r) => r.id)).toEqual([mineClaimed]);
    expect(queue.claimed.map((r) => r.id)).not.toContain(theirsClaimed);
    expect(queue.delivered.map((r) => r.id)).toEqual([mineDelivered]);
    expect(queue.delivered.map((r) => r.id)).not.toContain(theirsDelivered);
    expect(queue.lapsed).toHaveLength(0);
  });

  it("never exposes the delivered STORAGE KEY, only that a delivery exists", async () => {
    fake.seedEditor("ed_1", { globalScope: true });
    seedRequest({
      status: EDIT_REQUEST_STATUS.DELIVERED,
      editorUserId: "ed_1",
      deliveredAt: ago(600_000),
      deliveredAssetPath: "edit-deliveries/er/secret-key.mp4",
    });

    const queue = await getEditorRequestQueue("ed_1", null, NOW);
    const row = queue.delivered[0];
    expect(row.hasDelivery).toBe(true);
    expect(JSON.stringify(row)).not.toContain("secret-key.mp4");
  });
});

// ═══════════════════════════════════════════════════════════════════════════
describe("Q15 — the read and the claim share ONE scope predicate", () => {
  it("a BRAND-scoped editor sees only their own org, in EVERY bucket", async () => {
    fake.seedEditor("ed_a", { brandId: ORG_A });
    const mineOrg = seedRequest({ brandId: ORG_A });
    seedRequest({ brandId: ORG_B });
    seedRequest({
      brandId: ORG_B,
      status: EDIT_REQUEST_STATUS.CANCELLED,
      cancelReason: "CLAIM_TIMEOUT",
      cancelledAt: ago(3600_000),
    });

    const queue = await getEditorRequestQueue("ed_a", ORG_A, NOW);
    expect(queue.available.map((r) => r.id)).toEqual([mineOrg]);
    // The lapsed bucket is scoped by the SAME predicate — a retrospective view
    // is not an exemption from scoping.
    expect(queue.lapsed).toHaveLength(0);
  });

  it("an INACTIVE editor gets EMPTY buckets, never an unfiltered read", async () => {
    fake.seedEditor("ed_off", { globalScope: true, active: false });
    seedRequest();
    seedRequest({
      status: EDIT_REQUEST_STATUS.CANCELLED,
      cancelReason: "CLAIM_TIMEOUT",
      cancelledAt: ago(3600_000),
    });

    const queue = await getEditorRequestQueue("ed_off", ORG_A, NOW);
    expect(queue.available).toEqual([]);
    expect(queue.claimed).toEqual([]);
    expect(queue.delivered).toEqual([]);
    expect(queue.lapsed).toEqual([]);
    // …and the UI is told WHY, so it can explain rather than look broken.
    expect(queue.scope.active).toBe(false);
  });

  it("an UNPROVISIONED editor reaches nothing (fail-closed)", async () => {
    seedRequest();
    const queue = await getEditorRequestQueue("ed_never_granted", ORG_A, NOW);
    expect(queue.available).toEqual([]);
    expect(queue.scope.active).toBe(false);
  });
});

/**
 * ═══ THE COMPOSER HAND-OFF'S FOOTAGE IS IN THE OTHER TABLE ═════════════════
 * Owner, 2026-08-27, verbatim: *"im on the editor side theres none of the
 * materials the creator uplaoded, eidtor should see all the materials and be
 * able to download them"*.
 *
 * ROOT CAUSE. `app/api/posts/[id]/route.ts` hands a planned post to the pool by
 * calling `createEditRequest({ scheduledPostId, … })` with NO `assets`, and
 * `lib/editor/requests.ts` is the only writer of `EditRequestAsset`. So the
 * creator's clips sat in `PostEditAsset` keyed by the post while `_count.assets`
 * counted an empty table — and every such card said "no ingredients attached"
 * with the footage one join away.
 */
describe("the asset count spans BOTH tables", () => {
  beforeEach(() => {
    fake.seedEditor("ed_a", { brandId: ORG_A });
  });

  it("counts the post's own confirmed material on a composer-raised request", async () => {
    fake.seedScheduledPost("sp_assets", null, [
      { uploadedAt: new Date("2026-07-30T00:00:00.000Z") },
      { uploadedAt: new Date("2026-07-30T00:01:00.000Z") },
      { uploadedAt: new Date("2026-07-30T00:02:00.000Z") },
    ]);
    const id = seedRequest({ scheduledPostId: "sp_assets" });

    const queue = await getEditorRequestQueue("ed_a", ORG_A, NOW);
    const row = queue.available.find((r) => r.id === id);
    expect(row?.assetCount).toBe(3);
    // …and the post id is carried, so a surface can reach the material itself.
    expect(row?.scheduledPostId).toBe("sp_assets");
  });

  it("does NOT count an abandoned presign — the download list would refuse it", async () => {
    fake.seedScheduledPost("sp_partial", null, [
      { uploadedAt: new Date("2026-07-30T00:00:00.000Z") },
      { uploadedAt: null },
    ]);
    const id = seedRequest({ scheduledPostId: "sp_partial" });

    const queue = await getEditorRequestQueue("ed_a", ORG_A, NOW);
    expect(queue.available.find((r) => r.id === id)?.assetCount).toBe(1);
  });

  it("a /editing request with no planner row still reports its own ingredients", async () => {
    const id = seedRequest();
    const queue = await getEditorRequestQueue("ed_a", ORG_A, NOW);
    const row = queue.available.find((r) => r.id === id);
    expect(row?.assetCount).toBe(0);
    expect(row?.scheduledPostId).toBeNull();
  });
});
