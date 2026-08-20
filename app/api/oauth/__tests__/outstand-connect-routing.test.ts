/**
 * With `NON_ADMIN_PROVIDER=OUTSTAND`, every platform connect entry point must
 * hand off to `/api/oauth/outstand/start` instead of asking the provider for an
 * auth URL.
 *
 * ── The outage this pins ───────────────────────────────────────────────────
 * Outstand owns its own hosted connect page, so `lib/providers/outstand.ts`
 * deliberately throws from `buildAuthRedirectUrl`. The platform routes kept
 * calling it, so the moment the provider was switched on in production every
 * "Connect" button answered with raw JSON:
 *
 *   {"error":"OUTSTAND buildAuthRedirectUrl is not implemented in the provider
 *    module. Outstand account connection is handled by the OAuth connect route."}
 *
 * Nobody could connect an account, which meant nobody could post — the whole
 * point of the migration. It was missed because the Outstand API was verified
 * directly (its `/social-networks/{n}/auth-url` returns 200 and a real URL)
 * while OUR route to it never was.
 *
 * The swap lives in the routes rather than in the UI on purpose: every existing
 * Connect button on every surface keeps working with no client change.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { NextRequest } from "next/server";

const USER_ID = "creator-1";

const { requireSessionMock, prismaMock } = vi.hoisted(() => ({
  requireSessionMock: vi.fn(),
  prismaMock: {
    user: { findUnique: vi.fn() },
    campaign: { findFirst: vi.fn() },
    connectedAccount: { findMany: vi.fn(), count: vi.fn() },
    oAuthConnectAttempt: { create: vi.fn(), upsert: vi.fn() },
  },
}));

vi.mock("@/lib/session", () => ({ requireSession: requireSessionMock }));
vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }));

function makeReq(path: string): NextRequest {
  return new NextRequest(`https://www.rippleugc.com${path}`);
}

const ORIGINAL_PROVIDER = process.env.NON_ADMIN_PROVIDER;

beforeEach(() => {
  vi.clearAllMocks();
  vi.resetModules();
  process.env.NON_ADMIN_PROVIDER = "OUTSTAND";
  requireSessionMock.mockResolvedValue({ userId: USER_ID, error: null });
  prismaMock.user.findUnique.mockResolvedValue({
    id: USER_ID,
    email: "creator@example.com",
    adminRole: null,
  });
  prismaMock.campaign.findFirst.mockResolvedValue(null);
  prismaMock.connectedAccount.findMany.mockResolvedValue([]);
  prismaMock.connectedAccount.count.mockResolvedValue(0);
  prismaMock.oAuthConnectAttempt.create.mockResolvedValue({});
  prismaMock.oAuthConnectAttempt.upsert.mockResolvedValue({});
});

afterEach(() => {
  if (ORIGINAL_PROVIDER === undefined) delete process.env.NON_ADMIN_PROVIDER;
  else process.env.NON_ADMIN_PROVIDER = ORIGINAL_PROVIDER;
});

const CASES: ReadonlyArray<readonly [string, string, string]> = [
  ["tiktok", "app/api/oauth/tiktok/route", "tiktok"],
  ["instagram", "app/api/oauth/instagram/route", "instagram"],
  ["youtube", "app/api/oauth/youtube/route", "youtube"],
  ["facebook", "app/api/oauth/facebook/route", "facebook"],
];

describe("platform connect routes hand off to Outstand", () => {
  for (const [label, modulePath, network] of CASES) {
    it(`${label} redirects to the Outstand start route`, async () => {
      const mod = await import(`@/${modulePath}`);
      const res = await mod.GET(makeReq(`/api/oauth/${label}`));

      // Before the fix this was a 500 carrying the "not implemented" JSON.
      expect([302, 307, 308]).toContain(res.status);

      const location = res.headers.get("location") ?? "";
      expect(location).toContain("/api/oauth/outstand/start");
      expect(location).toContain(`network=${network}`);
    });
  }

  it("carries an ownership-validated campaignId through", async () => {
    prismaMock.campaign.findFirst.mockResolvedValue({ id: "camp-1" });

    const mod = await import("@/app/api/oauth/tiktok/route");
    const res = await mod.GET(
      makeReq("/api/oauth/tiktok?campaignId=camp-1"),
    );

    const location = res.headers.get("location") ?? "";
    expect(location).toContain("campaignId=camp-1");
  });

  it("does NOT redirect to Outstand when the provider is POST_FOR_ME", async () => {
    // The PFM path must be untouched — this is a second connect path, not a
    // swap, and reverting the env var has to fully restore the old behaviour.
    process.env.NON_ADMIN_PROVIDER = "POST_FOR_ME";

    const mod = await import("@/app/api/oauth/tiktok/route");
    const res = await mod.GET(makeReq("/api/oauth/tiktok"));

    const location = res.headers.get("location") ?? "";
    expect(location).not.toContain("/api/oauth/outstand/start");
  });
});
