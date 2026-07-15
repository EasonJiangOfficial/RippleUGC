import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest, NextResponse } from "next/server";

const mockRequireSession = vi.fn();
const mockUserFindUnique = vi.fn();
const mockPayoutFindUnique = vi.fn();
const mockPayoutCreate = vi.fn();
const mockCreateExpressAccount = vi.fn();
const mockCreateAccountLink = vi.fn();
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
      create: (...args: unknown[]) => mockPayoutCreate(...args),
    },
  },
}));

vi.mock("@/lib/stripe/connect", () => ({
  createExpressAccount: (...args: unknown[]) => mockCreateExpressAccount(...args),
  createAccountLink: (...args: unknown[]) => mockCreateAccountLink(...args),
}));

function req(): NextRequest {
  return new NextRequest(
    "https://app.example.com/api/creator/payout-account/onboarding",
    { method: "POST" },
  );
}

async function loadPost(enabled: boolean) {
  vi.resetModules();
  mockGetStripeConnectEnabled.mockResolvedValue(enabled);
  const mod = await import("../route");
  return mod.POST;
}

describe("POST /api/creator/payout-account/onboarding", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockGetStripeConnectEnabled.mockResolvedValue(true);
    mockRequireSession.mockResolvedValue({ userId: "user_1", error: null });
    mockUserFindUnique.mockResolvedValue({
      email: "creator@example.com",
      role: "CREATOR",
    });
    mockPayoutCreate.mockResolvedValue({});
    mockCreateAccountLink.mockResolvedValue({ url: "https://connect.test/link" });
  });

  it("returns 404 with the flag off before auth or Stripe calls", async () => {
    const POST = await loadPost(false);

    const res = await POST(req());

    expect(res.status).toBe(404);
    expect(mockRequireSession).not.toHaveBeenCalled();
    expect(mockCreateExpressAccount).not.toHaveBeenCalled();
  });

  it("creates a connected account once and returns an onboarding link", async () => {
    const POST = await loadPost(true);
    mockPayoutFindUnique.mockResolvedValueOnce(null);
    mockCreateExpressAccount.mockResolvedValue({
      id: "acct_1",
      country: "US",
      payouts_enabled: false,
      details_submitted: false,
      capabilities: { transfers: "pending" },
      requirements: { currently_due: ["external_account"], past_due: [] },
    });

    const res = await POST(req());
    const json = await res.json();

    expect(res.status).toBe(200);
    expect(json).toEqual({ url: "https://connect.test/link" });
    expect(mockCreateExpressAccount).toHaveBeenCalledWith(
      expect.objectContaining({
        email: "creator@example.com",
        metadata: { userId: "user_1" },
        idempotencyKey: "connect-account:user_1",
      }),
    );
    expect(mockPayoutCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          userId: "user_1",
          stripeAccountId: "acct_1",
          status: "NOT_STARTED",
          requirementsCurrentlyDue: ["external_account"],
        }),
      }),
    );
    expect(mockCreateAccountLink).toHaveBeenCalledWith(
      "acct_1",
      expect.objectContaining({
        refreshUrl: expect.stringContaining("stripe_connect=refresh"),
        returnUrl: expect.stringContaining("stripe_connect=return"),
      }),
    );
  });

  it("reuses an existing connected account and returns a fresh onboarding link", async () => {
    const POST = await loadPost(true);
    mockPayoutFindUnique.mockResolvedValueOnce({ stripeAccountId: "acct_existing" });

    const res = await POST(req());
    const json = await res.json();

    expect(res.status).toBe(200);
    expect(json.url).toBe("https://connect.test/link");
    expect(mockCreateExpressAccount).not.toHaveBeenCalled();
    expect(mockPayoutCreate).not.toHaveBeenCalled();
    expect(mockCreateAccountLink).toHaveBeenCalledWith(
      "acct_existing",
      expect.any(Object),
    );
  });

  it("propagates the auth response when unauthenticated", async () => {
    const POST = await loadPost(true);
    mockRequireSession.mockResolvedValueOnce({
      userId: null,
      error: NextResponse.json({ error: "Unauthorized" }, { status: 401 }),
    });

    const res = await POST(req());

    expect(res.status).toBe(401);
    expect(mockCreateExpressAccount).not.toHaveBeenCalled();
  });
});
