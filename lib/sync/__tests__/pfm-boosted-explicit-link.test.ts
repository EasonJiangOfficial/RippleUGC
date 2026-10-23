import { beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({ link: vi.fn(), native: vi.fn() }));
vi.mock("@/lib/prisma", () => ({ prisma: {
  analyticsAccountLink: { findUnique: db.link },
  connectedAccount: { findMany: db.native },
} }));
vi.mock("@/lib/providers", () => ({ syncPostsForAccount: vi.fn() }));

import { findPfmBoostedCounterpart } from "@/lib/sync/pfm-boosted-bridge";

const target = { id: "target", userId: "owner", platform: "INSTAGRAM", campaignId: "boosted" } as const;
const source = (patch: Record<string, unknown> = {}) => ({
  id: "source", userId: "owner", platform: "INSTAGRAM", platformUserId: "native",
  provider: "POST_FOR_ME", providerAccountId: "pfm_1", accessToken: "ciphertext",
  disconnectedAt: null, ...patch,
});
const link = (patch: Record<string, unknown> = {}) => ({
  targetAccountId: "target", sourceAccountId: "source", metricPlatform: "INSTAGRAM",
  revokedAt: null,
  updatedAt: new Date("2026-09-07T07:00:00Z"),
  targetAccount: { ...target, disconnectedAt: null, provider: "PARTNER", campaign: { id: "boosted", fulfilment: "BOOSTED", archivedAt: null } },
  sourceAccount: source(),
  ...patch,
});

beforeEach(() => { vi.clearAllMocks(); db.link.mockResolvedValue(null); db.native.mockResolvedValue([]); });

describe("explicit audited analytics identity", () => {
  it("uses the exact same-owner live credentialed source", async () => {
    db.link.mockResolvedValue(link());
    expect((await findPfmBoostedCounterpart(target, "different-native", "INSTAGRAM"))?.id).toBe("source");
    expect(db.native).not.toHaveBeenCalled();
  });

  it.each([
    ["cross tenant", { sourceAccount: source({ userId: "attacker" }) }],
    ["platform mismatch", { sourceAccount: source({ platform: "YOUTUBE" }) }],
    ["disconnected", { sourceAccount: source({ disconnectedAt: new Date() }) }],
    ["revoked", { revokedAt: new Date() }],
    ["stale target", { targetAccount: { ...link().targetAccount, campaign: { id: "boosted", fulfilment: "NORMAL", archivedAt: null } } }],
  ])("refuses %s links without falling through to native identity", async (_name, patch) => {
    db.link.mockResolvedValue(link(patch));
    db.native.mockResolvedValue([source()]);
    expect(await findPfmBoostedCounterpart(target, "native", "INSTAGRAM")).toBeNull();
    expect(db.native).not.toHaveBeenCalled();
  });

  it("requires Facebook capability on the Instagram target mapping", async () => {
    db.link.mockResolvedValue(link({
      metricPlatform: "FACEBOOK",
      sourceAccount: source({ platform: "FACEBOOK" }),
      targetAccount: { ...link().targetAccount, swelloAccountMapping: { facebookLinked: false } },
    }));
    expect(await findPfmBoostedCounterpart(target, null, "FACEBOOK")).toBeNull();
  });

  it("keeps unlinked targets on the exact native fallback independently", async () => {
    db.native.mockResolvedValue([source()]);
    expect((await findPfmBoostedCounterpart(target, "native", "INSTAGRAM"))?.id).toBe("source");
  });

  it("routes linked and unlinked accounts independently in one mixed pass", async () => {
    db.link.mockResolvedValueOnce(link()).mockResolvedValueOnce(null);
    db.native.mockResolvedValueOnce([source({ id: "native-source" })]);
    expect((await findPfmBoostedCounterpart(target, "wrong", "INSTAGRAM"))?.id).toBe("source");
    expect((await findPfmBoostedCounterpart({ ...target, id: "unlinked" }, "native", "INSTAGRAM"))?.id).toBe("native-source");
  });
});
