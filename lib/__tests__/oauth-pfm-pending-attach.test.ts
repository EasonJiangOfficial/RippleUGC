/**
 * Unit tests for the PFM pending-attach + just-linked-account Redis markers.
 *
 * S4 focus: `recordPfmLinkedAccount` / `getPfmLinkedAccount` — the NON-consumed
 * marker the Quickstart OAuth callback reads to recover the just-connected
 * identity (the redirect carries no accountIds). The markers must be:
 *   - keyed per user + platform (so one user/platform can't scope another),
 *   - non-destructive on read (a retry may re-read within the TTL),
 *   - fail-open (a Redis blip degrades to today's unscoped callback, never
 *     throws and never blocks a connect).
 *
 * ioredis is mocked with a tiny in-memory store so no real Redis is needed.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

// One shared fake store across the singleton the module lazily constructs.
const store = new Map<string, string>();
let failMode: "none" | "throw" = "none";

vi.mock("ioredis", () => {
  class FakeRedis {
    constructor(_url?: string, _opts?: unknown) {}
    on() {}
    async set(key: string, value: string) {
      if (failMode === "throw") throw new Error("redis down");
      store.set(key, value);
      return "OK";
    }
    async get(key: string) {
      if (failMode === "throw") throw new Error("redis down");
      return store.has(key) ? store.get(key)! : null;
    }
    async del(key: string) {
      if (failMode === "throw") throw new Error("redis down");
      const existed = store.delete(key);
      return existed ? 1 : 0;
    }
    async call(cmd: string, key: string) {
      if (failMode === "throw") throw new Error("redis down");
      if (cmd === "GETDEL") {
        const v = store.get(key) ?? null;
        store.delete(key);
        return v;
      }
      return null;
    }
  }
  return { default: FakeRedis };
});

import {
  setPfmPendingAttach,
  consumePfmPendingAttach,
  peekPfmPendingAttach,
  recordPfmLinkedAccount,
  getPfmLinkedAccount,
  clearPfmLinkedAccount,
} from "@/lib/oauth-pfm-pending-attach";

beforeEach(() => {
  store.clear();
  failMode = "none";
  vi.clearAllMocks();
});

describe("recordPfmLinkedAccount / getPfmLinkedAccount (S4)", () => {
  it("round-trips the just-linked account id for a user+platform", async () => {
    await recordPfmLinkedAccount("u1", "INSTAGRAM", "pfm-sa-1");
    expect(await getPfmLinkedAccount("u1", "INSTAGRAM")).toBe("pfm-sa-1");
  });

  it("reads NON-destructively — a second read still returns the id (retry-safe)", async () => {
    await recordPfmLinkedAccount("u1", "INSTAGRAM", "pfm-sa-1");
    expect(await getPfmLinkedAccount("u1", "INSTAGRAM")).toBe("pfm-sa-1");
    // Unlike consumePfmPendingAttach (GETDEL), the marker must survive re-reads.
    expect(await getPfmLinkedAccount("u1", "INSTAGRAM")).toBe("pfm-sa-1");
  });

  it("isolates by platform — a TikTok marker never resolves an Instagram lookup", async () => {
    await recordPfmLinkedAccount("u1", "TIKTOK", "pfm-tt-9");
    expect(await getPfmLinkedAccount("u1", "INSTAGRAM")).toBeNull();
    expect(await getPfmLinkedAccount("u1", "TIKTOK")).toBe("pfm-tt-9");
  });

  it("isolates by user — user u2 can never read user u1's marker", async () => {
    await recordPfmLinkedAccount("u1", "INSTAGRAM", "pfm-sa-1");
    expect(await getPfmLinkedAccount("u2", "INSTAGRAM")).toBeNull();
  });

  it("returns null when there is no marker", async () => {
    expect(await getPfmLinkedAccount("nobody", "INSTAGRAM")).toBeNull();
  });

  it("ignores an empty provider account id (never writes a blank marker)", async () => {
    await recordPfmLinkedAccount("u1", "INSTAGRAM", "");
    expect(await getPfmLinkedAccount("u1", "INSTAGRAM")).toBeNull();
  });

  it("FAILS OPEN — a Redis error yields null on read and never throws on write", async () => {
    failMode = "throw";
    await expect(
      recordPfmLinkedAccount("u1", "INSTAGRAM", "pfm-sa-1"),
    ).resolves.toBeUndefined();
    expect(await getPfmLinkedAccount("u1", "INSTAGRAM")).toBeNull();
  });

  it("does NOT collide with the pending-attach (campaign) marker under the same key space", async () => {
    // Both markers are keyed by userId+platform but on DISTINCT prefixes, so
    // recording a linked account must not clobber the campaign attach intent.
    // NOTE: setPfmPendingAttach clears the linked marker FIRST (connect-start
    // reset), so record AFTER it — the real-flow order (connect-start, then the
    // webhook records) — to assert the two markers don't collide.
    await setPfmPendingAttach("u1", "INSTAGRAM", "camp-1");
    await recordPfmLinkedAccount("u1", "INSTAGRAM", "pfm-sa-1");
    expect(await getPfmLinkedAccount("u1", "INSTAGRAM")).toBe("pfm-sa-1");
    // The linked marker read must not consume the attach intent…
    expect(await consumePfmPendingAttach("u1", "INSTAGRAM")).toBe("camp-1");
    // …and consuming the attach intent must not remove the linked marker.
    expect(await getPfmLinkedAccount("u1", "INSTAGRAM")).toBe("pfm-sa-1");
  });
});

describe("peekPfmPendingAttach (one Facebook approval, several Page events)", () => {
  it("reads the intent without deleting it, so every Page event sees it", async () => {
    await setPfmPendingAttach("u1", "FACEBOOK", "camp-1");
    expect(await peekPfmPendingAttach("u1", "FACEBOOK")).toBe("camp-1");
    expect(await peekPfmPendingAttach("u1", "FACEBOOK")).toBe("camp-1");
    expect(await peekPfmPendingAttach("u2", "FACEBOOK")).toBeNull();
  });

  it("FAILS OPEN — a Redis error reads as no intent", async () => {
    failMode = "throw";
    expect(await peekPfmPendingAttach("u1", "FACEBOOK")).toBeNull();
  });
});

describe("clearPfmLinkedAccount (S4 stale-marker defense)", () => {
  it("deletes the just-linked marker so a later read returns null", async () => {
    await recordPfmLinkedAccount("u1", "INSTAGRAM", "pfm-sa-1");
    expect(await getPfmLinkedAccount("u1", "INSTAGRAM")).toBe("pfm-sa-1");
    await clearPfmLinkedAccount("u1", "INSTAGRAM");
    expect(await getPfmLinkedAccount("u1", "INSTAGRAM")).toBeNull();
  });

  it("only clears the EXACT user+platform key — never a sibling account's marker", async () => {
    await recordPfmLinkedAccount("u1", "INSTAGRAM", "pfm-ig-1");
    await recordPfmLinkedAccount("u1", "TIKTOK", "pfm-tt-1");
    await recordPfmLinkedAccount("u2", "INSTAGRAM", "pfm-ig-2");
    await clearPfmLinkedAccount("u1", "INSTAGRAM");
    // The cleared one is gone…
    expect(await getPfmLinkedAccount("u1", "INSTAGRAM")).toBeNull();
    // …but the same user's OTHER platform and a DIFFERENT user are untouched.
    expect(await getPfmLinkedAccount("u1", "TIKTOK")).toBe("pfm-tt-1");
    expect(await getPfmLinkedAccount("u2", "INSTAGRAM")).toBe("pfm-ig-2");
  });

  it("FAILS OPEN — a Redis error never throws (the marker just lives out its TTL)", async () => {
    await recordPfmLinkedAccount("u1", "INSTAGRAM", "pfm-sa-1");
    failMode = "throw";
    await expect(
      clearPfmLinkedAccount("u1", "INSTAGRAM"),
    ).resolves.toBeUndefined();
  });
});

describe("setPfmPendingAttach resets the stale just-linked marker at connect-start (S4 Finding 1)", () => {
  it("clears a STALE marker left by a PRIOR connect so the callback can't scope the WRONG account", async () => {
    // A multi-account creator: account A's marker lingers within the 15-min TTL
    // (a prior connect whose callback never consumed it, or a background
    // social.account.updated for A). Starting a NEW connect for the same
    // user+platform (setPfmPendingAttach) must wipe it, so B's callback can only
    // read a marker armed by B's OWN webhook — never scope its reconcile to A.
    await recordPfmLinkedAccount("u1", "INSTAGRAM", "pfm-account-A");
    expect(await getPfmLinkedAccount("u1", "INSTAGRAM")).toBe("pfm-account-A");

    // New connect starts (into a campaign).
    await setPfmPendingAttach("u1", "INSTAGRAM", "camp-B");

    // The stale A marker is gone; the pending-attach intent for the new connect
    // is set.
    expect(await getPfmLinkedAccount("u1", "INSTAGRAM")).toBeNull();
    expect(await consumePfmPendingAttach("u1", "INSTAGRAM")).toBe("camp-B");
  });

  it("clears the stale marker EVEN for the /accounts flow (no campaign) — the marker is not campaign-scoped", async () => {
    await recordPfmLinkedAccount("u1", "TIKTOK", "pfm-account-A");
    // /accounts connect: campaignId null → no pending-attach written, but the
    // stale linked marker must STILL be reset.
    await setPfmPendingAttach("u1", "TIKTOK", null);
    expect(await getPfmLinkedAccount("u1", "TIKTOK")).toBeNull();
    // …and no campaign attach intent was recorded.
    expect(await consumePfmPendingAttach("u1", "TIKTOK")).toBeNull();
  });

  it("does NOT wipe the CURRENT connect's marker — a webhook that records AFTER connect-start survives", async () => {
    // Real-flow order: connect-start (setPfmPendingAttach, clears) → THEN this
    // connect's webhook records the just-linked account. That fresh marker must
    // survive for the callback to read (the S4 primary path).
    await setPfmPendingAttach("u1", "INSTAGRAM", "camp-B");
    await recordPfmLinkedAccount("u1", "INSTAGRAM", "pfm-account-B");
    expect(await getPfmLinkedAccount("u1", "INSTAGRAM")).toBe("pfm-account-B");
  });
});
