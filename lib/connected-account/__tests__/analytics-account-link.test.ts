import { beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({ target: vi.fn(), source: vi.fn(), upsert: vi.fn(), updateMany: vi.fn(), findMany: vi.fn() }));
vi.mock("@/lib/prisma", () => ({ prisma: { analyticsAccountLink: { updateMany: db.updateMany, findMany: db.findMany }, $transaction: (fn: (tx: unknown) => unknown) => fn({
  $queryRaw: vi.fn().mockResolvedValue([{ id: "locked" }]),
  connectedAccount: { findUnique: vi.fn((args: { where: { id: string } }) => args.where.id === "target" ? db.target() : db.source()) },
  analyticsAccountLink: { upsert: db.upsert },
}) } }));
import { listAnalyticsAccountLinks, revokeAnalyticsAccountLink, verifyAnalyticsAccountLink } from "@/lib/connected-account/analytics-account-link";

const target = (patch: Record<string, unknown> = {}) => ({ id: "target", userId: "owner", platform: "INSTAGRAM", provider: "PARTNER", disconnectedAt: null, campaignId: "campaign", campaign: { fulfilment: "BOOSTED", archivedAt: null }, swelloAccountMapping: { facebookLinked: true }, ...patch });
const source = (patch: Record<string, unknown> = {}) => ({ id: "source", userId: "owner", platform: "INSTAGRAM", provider: "POST_FOR_ME", disconnectedAt: null, accessToken: "ciphertext", providerAccountId: "pfm", ...patch });

beforeEach(() => { vi.clearAllMocks(); db.target.mockResolvedValue(target()); db.source.mockResolvedValue(source()); db.upsert.mockResolvedValue({ id: "link" }); });

describe("admin analytics identity verification", () => {
  it("writes the exact source and admin verifier", async () => {
    await verifyAnalyticsAccountLink({ targetAccountId: "target", sourceAccountId: "source", metricPlatform: "INSTAGRAM", adminUserId: "admin" });
    expect(db.upsert).toHaveBeenCalledWith(expect.objectContaining({ create: expect.objectContaining({ targetAccountId: "target", sourceAccountId: "source", verifiedByUserId: "admin" }) }));
  });
  it("refuses a cross-tenant source", async () => {
    db.source.mockResolvedValue(source({ userId: "other" }));
    await expect(verifyAnalyticsAccountLink({ targetAccountId: "target", sourceAccountId: "source", metricPlatform: "INSTAGRAM", adminUserId: "admin" })).rejects.toMatchObject({ reason: "OWNER_MISMATCH" });
    expect(db.upsert).not.toHaveBeenCalled();
  });
  it("refuses platform mismatch", async () => {
    db.source.mockResolvedValue(source({ platform: "YOUTUBE" }));
    await expect(verifyAnalyticsAccountLink({ targetAccountId: "target", sourceAccountId: "source", metricPlatform: "INSTAGRAM", adminUserId: "admin" })).rejects.toMatchObject({ reason: "PLATFORM_MISMATCH" });
  });
  it("refuses a source without a live credential", async () => {
    db.source.mockResolvedValue(source({ accessToken: "" }));
    await expect(verifyAnalyticsAccountLink({ targetAccountId: "target", sourceAccountId: "source", metricPlatform: "INSTAGRAM", adminUserId: "admin" })).rejects.toMatchObject({ reason: "SOURCE_UNAVAILABLE" });
  });
  it("refuses Facebook unless the target mapping confirms capability", async () => {
    db.target.mockResolvedValue(target({ swelloAccountMapping: { facebookLinked: false } }));
    db.source.mockResolvedValue(source({ platform: "FACEBOOK" }));
    await expect(verifyAnalyticsAccountLink({ targetAccountId: "target", sourceAccountId: "source", metricPlatform: "FACEBOOK", adminUserId: "admin" })).rejects.toMatchObject({ reason: "FACEBOOK_NOT_LINKED" });
  });
  it("attributes revocation separately without rewriting the verifier", async () => {
    await revokeAnalyticsAccountLink({ targetAccountId: "target", metricPlatform: "INSTAGRAM", adminUserId: "revoker" });
    expect(db.updateMany).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ revokedByUserId: "revoker" }) }));
    expect(db.updateMany.mock.calls[0][0].data).not.toHaveProperty("verifiedByUserId");
  });
});

describe("admin analytics identity listing", () => {
  const row = (patch: Record<string, unknown> = {}) => ({
    id: "link", targetAccountId: "target", sourceAccountId: "source", metricPlatform: "INSTAGRAM", revokedAt: null,
    sourceAccount: source(), targetAccount: target(), verifier: { id: "admin", email: "admin@example.com" }, ...patch,
  });
  it.each([
    ["cross-owner", { sourceAccount: source({ userId: "other" }) }],
    ["non-partner target", { targetAccount: target({ provider: "META_DIRECT" }) }],
  ])("marks %s rows invalid for the admin UI", async (_name, patch) => {
    db.findMany.mockResolvedValue([row(patch)]);
    expect(await listAnalyticsAccountLinks(["target"])).toEqual([expect.objectContaining({ valid: false, invalidReason: "STALE" })]);
  });
});
