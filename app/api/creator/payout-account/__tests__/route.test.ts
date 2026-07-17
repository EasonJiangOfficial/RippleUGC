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

async function loadGet(enabled: boolean) {
  vi.resetModules();
  mockGetStripeConnectEnabled.mockResolvedValue(enabled);
  const mod = await import("../route");
  return mod.GET;
}

describe("GET /api/creator/payout-account", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockGetStripeConnectEnabled.mockResolvedValue(true);
    mockRequireSession.mockResolvedValue({ userId: "user_1", error: null });
    mockUserFindUnique.mockResolvedValue({ role: "CREATOR" });
  });

  it("returns 404 with the flag off", async () => {
    const GET = await loadGet(false);

    const res = await GET(new NextRequest("https://app.example.com/api/creator/payout-account"));

    expect(res.status).toBe(404);
    expect(mockRequireSession).not.toHaveBeenCalled();
  });

  it("returns NOT_STARTED when the creator has no payout account row", async () => {
    const GET = await loadGet(true);
    mockPayoutFindUnique.mockResolvedValueOnce(null);

    const res = await GET(new NextRequest("https://app.example.com/api/creator/payout-account"));
    const json = await res.json();

    expect(res.status).toBe(200);
    expect(json.status).toBe("NOT_STARTED");
    expect(mockAccountRetrieve).not.toHaveBeenCalled();
  });

  it("derives and returns READY from the live Stripe account state", async () => {
    const GET = await loadGet(true);
    mockPayoutFindUnique.mockResolvedValueOnce({ stripeAccountId: "acct_ready" });
    mockAccountRetrieve.mockResolvedValue({
      id: "acct_ready",
      country: "US",
      payouts_enabled: true,
      details_submitted: true,
      capabilities: { transfers: "active" },
      requirements: { currently_due: [], past_due: [] },
      external_accounts: { data: [{ last4: "6789" }] },
      settings: { payouts: { schedule: { interval: "daily" } } },
    });
    mockPayoutUpdate.mockResolvedValue({
      status: "READY",
      payoutsEnabled: true,
      transfersActive: true,
      detailsSubmitted: true,
      disabledReason: null,
      requirementsCurrentlyDue: [],
      requirementsPastDue: [],
      externalAccountLast4: "6789",
      payoutScheduleJson: { interval: "daily" },
      lastSyncedEventAt: null,
    });

    const res = await GET(new NextRequest("https://app.example.com/api/creator/payout-account"));
    const json = await res.json();

    expect(res.status).toBe(200);
    expect(json.status).toBe("READY");
    expect(mockAccountRetrieve).toHaveBeenCalledWith("acct_ready");
    expect(mockPayoutUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          payoutsEnabled: true,
          transfersActive: true,
          status: "READY",
          externalAccountLast4: "6789",
        }),
      }),
    );
  });
});
