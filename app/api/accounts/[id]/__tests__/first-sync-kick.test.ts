/**
 * PATCH /api/accounts/[id] — putting an account on a deal starts its first
 * read (owner 2026-11-05: "If users attach new accounts ... and it's not
 * already scraped, then you need to scrape it"). The decision is
 * lib/sync/first-sync-on-attach.ts's, tested there; here: it fires once after a
 * bind, never on a detach, a username-only edit or a refusal.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const m = vi.hoisted(() => ({
  findFirst: vi.fn(),
  update: vi.fn(),
  campaignFindFirst: vi.fn(),
  kick: vi.fn(),
  match: vi.fn(),
}));
vi.mock("@/lib/session", () => ({ requireSession: async () => ({ userId: "student", error: null }) }));
vi.mock("@/lib/prisma", () => ({
  prisma: {
    connectedAccount: { findFirst: (...a: unknown[]) => m.findFirst(...a), update: (...a: unknown[]) => m.update(...a) },
    campaign: { findFirst: (...a: unknown[]) => m.campaignFindFirst(...a), findMany: vi.fn(async () => []) },
  },
}));
vi.mock("@/lib/sync/first-sync-on-attach", () => ({ kickFirstSyncOnAttach: (...a: unknown[]) => m.kick(...a) }));
vi.mock("@/lib/matching/trigger", () => ({ triggerMatchIfCampaignCrossPlatform: (...a: unknown[]) => m.match(...a) }));
vi.mock("@/lib/brand-inspiration", () => ({ removeCreatorFromBrandInspiration: vi.fn() }));
vi.mock("@/lib/providers/post-for-me", () => ({ disconnectSocialAccount: vi.fn() }));
vi.mock("@/lib/redis-pubsub", () => ({ publishPostEvent: vi.fn() }));

import { PATCH } from "@/app/api/accounts/[id]/route";

const patch = (body: unknown) =>
  PATCH(
    new NextRequest("http://localhost/api/accounts/acc-1", { method: "PATCH", body: JSON.stringify(body) }),
    { params: Promise.resolve({ id: "acc-1" }) },
  );

beforeEach(() => {
  vi.clearAllMocks();
  m.match.mockResolvedValue(undefined);
  m.findFirst.mockResolvedValue({
    id: "acc-1", userId: "student", platform: "TIKTOK", provider: "POST_FOR_ME", username: "maya", campaignId: null, accessToken: "x",
  });
  m.campaignFindFirst.mockResolvedValue({ id: "deal-1", userId: "student", brandId: null, brand: null });
  m.update.mockImplementation(async ({ data }: { data: { campaignId?: string | null } }) => ({
    id: "acc-1", username: "maya", campaignId: data.campaignId ?? null, campaign: null,
  }));
});

describe("PATCH /api/accounts/[id] -> first read", () => {
  it("onto a deal: fires once, after the write", async () => {
    expect((await patch({ campaignId: "deal-1" })).status).toBe(200);
    expect(m.kick).toHaveBeenCalledTimes(1);
    expect(m.kick).toHaveBeenCalledWith("acc-1", "student-account-edit");
    expect(m.update.mock.invocationCallOrder[0]).toBeLessThan(m.kick.mock.invocationCallOrder[0]);
  });

  it("is scheduled before the match trigger: a throw there cannot skip it", async () => {
    m.match.mockRejectedValueOnce(new Error("match trigger down"));
    await expect(patch({ campaignId: "deal-1" })).rejects.toThrow("match trigger down");
    expect(m.kick).toHaveBeenCalledWith("acc-1", "student-account-edit");
  });

  it("a detach, a username-only edit and a refused bind fire nothing", async () => {
    expect((await patch({ campaignId: null })).status).toBe(200);
    expect((await patch({ username: "maya.tt" })).status).toBe(200);
    m.campaignFindFirst.mockResolvedValueOnce(null);
    expect((await patch({ campaignId: "not-theirs" })).status).toBe(404);
    expect(m.kick).not.toHaveBeenCalled();
  });
});
