/**
 * editing-intake-08 — A REVOKED EDITOR KEEPS THE INGREDIENT BUNDLE OF THE
 * CLAIM THEY STILL HOLD.
 *
 * `GET /api/editor/requests/[id]/assets` is the one editor-facing route on
 * `requireSession` rather than `requireEditor` (map ⚠️), and the decision it
 * delegates to — `decideEditRequestAssetAccess` (lib/editor/asset-access.ts)
 * — knows only creator / staff / claim-holder + status. Nothing on that path
 * reads `EditorProfile.status`. Reproduced on the lane: the holder of
 * `qa-edit-available` (CLAIMED) was set REVOKED + inactive; `/api/editor/
 * requests` answered `scope.active:false` with empty queues, and the bundle
 * still answered 200 with signed URLs (300 s TTL, re-mintable on every call).
 *
 * Driven through `getEditRequestAssetBundle` on the fake so the assertion is
 * about the decision, not the transport.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createFakeMarketplacePrisma } from "@/lib/editor/__tests__/fake-marketplace-prisma";

const fake = createFakeMarketplacePrisma();
const fakeRef = fake;
vi.mock("@/lib/prisma", () => ({
  get prisma() {
    return fakeRef.client;
  },
}));
vi.mock("@/lib/storage", () => ({
  createSignedDownloadUrl: vi.fn(async (path: string) => `signed://${path}`),
  headObject: vi.fn(async () => ({ contentLength: 1, contentType: "video/mp4" })),
}));

import { getEditRequestAssetBundle } from "@/lib/editor/asset-bundle";

const REQ = "req_held";
const CREATOR = "u_creator";
const EDITOR = "ed_holder";

function seedHeldRequest() {
  fake.seedUser({ id: CREATOR, plan: "PRO" });
  fake.seedEditor(EDITOR, { brandId: null });
  fake.editRequests.set(REQ, {
    id: REQ,
    creatorUserId: CREATOR,
    brandId: null,
    campaignId: null,
    referenceVideoId: "https://www.tiktok.com/@r/video/1",
    referenceVideoType: null,
    referenceVideoSnapshot: null,
    title: "held job",
    caption: null,
    notes: null,
    status: "CLAIMED",
    editorUserId: EDITOR,
    creditsCharged: 4,
    claimDeadlineAt: new Date(Date.now() - 3_600_000),
    deliveryDeadlineAt: new Date(Date.now() + 82_800_000),
    scheduledPostId: null,
    autoEdit: false,
    autoEditStage: null,
    trialSubsidised: false,
    createdAt: new Date(),
  } as never);
  fake.editRequestAssets.set("asset_1", {
    id: "asset_1",
    editRequestId: REQ,
    kind: "VIDEO",
    storagePath: `edit-requests/${CREATOR}/x/clip.mp4`,
    filename: "clip.mp4",
    contentType: "video/mp4",
    sizeBytes: 100,
  } as never);
}

beforeEach(() => {
  fake.reset();
  vi.clearAllMocks();
});

describe("editing-intake-08 — revocation must cut ingredient access on held claims", () => {
  it("control — an active, approved holder gets the bundle", async () => {
    seedHeldRequest();
    const res = await getEditRequestAssetBundle({ editRequestId: REQ, viewerUserId: EDITOR, isStaff: false });
    expect(res.ok).toBe(true);
  });

  it("editing-intake-08 — the same holder, profile REVOKED and inactive, is refused", async () => {
    seedHeldRequest();
    // ⚠️ `fake.editorProfiles` is keyed by PROFILE ID (`ep1`, `ep2`, …), not by
    // user id — `profilesByUser` is the index in between. `get(EDITOR)`
    // therefore answered `undefined` and the `if (profile)` guard below made
    // the whole revocation a NO-OP, so this case was asserting against an
    // ACTIVE holder and could not be turned green by any product change.
    // Corrected to look the row up the way the fake stores it. The assertion
    // is untouched.
    const profile = [...fake.editorProfiles.values()].find(
      (p) => (p as { userId?: string }).userId === EDITOR,
    ) as { status?: string; active?: boolean } | undefined;
    expect(profile).toBeDefined();
    if (profile) {
      profile.status = "REVOKED";
      profile.active = false;
    }
    const res = await getEditRequestAssetBundle({ editRequestId: REQ, viewerUserId: EDITOR, isStaff: false });
    // INVARIANT: an editor the platform has revoked is not an editor; the
    // creator's raw material must not stay downloadable to them while the
    // admin gets round to re-pooling the claim. Today: ok:true, signed URLs.
    expect(res.ok).toBe(false);
  });
});
