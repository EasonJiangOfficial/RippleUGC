/**
 * `getEditRequestAssetBundle` — REVOCATION CUTS THE INGREDIENTS.
 *
 * Regression cover for editing-intake-08. A presigned GET is a BEARER TOKEN,
 * so minting one is the only enforcement point that exists. The pure predicate
 * (`decideEditRequestAssetAccess`) knows creator / staff / claim-holder +
 * request status and nothing about the PLATFORM's opinion of the editor —
 * correctly, it holds no database. So a holder whose profile had been set
 * REVOKED + inactive kept answering 200 with freshly signed 300-second links
 * to the creator's raw footage on every call, while the marketplace queue
 * beside it correctly reported `scope.active: false` with empty lists. The
 * links stayed re-mintable until an admin got round to re-pooling the claim.
 *
 * The check lives in the BUNDLE, not the route: `?download=<assetId>`
 * re-enters this same function, so a route-level gate would have closed the
 * listing and left the download open.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const editRequestFindUnique = vi.fn();
const postAssetFindMany = vi.fn();
const editorProfileFindUnique = vi.fn();

vi.mock("@/lib/prisma", () => ({
  prisma: {
    editRequest: { findUnique: (...a: unknown[]) => editRequestFindUnique(...a) },
    postEditAsset: { findMany: (...a: unknown[]) => postAssetFindMany(...a) },
    editorProfile: { findUnique: (...a: unknown[]) => editorProfileFindUnique(...a) },
  },
}));
vi.mock("@/lib/storage", () => ({
  createSignedDownloadUrl: vi.fn(async (p: string) => `https://signed/${p}`),
}));

import { getEditRequestAssetBundle } from "@/lib/editor/asset-bundle";
import { editRequestAssetPrefix } from "@/lib/editor/requests";
import { EDITOR_PROFILE_STATUS } from "@/lib/editor/provisioning";

const CREATOR = "u_creator";
const HOLDER = "ed_holder";

function bundle(viewerUserId: string, isStaff = false) {
  return getEditRequestAssetBundle({ editRequestId: "er_1", viewerUserId, isStaff });
}

beforeEach(() => {
  vi.clearAllMocks();
  postAssetFindMany.mockResolvedValue([]);
  editRequestFindUnique.mockResolvedValue({
    id: "er_1",
    creatorUserId: CREATOR,
    editorUserId: HOLDER,
    status: "CLAIMED",
    scheduledPostId: null,
    assets: [
      {
        id: "a1",
        kind: "VIDEO",
        filename: "clip.mp4",
        contentType: "video/mp4",
        sizeBytes: 100,
        storagePath: `${editRequestAssetPrefix(CREATOR)}x/clip.mp4`,
      },
    ],
  });
  editorProfileFindUnique.mockResolvedValue({ active: true, status: "APPROVED" });
});

describe("editing-intake-08 — a revoked editor loses the bundle they still hold", () => {
  it("control — an active, approved holder gets it", async () => {
    const res = await bundle(HOLDER);
    expect(res.ok).toBe(true);
    expect(res.ok && res.as).toBe("CLAIM_HOLDER");
  });

  it("refuses the SAME holder once the profile is inactive", async () => {
    editorProfileFindUnique.mockResolvedValue({ active: false, status: "REVOKED" });

    const res = await bundle(HOLDER);

    expect(res.ok).toBe(false);
    // The one message every denial here carries — this endpoint must not
    // become an id oracle. The specific reason stays server-side.
    expect(!res.ok && res.status).toBe(404);
    expect(!res.ok && res.reason).toBe("EDITOR_NOT_ACTIVE");
  });

  it("refuses a REVOKED status even while `active` is still true", async () => {
    // The two columns are written by different paths (an admin revoke stamps
    // `status`, the soft off-switch stamps `active`); reading only one is how
    // the hole stayed open.
    editorProfileFindUnique.mockResolvedValue({
      active: true,
      status: EDITOR_PROFILE_STATUS.REVOKED,
    });

    expect((await bundle(HOLDER)).ok).toBe(false);
  });

  it("fails closed when the profile row is gone entirely", async () => {
    editorProfileFindUnique.mockResolvedValue(null);
    expect((await bundle(HOLDER)).ok).toBe(false);
  });

  it("does not touch the profile for the CREATOR — it is their own footage", async () => {
    const res = await bundle(CREATOR);
    expect(res.ok).toBe(true);
    expect(editorProfileFindUnique).not.toHaveBeenCalled();
  });

  it("does not touch the profile for STAFF", async () => {
    const res = await bundle("u_admin", true);
    expect(res.ok).toBe(true);
    expect(editorProfileFindUnique).not.toHaveBeenCalled();
  });

  it("the statuses the bundle refuses on are the ones provisioning.ts defines", async () => {
    // `asset-bundle.ts` spells the two names locally rather than importing the
    // constant (that module pulls in bcryptjs, platform-org and the e-mail
    // outbox, and this one is on every download). This case is what stops the
    // copy drifting.
    for (const status of [EDITOR_PROFILE_STATUS.REVOKED, EDITOR_PROFILE_STATUS.REJECTED]) {
      editorProfileFindUnique.mockResolvedValue({ active: true, status });
      expect((await bundle(HOLDER)).ok).toBe(false);
    }
    for (const status of [EDITOR_PROFILE_STATUS.APPROVED, EDITOR_PROFILE_STATUS.PENDING]) {
      editorProfileFindUnique.mockResolvedValue({ active: true, status });
      expect((await bundle(HOLDER)).ok).toBe(true);
    }
  });
});
