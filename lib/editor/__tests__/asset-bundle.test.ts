/**
 * lib/editor/asset-bundle.ts — the SIGNING half of the editor download.
 *
 * `asset-access.test.ts` pins WHO may download. This pins what happens once
 * they may: that the decision is actually consulted, that a signed URL is
 * minted per asset with the SHORT ttl, and — the property this repo has been
 * burned by before — that ONE unsignable object does not take the whole
 * response down with it.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const findUnique = vi.fn();
vi.mock("@/lib/prisma", () => ({
  prisma: {
    editRequest: {
      findUnique: (...a: unknown[]) => findUnique(...a),
    },
  },
}));

const createSignedDownloadUrl = vi.fn();
// ⚠️ MOCKED AT THE BARREL `@/lib/storage`, which is where the module under test
// imports it from. Mocking `@/lib/storage-url` (the definition site) would
// silently escape the mock — the repo-wide convention, spelled out in
// lib/media/safe-url.ts.
vi.mock("@/lib/storage", () => ({
  createSignedDownloadUrl: (...a: unknown[]) => createSignedDownloadUrl(...a),
}));

import { getEditRequestAssetBundle } from "@/lib/editor/asset-bundle";
import { EDIT_REQUEST_ASSET_URL_TTL_SECONDS } from "@/lib/editor/asset-access";
import { editRequestAssetPrefix } from "@/lib/editor/requests";

const CREATOR = "u_creator";
const HOLDER = "u_editor";
const STRANGER = "u_stranger";

const key = (n: string) => `${editRequestAssetPrefix(CREATOR)}abc/${n}`;

function seedRequest(over: Record<string, unknown> = {}) {
  findUnique.mockResolvedValue({
    id: "er_1",
    creatorUserId: CREATOR,
    editorUserId: HOLDER,
    status: "CLAIMED",
    assets: [
      {
        id: "a1",
        kind: "VIDEO",
        filename: "b-roll.mp4",
        contentType: "video/mp4",
        sizeBytes: 5_000_000,
        storagePath: key("b-roll.mp4"),
      },
      {
        id: "a2",
        kind: "AUDIO",
        filename: "whoosh.wav",
        contentType: "audio/wav",
        sizeBytes: 240_000,
        storagePath: key("whoosh.wav"),
      },
    ],
    ...over,
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  createSignedDownloadUrl.mockImplementation(async (p: string) => `https://signed/${p}`);
});

describe("the happy path", () => {
  it("signs every asset and returns its metadata", async () => {
    seedRequest();
    const res = await getEditRequestAssetBundle({
      editRequestId: "er_1",
      viewerUserId: HOLDER,
      isStaff: false,
    });

    expect(res.ok).toBe(true);
    if (!res.ok) throw new Error("unreachable");
    expect(res.as).toBe("CLAIM_HOLDER");
    expect(res.assets).toHaveLength(2);
    // Requirement: the editor sees what they are pulling BEFORE they pull it.
    expect(res.assets[0]).toEqual({
      id: "a1",
      kind: "VIDEO",
      filename: "b-roll.mp4",
      contentType: "video/mp4",
      sizeBytes: 5_000_000,
      url: `https://signed/${key("b-roll.mp4")}`,
      unavailableReason: null,
    });
    // The sound effect is a first-class ingredient, not a special case.
    expect(res.assets[1]!.kind).toBe("AUDIO");
    expect(res.assets[1]!.url).toBeTruthy();
  });

  it("NEVER returns a storagePath — the editor gets bytes, not keys", async () => {
    // A key is a durable name in our bucket; a signed URL is a 5-minute
    // capability for one object. `request-queue.ts` reduces
    // `deliveredAssetPath` to a boolean for the same reason.
    seedRequest();
    const res = await getEditRequestAssetBundle({
      editRequestId: "er_1",
      viewerUserId: HOLDER,
      isStaff: false,
    });
    if (!res.ok) throw new Error("unreachable");
    for (const a of res.assets) {
      expect(Object.keys(a)).not.toContain("storagePath");
      expect((a as unknown as Record<string, unknown>).storagePath).toBeUndefined();
    }
    // NOT asserted: that the key is absent from the STRING. A presigned S3 GET
    // necessarily contains the object key in its path — that is what it is a
    // signature over. The property is that the key is not an independently
    // reusable FIELD the client can lift out and send back to us as if it were
    // its own; the URL it is embedded in dies in five minutes.
  });

  it("uses the SHORT ttl, not the storage helper's hour-long default", async () => {
    seedRequest();
    const res = await getEditRequestAssetBundle({
      editRequestId: "er_1",
      viewerUserId: HOLDER,
      isStaff: false,
    });
    if (!res.ok) throw new Error("unreachable");
    expect(res.expiresInSeconds).toBe(EDIT_REQUEST_ASSET_URL_TTL_SECONDS);
    for (const call of createSignedDownloadUrl.mock.calls) {
      expect(call[1]).toBe(EDIT_REQUEST_ASSET_URL_TTL_SECONDS);
    }
  });
});

describe("the access decision is genuinely consulted", () => {
  it("REFUSES a stranger, and signs NOTHING", async () => {
    // The assertion that matters is the second one: a refusal that still minted
    // the URLs would have already created the capabilities, whatever the HTTP
    // response then said.
    seedRequest();
    const res = await getEditRequestAssetBundle({
      editRequestId: "er_1",
      viewerUserId: STRANGER,
      isStaff: false,
    });
    expect(res.ok).toBe(false);
    if (res.ok) throw new Error("unreachable");
    expect(res.status).toBe(404);
    expect(createSignedDownloadUrl).not.toHaveBeenCalled();
  });

  it("REFUSES a holder whose request was CANCELLED by the Q14 timeout", async () => {
    seedRequest({ status: "CANCELLED" });
    const res = await getEditRequestAssetBundle({
      editRequestId: "er_1",
      viewerUserId: HOLDER,
      isStaff: false,
    });
    expect(res.ok).toBe(false);
    expect(createSignedDownloadUrl).not.toHaveBeenCalled();
  });

  it("REFUSES a missing request with the SAME message as a forbidden one", async () => {
    findUnique.mockResolvedValue(null);
    const missing = await getEditRequestAssetBundle({
      editRequestId: "nope",
      viewerUserId: HOLDER,
      isStaff: false,
    });
    seedRequest();
    const forbidden = await getEditRequestAssetBundle({
      editRequestId: "er_1",
      viewerUserId: STRANGER,
      isStaff: false,
    });
    expect(missing.ok).toBe(false);
    expect(forbidden.ok).toBe(false);
    if (missing.ok || forbidden.ok) throw new Error("unreachable");
    // Indistinguishable from outside, or the endpoint becomes an id oracle.
    expect(missing.message).toBe(forbidden.message);
    expect(missing.status).toBe(forbidden.status);
  });
});

describe("one bad object never breaks the rest", () => {
  it("degrades a failed signature to url:null and keeps the others", async () => {
    // The exact shape that once 500'd the whole planner: `getPublicUrl` throwing
    // inside a `.map`. Nine downloadable files must stay downloadable when the
    // tenth is missing from the bucket.
    seedRequest();
    createSignedDownloadUrl.mockImplementation(async (p: string) => {
      if (p.endsWith("whoosh.wav")) throw new Error("NoSuchKey");
      return `https://signed/${p}`;
    });

    const res = await getEditRequestAssetBundle({
      editRequestId: "er_1",
      viewerUserId: HOLDER,
      isStaff: false,
    });
    expect(res.ok).toBe(true);
    if (!res.ok) throw new Error("unreachable");
    expect(res.assets).toHaveLength(2);
    expect(res.assets[0]!.url).toBeTruthy();
    expect(res.assets[1]!.url).toBeNull();
    expect(res.assets[1]!.unavailableReason).toBe("SIGN_FAILED");
    // The metadata still renders, so the editor sees WHICH file is missing.
    expect(res.assets[1]!.filename).toBe("whoosh.wav");
  });

  it("refuses to sign a key outside the creator's own namespace", async () => {
    // Redundant by construction — the key was server-derived at upload and the
    // row is reached through the request's own relation. Checked anyway,
    // because the consequence of it NOT holding is that we presign an arbitrary
    // bucket key and hand it to an editor.
    seedRequest({
      assets: [
        {
          id: "a9",
          kind: "VIDEO",
          filename: "someone-elses.mp4",
          contentType: "video/mp4",
          sizeBytes: 10,
          storagePath: "videos/another-user/private.mp4",
        },
      ],
    });
    const res = await getEditRequestAssetBundle({
      editRequestId: "er_1",
      viewerUserId: HOLDER,
      isStaff: false,
    });
    if (!res.ok) throw new Error("unreachable");
    expect(res.assets[0]!.url).toBeNull();
    expect(res.assets[0]!.unavailableReason).toBe("BAD_PATH");
    expect(createSignedDownloadUrl).not.toHaveBeenCalled();
  });

  it("an empty ingredient list is a success with no assets, not an error", async () => {
    seedRequest({ assets: [] });
    const res = await getEditRequestAssetBundle({
      editRequestId: "er_1",
      viewerUserId: HOLDER,
      isStaff: false,
    });
    expect(res.ok).toBe(true);
    if (!res.ok) throw new Error("unreachable");
    expect(res.assets).toEqual([]);
  });
});
