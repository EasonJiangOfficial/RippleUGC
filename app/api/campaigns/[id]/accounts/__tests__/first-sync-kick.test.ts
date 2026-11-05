/**
 * POST /api/campaigns/[id]/accounts — a student's attach starts the account's
 * first read (owner 2026-11-05: "If users attach new accounts ... and it's not
 * already scraped, then you need to scrape it"). The decision (never read ->
 * read, has data -> nothing) is lib/sync/first-sync-on-attach.ts's, tested
 * there; here: it fires once after a bind, and never on a refusal.
 *
 * Harness lifted from tracking-only-bind.test.ts in this directory.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const mocks = vi.hoisted(() => ({
  requireSession: vi.fn(),
  kick: vi.fn(),
  match: vi.fn(),
  prisma: {
    campaign: { findFirst: vi.fn(), findUnique: vi.fn(), findMany: vi.fn() },
    connectedAccount: { findFirst: vi.fn(), findUnique: vi.fn(), update: vi.fn() },
  },
}));

vi.mock("@/lib/session", () => ({ requireSession: () => mocks.requireSession() }));
vi.mock("@/lib/prisma", () => ({ prisma: mocks.prisma }));
vi.mock("@/lib/sync/first-sync-on-attach", () => ({
  kickFirstSyncOnAttach: (...a: unknown[]) => mocks.kick(...a),
}));
vi.mock("@/lib/matching/trigger", () => ({
  triggerMatchIfCampaignCrossPlatform: (...a: unknown[]) => mocks.match(...a),
}));
vi.mock("@/lib/brand-inspiration", () => ({
  reconcileBrandInspiration: vi.fn().mockResolvedValue({ ok: true }),
  reconcileGroupInspiration: vi.fn().mockResolvedValue({ ok: true }),
  syncBrandInspirationForCreator: vi.fn().mockResolvedValue({ ok: true }),
  syncGroupInspirationForCreator: vi.fn().mockResolvedValue({ ok: true }),
}));

import { POST } from "@/app/api/campaigns/[id]/accounts/route";

const CAMPAIGN = "camp-1";
const row = (over: Record<string, unknown> = {}) => ({
  id: "acct-1",
  userId: "student-1",
  platform: "INSTAGRAM",
  provider: "PUBLIC_HANDLE",
  username: "maya",
  accessToken: "",
  campaignId: null,
  disconnectedAt: null,
  ...over,
});

async function attach(accountId = "acct-1") {
  return POST(
    new NextRequest(`http://test/api/campaigns/${CAMPAIGN}/accounts`, {
      method: "POST",
      body: JSON.stringify({ accountId }),
    }),
    { params: Promise.resolve({ id: CAMPAIGN }) },
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.match.mockResolvedValue(undefined);
  mocks.requireSession.mockResolvedValue({ userId: "student-1", error: null });
  mocks.prisma.campaign.findFirst.mockResolvedValue({ id: CAMPAIGN, userId: "student-1", brandId: null, masterCampaignId: null });
  mocks.prisma.campaign.findMany.mockResolvedValue([]);
  mocks.prisma.connectedAccount.findFirst.mockResolvedValue(row());
  mocks.prisma.connectedAccount.update.mockImplementation(async ({ where }: { where: { id: string } }) => ({
    id: where.id,
    platform: "INSTAGRAM",
    username: "maya",
    campaignId: CAMPAIGN,
  }));
});

describe("student attach -> first read", () => {
  it("a tracking-only account: fires once, after the bind", async () => {
    expect((await attach()).status).toBe(200);
    expect(mocks.kick).toHaveBeenCalledTimes(1);
    expect(mocks.kick).toHaveBeenCalledWith("acct-1", "student-attach");
    expect(mocks.prisma.connectedAccount.update.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.kick.mock.invocationCallOrder[0],
    );
  });

  it("a login account: fires once too (the helper decides whether it has data)", async () => {
    mocks.prisma.connectedAccount.findFirst.mockResolvedValue(
      row({ id: "acct-login", provider: "POST_FOR_ME", accessToken: "ciphertext" }),
    );
    expect((await attach("acct-login")).status).toBe(200);
    expect(mocks.kick).toHaveBeenCalledWith("acct-login", "student-attach");
  });

  it("is scheduled right after the write: a throw in a later step cannot skip it", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    mocks.match.mockRejectedValueOnce(new Error("match trigger down"));
    expect((await attach()).status).toBe(500);
    expect(mocks.kick).toHaveBeenCalledWith("acct-1", "student-attach");
    expect(mocks.kick.mock.invocationCallOrder[0]).toBeLessThan(mocks.match.mock.invocationCallOrder[0]);
  });

  it("a refused attach (403 brand deal, 404 not theirs) fires nothing", async () => {
    mocks.prisma.campaign.findFirst.mockResolvedValueOnce({
      id: CAMPAIGN, userId: "student-1", brandId: "brand-1", brand: { orgType: "BRAND" }, masterCampaignId: "m",
    });
    expect((await attach()).status).toBe(403);
    mocks.prisma.connectedAccount.findFirst.mockResolvedValueOnce(null);
    expect((await attach()).status).toBe(404);
    expect(mocks.kick).not.toHaveBeenCalled();
  });
});
