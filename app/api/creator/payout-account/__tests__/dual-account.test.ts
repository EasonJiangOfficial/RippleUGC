/**
 * GET /api/creator/payout-account — dual-account F2 capability matrix.
 *
 * A dual-account creator (enabled BRAND / community leader) may manage THEIR OWN
 * creator payout identity; a non-enabled BRAND and a dedicated VA stay 403. The
 * account is keyed on the SESSION user's own id, and the F1 pay-cycle guard
 * prevents any creatorId === brandId payout from ever existing, so opening this
 * to a dual-account creator does not enable self-payout.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const mockRequireSession = vi.fn();
const mockUserFindUnique = vi.fn();
const mockPayoutFindUnique = vi.fn();
const mockPayoutUpdate = vi.fn();
const mockAccountRetrieve = vi.fn();
const mockGetStripeConnectEnabled = vi.hoisted(() =>
  vi.fn(async () => true),
);

vi.mock("@/lib/site-settings", () => ({
  getStripeConnectEnabled: mockGetStripeConnectEnabled,
  getSiteSettings: vi.fn(),
  invalidateSettingsCache: vi.fn(),
}));

vi.mock("@/lib/session", () => ({
  requireSession: () => mockRequireSession(),
}));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    user: { findUnique: (...args: unknown[]) => mockUserFindUnique(...args) },
    connectedPayoutAccount: {
      findUnique: (...args: unknown[]) => mockPayoutFindUnique(...args),
      update: (...args: unknown[]) => mockPayoutUpdate(...args),
    },
  },
}));

vi.mock("@/lib/stripe", () => ({
  getStripe: () => ({
    accounts: { retrieve: (...args: unknown[]) => mockAccountRetrieve(...args) },
  }),
}));

async function loadGet() {
  vi.resetModules();
  mockGetStripeConnectEnabled.mockResolvedValue(true);
  const mod = await import("../route");
  return mod.GET;
}

function req() {
  return new NextRequest("https://app.example.com/api/creator/payout-account");
}

beforeEach(() => {
  vi.clearAllMocks();
  mockRequireSession.mockResolvedValue({ userId: "user_1", error: null });
  // No payout account row yet → a CAPABLE caller gets NOT_STARTED (200).
  mockPayoutFindUnique.mockResolvedValue(null);
});

describe("GET /api/creator/payout-account — capability matrix (F2)", () => {
  it("a classic CREATOR passes (control)", async () => {
    mockUserFindUnique.mockResolvedValue({ role: "CREATOR", isCreatorEnabled: false });
    const GET = await loadGet();
    const res = await GET(req());
    const json = await res.json();
    expect(res.status).toBe(200);
    expect(json.status).toBe("NOT_STARTED");
  });

  it("an ENABLED brand owner (dual-account) passes", async () => {
    mockUserFindUnique.mockResolvedValue({ role: "BRAND", isCreatorEnabled: true });
    const GET = await loadGet();
    const res = await GET(req());
    const json = await res.json();
    expect(res.status).toBe(200);
    expect(json.status).toBe("NOT_STARTED");
  });

  it("a NON-enabled brand owner is 403'd and never touches Stripe", async () => {
    mockUserFindUnique.mockResolvedValue({ role: "BRAND", isCreatorEnabled: false });
    const GET = await loadGet();
    const res = await GET(req());
    expect(res.status).toBe(403);
    expect(mockPayoutFindUnique).not.toHaveBeenCalled();
    expect(mockAccountRetrieve).not.toHaveBeenCalled();
  });

  it("a dedicated VA account is 403'd (gains nothing)", async () => {
    mockUserFindUnique.mockResolvedValue({ role: "VA", isCreatorEnabled: true });
    const GET = await loadGet();
    const res = await GET(req());
    expect(res.status).toBe(403);
    expect(mockPayoutFindUnique).not.toHaveBeenCalled();
  });
});
