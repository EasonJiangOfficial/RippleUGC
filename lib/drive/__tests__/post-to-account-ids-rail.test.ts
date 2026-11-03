/**
 * ⛳ THE RAIL HALF OF `resolvePostToAccountIds` — THE MONEY GUARD'S PREDICATE.
 *
 * Owner, 2026-08-31: *"make sure that the count selection for Boosted versus
 * normal is correct on there too."*
 *
 * `postToAccountIds` was ownership-checked and nothing else, while the rail
 * decides the PRICE: `lib/scheduling/hooks.ts` bills `PREMIUM_POST_CREDITS *
 * targetCount` on a boosted row. A boosted Drive folder carrying the creator's
 * own API accounts therefore billed the partner rate, per platform, for
 * destinations the partner cannot post to.
 *
 * The route's suite proves the wiring end to end; this file pins the DECISION,
 * and in particular the two ways it must not be softened:
 *   - a wrong-rail id is REJECTED, never pruned (a ghost is harmless, a live
 *     account on the wrong side of a money boundary is not);
 *   - MISSING rail evidence is not "fine" — a caller that forgets to prove the
 *     rail simply gets the old ownership-only behaviour, never a silent pass
 *     for ids it never checked.
 */
import { describe, it, expect } from "vitest";
import { resolvePostToAccountIds } from "@/lib/drive/post-to-account-ids";

const ME = "user-1";
const rows = (...ids: string[]) => ids.map((id) => ({ id, userId: ME }));

describe("resolvePostToAccountIds — the rail", () => {
  it("accepts ids the caller proved are on this rail", () => {
    const out = resolvePostToAccountIds({
      submittedIds: ["a", "b"],
      existingRows: rows("a", "b"),
      callerUserId: ME,
      sameRailIds: new Set(["a", "b"]),
      rail: "BOOSTED",
    });
    expect(out.ok).toBe(true);
    expect(out.ok && out.accountIds).toEqual(["a", "b"]);
  });

  it("REJECTS a wrong-rail id rather than pruning it", () => {
    const out = resolvePostToAccountIds({
      submittedIds: ["partner", "mine"],
      existingRows: rows("partner", "mine"),
      callerUserId: ME,
      sameRailIds: new Set(["partner"]),
      rail: "BOOSTED",
    });
    expect(out.ok).toBe(false);
    // Names the offending id AND the way out, because the creator cannot fix
    // this from the error alone — the fix is the toggle, not the list.
    expect(!out.ok && out.error).toContain("mine");
    expect(!out.ok && out.error).toMatch(/pick normal posting/i);
  });

  it("says the opposite thing on the normal rail — the fix differs", () => {
    const out = resolvePostToAccountIds({
      submittedIds: ["partner"],
      existingRows: rows("partner"),
      callerUserId: ME,
      sameRailIds: new Set(),
      rail: "NORMAL",
    });
    expect(out.ok).toBe(false);
    expect(!out.ok && out.error).toMatch(/pick boosted/i);
  });

  it("the FOREIGN-account rejection still wins — it is the security one", () => {
    const out = resolvePostToAccountIds({
      submittedIds: ["theirs"],
      existingRows: [{ id: "theirs", userId: "someone-else" }],
      callerUserId: ME,
      sameRailIds: new Set(["theirs"]),
      rail: "BOOSTED",
    });
    expect(out.ok).toBe(false);
    expect(!out.ok && out.error).toContain("Accounts not found");
  });

  it("a GHOST id is still pruned, not turned into a rail refusal", () => {
    // No row at all means nothing to publish to and nothing to bill for, so the
    // self-healing prune (production bug 2026-07-29) must survive the new guard.
    const out = resolvePostToAccountIds({
      submittedIds: ["live", "ghost"],
      existingRows: rows("live"),
      callerUserId: ME,
      sameRailIds: new Set(["live"]),
      rail: "BOOSTED",
    });
    expect(out.ok).toBe(true);
    expect(out.ok && out.accountIds).toEqual(["live"]);
    expect(out.ok && out.prunedIds).toEqual(["ghost"]);
  });

  it("omitting the evidence leaves the old behaviour, never a silent pass", () => {
    const out = resolvePostToAccountIds({
      submittedIds: ["a"],
      existingRows: rows("a"),
      callerUserId: ME,
    });
    expect(out.ok).toBe(true);
  });

  it("a tracking-only target (added by username) gets the log-in sentence", () => {
    const out = resolvePostToAccountIds({
      submittedIds: ["mine", "handle"],
      existingRows: [
        { id: "mine", userId: ME, provider: "META_DIRECT", username: "maya.login" },
        { id: "handle", userId: ME, provider: "PUBLIC_HANDLE", username: "maya.posts" },
      ],
      callerUserId: ME,
      sameRailIds: new Set(["mine"]),
      rail: "NORMAL",
    });
    expect(out).toEqual({
      ok: false,
      error:
        "@maya.posts is tracking only. Log in to this account on the Accounts page to post from Ripple.",
    });
  });
});
