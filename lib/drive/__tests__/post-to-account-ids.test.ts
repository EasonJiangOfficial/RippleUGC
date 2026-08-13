/**
 * Ghost-id regression for Drive watch-folder posting targets.
 *
 * Production bug (owner report 2026-07-29): "@copy.niki" could not save her
 * Google Drive Auto-Post settings — every click produced "One or more accounts
 * not found". The stored array carried an id whose ConnectedAccount row had
 * been hard deleted, and the modal had no row for her to un-check.
 *
 * Real row state (DriveWatchFolder cms4zsinh0001l704jhim92lu, campaign "Invo 2"):
 *   postToAccountIds = ["cms4yryof0001jj04n98ts5k0", "cms4ysik30001l804lyubrker"]
 *   cms4yryof… → INSTAGRAM @copy.niki (live, owned)
 *   cms4ysik3… → absent from ConnectedAccount entirely (ghost)
 */
import { describe, it, expect } from "vitest";
import { resolvePostToAccountIds } from "@/lib/drive/post-to-account-ids";

const OWNER = "cmqsb31a20000ky04n1i5ug4j";
const LIVE_IG = "cms4yryof0001jj04n98ts5k0";
const GHOST = "cms4ysik30001l804lyubrker";
const LIVE_FB = "cms72mts5000ljx042ese5xpn";

describe("resolvePostToAccountIds — ghost pruning", () => {
  it("prunes the ghost id and keeps the live one (the production row)", () => {
    const res = resolvePostToAccountIds({
      submittedIds: [LIVE_IG, GHOST],
      existingRows: [{ id: LIVE_IG, userId: OWNER }],
      callerUserId: OWNER,
    });

    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.accountIds).toEqual([LIVE_IG]);
    expect(res.prunedIds).toEqual([GHOST]);
  });

  it("lets the user ADD a newly selected account while a ghost is still stored", () => {
    // Exactly the owner's action: she ticked the FACEBOOK @copy.niki row while
    // the invisible ghost was still in the selection set.
    const res = resolvePostToAccountIds({
      submittedIds: [LIVE_IG, GHOST, LIVE_FB],
      existingRows: [
        { id: LIVE_IG, userId: OWNER },
        { id: LIVE_FB, userId: OWNER },
      ],
      callerUserId: OWNER,
    });

    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.accountIds).toEqual([LIVE_IG, LIVE_FB]);
    expect(res.prunedIds).toEqual([GHOST]);
  });

  it("keeps two accounts that share a handle but differ by platform", () => {
    // @copy.niki exists as both INSTAGRAM and FACEBOOK. Nothing may de-dupe
    // them onto one another — they are separate publish targets.
    const res = resolvePostToAccountIds({
      submittedIds: [LIVE_IG, LIVE_FB],
      existingRows: [
        { id: LIVE_IG, userId: OWNER },
        { id: LIVE_FB, userId: OWNER },
      ],
      callerUserId: OWNER,
    });

    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.accountIds).toEqual([LIVE_IG, LIVE_FB]);
  });

  it("de-dupes repeated ids without dropping distinct ones", () => {
    const res = resolvePostToAccountIds({
      submittedIds: [LIVE_IG, LIVE_IG, LIVE_FB],
      existingRows: [
        { id: LIVE_IG, userId: OWNER },
        { id: LIVE_FB, userId: OWNER },
      ],
      callerUserId: OWNER,
    });

    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.accountIds).toEqual([LIVE_IG, LIVE_FB]);
  });
});

describe("resolvePostToAccountIds — #SEC-1 cross-tenant publish still rejected", () => {
  it("rejects an id that EXISTS but belongs to another user", () => {
    const res = resolvePostToAccountIds({
      submittedIds: [LIVE_IG, "org-B-acct"],
      existingRows: [
        { id: LIVE_IG, userId: OWNER },
        { id: "org-B-acct", userId: "some-other-org" },
      ],
      callerUserId: OWNER,
    });

    expect(res.ok).toBe(false);
    if (res.ok) return;
    // Names the offending id — not "one or more".
    expect(res.error).toContain("org-B-acct");
    // Never leaks a handle/platform for a row the caller does not own.
    expect(res.error).not.toContain("copy.niki");
  });

  it("rejects a foreign id even when it is the ONLY id sent", () => {
    const res = resolvePostToAccountIds({
      submittedIds: ["org-B-acct"],
      existingRows: [{ id: "org-B-acct", userId: "some-other-org" }],
      callerUserId: OWNER,
    });
    expect(res.ok).toBe(false);
  });

  it("prefers the foreign rejection over pruning when both classes are present", () => {
    const res = resolvePostToAccountIds({
      submittedIds: [GHOST, "org-B-acct"],
      existingRows: [{ id: "org-B-acct", userId: "some-other-org" }],
      callerUserId: OWNER,
    });
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.error).toContain("org-B-acct");
  });
});

describe("resolvePostToAccountIds — nothing left to post to", () => {
  it("rejects (naming the ids) when EVERY submitted id is a ghost", () => {
    const res = resolvePostToAccountIds({
      submittedIds: [GHOST],
      existingRows: [],
      callerUserId: OWNER,
    });

    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.error).toContain(GHOST);
    expect(res.error).toMatch(/re-select/i);
  });
});
