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
  recordPfmLinkedAccount,
  getPfmLinkedAccount,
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
    await setPfmPendingAttach("u1", "INSTAGRAM", "camp-1");
    await recordPfmLinkedAccount("u1", "INSTAGRAM", "pfm-sa-1");
    expect(await getPfmLinkedAccount("u1", "INSTAGRAM")).toBe("pfm-sa-1");
    // The linked marker read must not consume the attach intent…
    expect(await consumePfmPendingAttach("u1", "INSTAGRAM")).toBe("camp-1");
    // …and consuming the attach intent must not remove the linked marker.
    expect(await getPfmLinkedAccount("u1", "INSTAGRAM")).toBe("pfm-sa-1");
  });
});
