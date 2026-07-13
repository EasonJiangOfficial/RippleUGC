/**
 * GET /api/campaigns/joinable — dual-account F2 capability matrix.
 *
 * A dual-account creator (enabled BRAND / community leader) sees the joinable
 * picker; a non-enabled BRAND and a dedicated VA see an EMPTY list (not an
 * error — brands/communities simply don't join, so the tab is empty for them).
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const requireSessionMock = vi.fn();
const userFindUniqueMock = vi.fn();
const campaignFindManyMock = vi.fn();

vi.mock("@/lib/session", () => ({
  requireSession: () => requireSessionMock(),
}));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    user: { findUnique: (a: unknown) => userFindUniqueMock(a) },
    campaign: { findMany: (a: unknown) => campaignFindManyMock(a) },
  },
}));

vi.mock("@/lib/money", () => ({
  toNumOrNull: (v: unknown) => (v == null ? null : Number(v)),
}));

vi.mock("@/lib/storage", () => ({
  createSignedDownloadUrl: vi.fn(async (p: string) => `signed://${p}`),
}));

import { GET } from "../route";

function openMaster() {
  return {
    id: "master-a",
    userId: "admin-1",
    brandId: null,
    isMaster: true,
    name: "Lift Off",
    description: null,
    color: "#111111",
    logo: null,
    paymentPerVideo: 50,
    basePayMinViews: 0,
    viewBonuses: null,
    cpmRate: null,
    cpmViewUnit: 1000,
    cpmCapViews: null,
    niche: null,
    brand: null,
  };
}

function wireFindMany() {
  campaignFindManyMock.mockImplementation((args: { where?: Record<string, unknown> }) => {
    if (args?.where && "isJoinable" in args.where) return Promise.resolve([openMaster()]);
    return Promise.resolve([]);
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  requireSessionMock.mockResolvedValue({ userId: "u-1", error: null });
  wireFindMany();
});

describe("GET /api/campaigns/joinable — capability matrix (F2)", () => {
  it("a classic CREATOR sees the picker (control)", async () => {
    userFindUniqueMock.mockResolvedValue({ role: "CREATOR", isCreatorEnabled: false });
    const json = await (await GET()).json();
    expect(json.campaigns).toHaveLength(1);
  });

  it("an ENABLED brand owner (dual-account) sees the picker", async () => {
    userFindUniqueMock.mockResolvedValue({ role: "BRAND", isCreatorEnabled: true });
    const json = await (await GET()).json();
    expect(json.campaigns).toHaveLength(1);
    expect(json.campaigns[0].id).toBe("master-a");
  });

  it("a NON-enabled brand owner sees an EMPTY list (not an error)", async () => {
    userFindUniqueMock.mockResolvedValue({ role: "BRAND", isCreatorEnabled: false });
    const res = await GET();
    const json = await res.json();
    expect(res.status).toBe(200);
    expect(json.campaigns).toEqual([]);
    // Never ran the open-master scan.
    expect(campaignFindManyMock).not.toHaveBeenCalled();
  });

  it("a dedicated VA account sees an EMPTY list (gains nothing)", async () => {
    userFindUniqueMock.mockResolvedValue({ role: "VA", isCreatorEnabled: true });
    const json = await (await GET()).json();
    expect(json.campaigns).toEqual([]);
    expect(campaignFindManyMock).not.toHaveBeenCalled();
  });
});
