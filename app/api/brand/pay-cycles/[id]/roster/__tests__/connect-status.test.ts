/**
 * GET /api/brand/pay-cycles/[id]/roster — Stripe Connect chip status, flag ON.
 *
 * The roster route reads STRIPE_CONNECT_ENABLED at module-eval time, so this
 * suite sets the env and dynamically imports the route (mirrors the
 * funding-source route test). With the flag on, every creator row carries a
 * `connectStatus` derived from their ConnectedPayoutAccount + the cycle's
 * PayCycleFunding + their PayoutTransfer.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const mocks = vi.hoisted(() => ({
  getServerSession: vi.fn(),
  prisma: {
    payCycle: { findUnique: vi.fn() },
    brandMembership: { findMany: vi.fn() },
    connectedAccount: { findMany: vi.fn() },
    payCycleEntry: { findMany: vi.fn() },
    payment: { findMany: vi.fn() },
    platformPost: { findMany: vi.fn(), groupBy: vi.fn() },
    payCycleFunding: { findUnique: vi.fn() },
    connectedPayoutAccount: { findMany: vi.fn() },
    payoutTransfer: { findMany: vi.fn() },
    // Per-creator rails: rail facts + prerequisite probes.
    user: { findUnique: vi.fn() },
    paymentIntegration: { findFirst: vi.fn() },
    creatorPayoutInfo: { findMany: vi.fn() },
    brandFundingSource: { findUnique: vi.fn() },
  },
}));

const mockGetStripeConnectEnabled = vi.hoisted(() =>
  vi.fn(async () => true),
);

vi.mock("next-auth", () => ({ getServerSession: mocks.getServerSession }));
vi.mock("@/lib/auth", () => ({ authOptions: { providers: [] } }));
vi.mock("@/lib/prisma", () => ({ prisma: mocks.prisma }));
vi.mock("@/lib/site-settings", () => ({
  getStripeConnectEnabled: mockGetStripeConnectEnabled,
  // Per-creator rails: resolveRailFacts reads the Wise switch + launch gate.
  getWisePayoutsEnabled: vi.fn(async () => false),
  getPayoutLaunchAllowlist: vi.fn(async () => []),
  getSiteSettings: vi.fn(),
  invalidateSettingsCache: vi.fn(),
}));
vi.mock("@/lib/resolve-image", () => ({
  resolveDisplayImage: async (v: string | null) => v ?? null,
}));

const BRAND_ID = "brand-1";
const CYCLE_ID = "cycle-1";
const CAMPAIGN_ID = "camp-1";
const PERIOD_START = new Date("2026-05-01T00:00:00.000Z");
const PERIOD_END = new Date("2026-06-01T00:00:00.000Z");

function req() {
  return new NextRequest(`http://localhost/api/brand/pay-cycles/${CYCLE_ID}/roster`);
}
function params(id = CYCLE_ID) {
  return { params: Promise.resolve({ id }) };
}

function cycleRow() {
  return {
    id: CYCLE_ID,
    brandId: BRAND_ID,
    campaignId: CAMPAIGN_ID,
    status: "PAID", // frozen mode → no live post scan needed
    frequency: "MONTHLY",
    periodStart: PERIOD_START,
    periodEnd: PERIOD_END,
    campaign: { id: CAMPAIGN_ID },
  };
}

async function loadRoute(enabled: boolean) {
  vi.resetModules();
  mockGetStripeConnectEnabled.mockResolvedValue(enabled);
  return import("../route");
}

beforeEach(() => {
  vi.clearAllMocks();
  mockGetStripeConnectEnabled.mockResolvedValue(true);
  mocks.getServerSession.mockResolvedValue({
    user: { id: BRAND_ID, role: "BRAND" },
  });
  mocks.prisma.payCycle.findUnique.mockResolvedValue(cycleRow());
  mocks.prisma.brandMembership.findMany.mockResolvedValue([
    { creatorId: "creator-ready", creator: { id: "creator-ready", name: "Ready", image: null } },
    { creatorId: "creator-new", creator: { id: "creator-new", name: "New", image: null } },
    { creatorId: "creator-paid", creator: { id: "creator-paid", name: "Paid", image: null } },
  ]);
  mocks.prisma.connectedAccount.findMany.mockResolvedValue([]);
  mocks.prisma.payCycleEntry.findMany.mockResolvedValue([]);
  mocks.prisma.payment.findMany.mockResolvedValue([]);
  mocks.prisma.platformPost.findMany.mockResolvedValue([]);
  // Per-creator view-freshness roll-up (max viewsSyncedAt/updatedAt). Empty →
  // no freshness data; connectStatus derivation is independent of it.
  mocks.prisma.platformPost.groupBy.mockResolvedValue([]);
  // Funds are available for the cycle.
  mocks.prisma.payCycleFunding.findUnique.mockResolvedValue({
    status: "FUNDS_AVAILABLE",
  });
  mocks.prisma.connectedPayoutAccount.findMany.mockResolvedValue([
    { userId: "creator-ready", status: "READY" },
    { userId: "creator-new", status: "NOT_STARTED" },
    { userId: "creator-paid", status: "READY" },
  ]);
  mocks.prisma.payoutTransfer.findMany.mockResolvedValue([
    { userId: "creator-paid", transferStatus: "TRANSFERRED", payoutStatus: "PAID" },
  ]);
  // Per-creator rails defaults: Stripe-default brand with an ACTIVE funding
  // source (connect lane ready), no Wise integration.
  mocks.prisma.user.findUnique.mockResolvedValue({
    brandPayoutMethod: "STRIPE_CONNECT",
    brandAutoPayoutEnabled: true,
  });
  mocks.prisma.paymentIntegration.findFirst.mockResolvedValue(null);
  mocks.prisma.creatorPayoutInfo.findMany.mockResolvedValue([]);
  mocks.prisma.brandFundingSource.findUnique.mockResolvedValue({
    status: "ACTIVE",
    stripePaymentMethodId: "pm_1",
  });
});

describe("roster connectStatus — flag ON", () => {
  it("attaches a derived connectStatus per creator", async () => {
    const { GET } = await loadRoute(true);
    const res = await GET(req(), params());
    expect(res.status).toBe(200);
    const body = await res.json();

    const byId: Record<string, string> = {};
    for (const c of body.creators) byId[c.id] = c.connectStatus;

    // READY + funds available, no transfer → funded.
    expect(byId["creator-ready"]).toBe("funded");
    // No READY account → needs_onboarding.
    expect(byId["creator-new"]).toBe("needs_onboarding");
    // Bank payout confirmed → paid_to_bank.
    expect(byId["creator-paid"]).toBe("paid_to_bank");

    expect(mocks.prisma.payCycleFunding.findUnique).toHaveBeenCalledWith(
      expect.objectContaining({ where: { payCycleId: CYCLE_ID } }),
    );
  });

  it("flag OFF → no Connect queries and no connectStatus", async () => {
    const { GET } = await loadRoute(false);
    const res = await GET(req(), params());
    const body = await res.json();

    expect(mocks.prisma.payCycleFunding.findUnique).not.toHaveBeenCalled();
    expect(mocks.prisma.connectedPayoutAccount.findMany).not.toHaveBeenCalled();
    expect(mocks.prisma.payoutTransfer.findMany).not.toHaveBeenCalled();
    for (const c of body.creators) {
      expect(c.connectStatus).toBeUndefined();
    }
  });
});

/**
 * SERVER-SIDE pin (owner ruling, 2026-07-23 — per-creator ONLY, no brand-level
 * default) of the payout-warning precedence the UI tests assert against a
 * mocked response: the roster route itself must send `payoutRail.warning: null`
 * for a creator with NO rail set at all ("Not set" — checked FIRST, before auto
 * payout even matters), `null` for a creator whose EFFECTIVE auto payout is
 * OFF (even when a rail IS set and the creator is genuinely un-onboarded), and
 * the targeted `STRIPE_NOT_ONBOARDED` only once BOTH the rail AND auto payout
 * are explicitly set. (PaymentsCreatorRoster.test.tsx pins the rendering; this
 * pins the derivation at the decision layer.)
 */
describe("roster payoutRail warning precedence — server pin, per-creator only", () => {
  const membershipRow = (
    payoutRailOverride: "STRIPE_CONNECT" | "WISE" | null,
    autoPayoutOverride: boolean | null,
  ) => [
    {
      creatorId: "creator-new",
      payoutRailOverride,
      autoPayoutOverride,
      creator: { id: "creator-new", name: "New", image: null },
    },
  ];

  beforeEach(() => {
    // Where-aware Connect-account mock: the chip derivation reads ALL accounts
    // (no status filter), while the rail-warning probe filters READY +
    // payoutsEnabled + transfersActive — creator-new must NOT count as
    // connect-ready there (they are un-onboarded).
    mocks.prisma.connectedPayoutAccount.findMany.mockImplementation(
      async (args?: { where?: { status?: string } }) =>
        args?.where?.status === "READY"
          ? []
          : [{ userId: "creator-new", status: "NOT_STARTED" }],
    );
    mocks.prisma.payoutTransfer.findMany.mockResolvedValue([]);
  });

  it("MUTATION PIN: NO rail set at all → effectiveRail null, warning null (the 'Not set' state) — never inherits STRIPE_CONNECT", async () => {
    mocks.prisma.brandMembership.findMany.mockResolvedValue(
      membershipRow(null, null),
    );
    const { GET } = await loadRoute(true);
    const res = await GET(req(), params());
    expect(res.status).toBe(200);
    const body = await res.json();
    const c = body.creators[0];
    expect(c.payoutRail.effectiveRail).toBeNull();
    expect(c.payoutRail.effectiveAutoPayout).toBe(false);
    expect(c.payoutRail.warning).toBeNull();
  });

  it("rail set, effective auto payout OFF → warning is null (zero provider warnings) despite an un-onboarded creator on a ready Stripe lane", async () => {
    mocks.prisma.brandMembership.findMany.mockResolvedValue(
      membershipRow("STRIPE_CONNECT", false),
    );
    const { GET } = await loadRoute(true);
    const res = await GET(req(), params());
    expect(res.status).toBe(200);
    const body = await res.json();
    const c = body.creators[0];
    expect(c.payoutRail.effectiveAutoPayout).toBe(false);
    expect(c.payoutRail.autoPayoutOverride).toBe(false);
    expect(c.payoutRail.effectiveRail).toBe("STRIPE_CONNECT");
    expect(c.payoutRail.warning).toBeNull();
  });

  it("rail set AND auto payout explicitly ON → the targeted STRIPE_NOT_ONBOARDED warning for the effective rail", async () => {
    mocks.prisma.brandMembership.findMany.mockResolvedValue(
      membershipRow("STRIPE_CONNECT", true),
    );
    const { GET } = await loadRoute(true);
    const res = await GET(req(), params());
    expect(res.status).toBe(200);
    const body = await res.json();
    const c = body.creators[0];
    expect(c.payoutRail.effectiveAutoPayout).toBe(true);
    expect(c.payoutRail.warning).toBe("STRIPE_NOT_ONBOARDED");
  });
});
