/**
 * PATCH /api/campaigns/[id] — a rename onto another live deal's name.
 *
 * Name uniqueness is the partial unique index Campaign_userId_name_active_key
 * (prisma/schema.prisma, model Campaign). Until 2026-10-28 the P2002 it raises
 * fell into the generic catch and the creator saw a 500 carrying Prisma's own
 * message. It is a 409 with the same sentence the coach's edit uses
 * (lib/org/member-deal-edit.ts).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const mocks = vi.hoisted(() => ({
  requireSession: vi.fn(),
  prisma: { campaign: { findFirst: vi.fn(), update: vi.fn() } },
  syncDrive: vi.fn(),
}));

vi.mock("@/lib/session", () => ({ requireSession: () => mocks.requireSession() }));
vi.mock("@/lib/community", () => ({ resolveActingUserId: vi.fn() }));
vi.mock("@/lib/prisma", () => ({ prisma: mocks.prisma }));
vi.mock("@/lib/storage", () => ({ getPublicUrl: (k: string) => `https://public/${k}` }));
vi.mock("@/lib/campaign-delete", () => ({
  dissolveCampaign: vi.fn(),
  CampaignDeleteBlockedError: class extends Error {},
}));
vi.mock("@/lib/drive/custom-times", () => ({
  syncDriveCustomTimesForCampaigns: (...a: unknown[]) => mocks.syncDrive(...a),
}));

import { PATCH } from "@/app/api/campaigns/[id]/route";

function patch(body: unknown) {
  return PATCH(
    new NextRequest("http://localhost/api/campaigns/camp-1", {
      method: "PATCH",
      body: JSON.stringify(body),
      headers: { "Content-Type": "application/json" },
    }),
    { params: Promise.resolve({ id: "camp-1" }) },
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.requireSession.mockResolvedValue({ userId: "user-1", error: null });
  mocks.prisma.campaign.findFirst.mockResolvedValue({
    id: "camp-1",
    userId: "user-1",
    brandId: null,
    name: "Spring",
    isMaster: false,
    brand: null,
  });
});

describe("PATCH /api/campaigns/[id] — duplicate name", () => {
  it("a P2002 on the rename is a 409 with the UGC deal sentence, not a 500", async () => {
    mocks.prisma.campaign.update.mockRejectedValue(
      Object.assign(new Error("Unique constraint failed on the fields: (`userId`,`name`)"), {
        code: "P2002",
        meta: { target: ["userId", "name"] },
      }),
    );
    const res = await patch({ name: "Summer" });
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: "A UGC deal with this name already exists" });
  });

  it("any other write failure is still a 500", async () => {
    mocks.prisma.campaign.update.mockRejectedValue(new Error("connection reset"));
    const res = await patch({ name: "Summer" });
    expect(res.status).toBe(500);
  });
});
