/**
 * joinBrandCampaign — dual-account F2 capability gate.
 *
 * The ONE shared attach helper (invite-code connect, open-join, admin
 * link-creators) must accept a dual-account creator (enabled BRAND) and reject a
 * non-enabled BRAND and a dedicated VA with NOT_CREATOR. A capable caller gets
 * PAST the gate (proven here by reaching the master lookup → MASTER_NOT_FOUND
 * when we stub the master as missing).
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const userFindUniqueMock = vi.fn();
const campaignFindFirstMock = vi.fn();

vi.mock("@/lib/prisma", () => ({
  prisma: {
    user: { findUnique: (a: unknown) => userFindUniqueMock(a) },
    campaign: { findFirst: (a: unknown) => campaignFindFirstMock(a) },
  },
}));

vi.mock("@/lib/plan", () => ({ canCreateCampaign: vi.fn(async () => ({ allowed: true })) }));
vi.mock("@/lib/brand-inspiration", () => ({
  autoAddBrandCreatorsAsInspirationSources: vi.fn(async () => undefined),
  syncGroupInspirationForCreator: vi.fn(async () => undefined),
}));
vi.mock("@/lib/campaign/niche-stamp", () => ({
  stampCreatorNicheFromCampaign: vi.fn(async () => undefined),
}));

import { joinBrandCampaign } from "@/lib/campaign/join-campaign";

beforeEach(() => {
  vi.clearAllMocks();
  // Master missing → a CAPABLE caller returns MASTER_NOT_FOUND (proves it passed
  // the capability gate). A non-capable caller returns NOT_CREATOR earlier.
  campaignFindFirstMock.mockResolvedValue(null);
});

async function join(user: { role: string; isCreatorEnabled?: boolean }) {
  userFindUniqueMock.mockResolvedValue(user);
  return joinBrandCampaign({ creatorId: "u-1", masterCampaignId: "m-1" });
}

describe("joinBrandCampaign — capability gate (F2)", () => {
  it("a classic CREATOR passes the gate (control)", async () => {
    const r = await join({ role: "CREATOR", isCreatorEnabled: false });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.code).toBe("MASTER_NOT_FOUND");
  });

  it("an ENABLED brand owner passes the gate", async () => {
    const r = await join({ role: "BRAND", isCreatorEnabled: true });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.code).toBe("MASTER_NOT_FOUND");
  });

  it("a NON-enabled brand owner is rejected NOT_CREATOR", async () => {
    const r = await join({ role: "BRAND", isCreatorEnabled: false });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.code).toBe("NOT_CREATOR");
    // Rejected before the master is ever looked up.
    expect(campaignFindFirstMock).not.toHaveBeenCalled();
  });

  it("a dedicated VA account is rejected NOT_CREATOR (gains nothing)", async () => {
    const r = await join({ role: "VA", isCreatorEnabled: true });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.code).toBe("NOT_CREATOR");
    expect(campaignFindFirstMock).not.toHaveBeenCalled();
  });
});
