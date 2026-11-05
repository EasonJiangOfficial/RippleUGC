/**
 * PR-B — account matching + freshness-guard tests for
 * lib/scrape/pfm-preferred.ts, isolated from the refreshPublicCreator
 * wiring (see refresh-public-creator-pfm-preferred.test.ts for the
 * end-to-end wiring coverage).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const connectedAccountFindFirst = vi.hoisted(() => vi.fn());
const platformPostFindFirst = vi.hoisted(() => vi.fn());

vi.mock("@/lib/prisma", () => ({
  prisma: {
    connectedAccount: { findFirst: connectedAccountFindFirst },
    platformPost: { findFirst: platformPostFindFirst },
  },
}));

let mod: typeof import("@/lib/scrape/pfm-preferred");

beforeEach(async () => {
  vi.clearAllMocks();
  mod = await import("@/lib/scrape/pfm-preferred");
});

describe("findConnectedPfmAccount", () => {
  it("returns null immediately for an unsupported platform (FACEBOOK)", async () => {
    const result = await mod.findConnectedPfmAccount(
      { id: "c1", platform: "FACEBOOK" as never, username: "brand" },
      new Set(),
    );
    expect(result).toBeNull();
    expect(connectedAccountFindFirst).not.toHaveBeenCalled();
  });

  it("matches Instagram by case-insensitive username", async () => {
    connectedAccountFindFirst.mockResolvedValueOnce({
      id: "ca1",
      username: "RealHandle",
      platform: "INSTAGRAM",
      provider: "POST_FOR_ME",
    });
    const result = await mod.findConnectedPfmAccount(
      { id: "c1", platform: "INSTAGRAM", username: "realhandle" },
      new Set(),
    );
    expect(result?.id).toBe("ca1");
    expect(connectedAccountFindFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          platform: "INSTAGRAM",
          provider: "POST_FOR_ME",
          disconnectedAt: null,
        }),
      }),
    );
  });

  it("REJECTS a username match against a PFM spc_* fallback token", async () => {
    // TikTok accounts PFM couldn't resolve a real handle for are stamped
    // with a spc_* internal id as `username` — never a legitimate identity
    // signal, even if it happened to string-match (vanishingly unlikely,
    // but must never silently succeed).
    connectedAccountFindFirst.mockResolvedValueOnce({
      id: "ca-fallback",
      username: "spc_abc123",
      platform: "TIKTOK",
      provider: "POST_FOR_ME",
    });
    const result = await mod.findConnectedPfmAccount(
      { id: "c1", platform: "TIKTOK", username: "spc_abc123" },
      new Set(),
    );
    expect(result).toBeNull();
  });

  // 2026-11-04: the shared PFM-id SHAPE predicate, not a bare spc_ prefix.
  it("ACCEPTS a username match on a real handle that merely starts with spc_", async () => {
    connectedAccountFindFirst.mockResolvedValueOnce({
      id: "ca-real",
      username: "spc_studio",
      platform: "TIKTOK",
      provider: "POST_FOR_ME",
    });
    const result = await mod.findConnectedPfmAccount(
      { id: "c1", platform: "TIKTOK", username: "spc_studio" },
      new Set(),
    );
    expect(result).toMatchObject({ id: "ca-real" });
  });

  it("REJECTS a username match against a PFM sa_* fallback token too", async () => {
    connectedAccountFindFirst.mockResolvedValueOnce({
      id: "ca-sa",
      username: "sa_1AbCdEfGhIjKl",
      platform: "INSTAGRAM",
      provider: "POST_FOR_ME",
    });
    const result = await mod.findConnectedPfmAccount(
      { id: "c1", platform: "INSTAGRAM", username: "sa_1AbCdEfGhIjKl" },
      new Set(),
    );
    expect(result).toBeNull();
  });

  it("TikTok: falls back to video-id overlap when username match fails (spc_* fallback account)", async () => {
    connectedAccountFindFirst.mockResolvedValueOnce(null); // no username match
    platformPostFindFirst.mockResolvedValueOnce({
      id: "pp1",
      connectedAccount: {
        id: "ca-tiktok",
        username: "spc_zzz",
        platform: "TIKTOK",
        provider: "POST_FOR_ME",
      },
    });
    const known = new Set(["7123456789012345678"]);
    const result = await mod.findConnectedPfmAccount(
      { id: "c1", platform: "TIKTOK", username: "unrelated-handle" },
      known,
    );
    expect(result?.id).toBe("ca-tiktok");
    expect(platformPostFindFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          platform: "TIKTOK",
          platformPostId: { in: ["7123456789012345678"] },
        }),
      }),
    );
  });

  it("does not attempt video-id overlap when there are no known ids yet (cold start)", async () => {
    connectedAccountFindFirst.mockResolvedValueOnce(null);
    const result = await mod.findConnectedPfmAccount(
      { id: "c1", platform: "TIKTOK", username: "brand-new" },
      new Set(),
    );
    expect(result).toBeNull();
    expect(platformPostFindFirst).not.toHaveBeenCalled();
  });

  it("does NOT attempt video-id overlap for Instagram (id spaces never overlap)", async () => {
    connectedAccountFindFirst.mockResolvedValueOnce(null);
    const known = new Set(["17900000000000000"]); // looks like an IG Graph id
    const result = await mod.findConnectedPfmAccount(
      { id: "c1", platform: "INSTAGRAM", username: "someuser" },
      known,
    );
    expect(result).toBeNull();
    expect(platformPostFindFirst).not.toHaveBeenCalled();
  });

  it("returns null when neither username nor video-id overlap match anything", async () => {
    connectedAccountFindFirst.mockResolvedValueOnce(null);
    platformPostFindFirst.mockResolvedValueOnce(null);
    const result = await mod.findConnectedPfmAccount(
      { id: "c1", platform: "YOUTUBE", username: "channel" },
      new Set(["abc12345678"]),
    );
    expect(result).toBeNull();
  });
});

describe("isPlatformPostSyncFresh", () => {
  it("returns false when there is no synced PlatformPost row at all (empty)", async () => {
    platformPostFindFirst.mockResolvedValueOnce(null);
    const fresh = await mod.isPlatformPostSyncFresh("ca1", "INSTAGRAM");
    expect(fresh).toBe(false);
  });

  it("returns false when the freshest row has no viewsSyncedAt watermark", async () => {
    platformPostFindFirst.mockResolvedValueOnce({ viewsSyncedAt: null });
    const fresh = await mod.isPlatformPostSyncFresh("ca1", "INSTAGRAM");
    expect(fresh).toBe(false);
  });

  it("returns true when synced within the staleness window", async () => {
    const now = new Date("2026-07-13T12:00:00Z");
    platformPostFindFirst.mockResolvedValueOnce({
      viewsSyncedAt: new Date("2026-07-13T08:00:00Z"), // 4h ago
    });
    const fresh = await mod.isPlatformPostSyncFresh("ca1", "INSTAGRAM", now);
    expect(fresh).toBe(true);
  });

  it("returns false when synced OLDER than the staleness window (>6h)", async () => {
    const now = new Date("2026-07-13T12:00:00Z");
    platformPostFindFirst.mockResolvedValueOnce({
      viewsSyncedAt: new Date("2026-07-13T05:00:00Z"), // 7h ago
    });
    const fresh = await mod.isPlatformPostSyncFresh("ca1", "INSTAGRAM", now);
    expect(fresh).toBe(false);
  });

  it("boundary: exactly at the staleness threshold counts as fresh (<=)", async () => {
    const now = new Date("2026-07-13T12:00:00Z");
    platformPostFindFirst.mockResolvedValueOnce({
      viewsSyncedAt: new Date("2026-07-13T06:00:00Z"), // exactly 6h ago
    });
    const fresh = await mod.isPlatformPostSyncFresh("ca1", "INSTAGRAM", now);
    expect(fresh).toBe(true);
  });
});
