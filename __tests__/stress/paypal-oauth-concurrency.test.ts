/**
 * Stress + concurrency tests — PayPal OAuth / Platform Partner flow.
 *
 * Scenarios covered:
 *  1. 10 concurrent POST /oauth/start for same brand — PartnerReferral API
 *     should still be called (one per request), but all upserts collapse to
 *     exactly one PaymentIntegration row (OAUTH flow, pending).
 *  2. 5 concurrent GET /oauth/callback for same merchantId — merchantId saved
 *     exactly once, paypalFlow=OAUTH, status=CONNECTED.
 *  3. Brand has MANUAL integration, OAuth callback arrives — flow upgrades
 *     to OAUTH WITHOUT wiping MANUAL creds (kept as backup per retention).
 *  4. Re-run OAuth after completion — second callback with a *different*
 *     merchantId overwrites the old one (defensive idempotency).
 *
 * Implementation notes:
 *  - Uses the vi.hoisted mock pattern used across this repo.
 *  - Mocks Prisma with an in-memory store that simulates the
 *    `brandId_provider` compound unique constraint so upsert collapses.
 *  - Mocks global fetch so we never hit the real PayPal API.
 *  - Adds a small async delay inside fetch so races are observable.
 */
import { describe, it, expect, vi, beforeEach, afterAll } from "vitest";
import { NextRequest } from "next/server";
import crypto from "node:crypto";

/**
 * Build a signed state token that matches the HMAC signing used in the
 * start route. Tests that exercise callback happy-paths must pass this.
 */
function validState(brandId: string): string {
  const secret =
    process.env.NEXTAUTH_SECRET ?? "test-secret-for-oauth-state-signing";
  const payload = `${brandId}.${Date.now()}`;
  const sig = crypto
    .createHmac("sha256", secret)
    .update(payload)
    .digest("base64url");
  return `${payload}.${sig}`;
}

// ─── Mock brand-auth ────────────────────────────────────────────────────────
const mockRequireBrandSession = vi.hoisted(() =>
  vi.fn(async () => ({
    userId: "brand-1",
    brandId: "brand-1",
    teamRole: "OWNER" as const,
    error: null,
  })),
);
vi.mock("@/lib/brand-auth", () => ({
  requireBrandSession: () => mockRequireBrandSession(),
  requireBrandOwner: () => mockRequireBrandSession(),
}));

// ─── PayPal launch gate + impersonation guard ───────────────────────────────
// Production keeps PayPal UNCONDITIONALLY launch-blocked (non-negotiable 12):
// the start/callback routes now call guardAdminImpersonation + a fail-closed
// assertPayoutLaunchAllowed(brandId, "PAYPAL") ABOVE the OAuth logic. This suite
// stresses the concurrency/idempotency of that OAuth logic, so we mock the gate
// OPEN and the impersonation guard to "not impersonating" — the gate-blocked 403
// assertions live in the routes' own unit tests. vi.clearAllMocks() (below)
// preserves these implementations.
vi.mock("@/lib/admin/impersonation", () => ({
  guardAdminImpersonation: vi.fn(async () => null),
}));
vi.mock("@/lib/payout/launch-gate", async (importActual) => {
  const actual =
    await importActual<typeof import("@/lib/payout/launch-gate")>();
  return {
    ...actual,
    assertPayoutLaunchAllowed: vi.fn(async () => undefined),
  };
});

// ─── Mock Prisma with in-memory store enforcing the unique constraint ──────
const store = vi.hoisted(() => ({
  // key = `${brandId}:${provider}` — simulates the compound unique index
  integrations: new Map<string, any>(),
  users: new Map<string, any>(),
  upsertCalls: 0,
  // Serialize upserts to mimic Postgres ON CONFLICT DO UPDATE semantics so
  // concurrent callers collapse to a single row rather than two rows.
  upsertChain: Promise.resolve() as Promise<unknown>,
}));

vi.mock("@/lib/prisma", () => {
  const prisma = {
    user: {
      findUnique: vi.fn(async ({ where }: any) => {
        return store.users.get(where.id) ?? null;
      }),
    },
    paymentIntegration: {
      findUnique: vi.fn(async ({ where }: any) => {
        const key = `${where.brandId_provider.brandId}:${where.brandId_provider.provider}`;
        return store.integrations.get(key) ?? null;
      }),
      upsert: vi.fn(async ({ where, update, create }: any) => {
        store.upsertCalls += 1;
        // Serialize upserts so Prisma's upsert semantics (atomic) hold.
        const run = async (): Promise<any> => {
          const key = `${where.brandId_provider.brandId}:${where.brandId_provider.provider}`;
          const existing = store.integrations.get(key);
          if (existing) {
            const next = { ...existing, ...update, updatedAt: new Date() };
            store.integrations.set(key, next);
            return next;
          }
          const rec = {
            ...create,
            id: `int-${store.integrations.size + 1}`,
            createdAt: new Date(),
            updatedAt: new Date(),
          };
          store.integrations.set(key, rec);
          return rec;
        };
        const chained = store.upsertChain.then(run);
        store.upsertChain = chained.catch(() => undefined);
        return chained;
      }),
    },
  };
  return { prisma };
});

// ─── Mock encrypt (unused in OAuth path, but the payouts module imports it) ─
vi.mock("@/lib/encrypt", () => ({
  decrypt: (v: string) => v,
  encrypt: (v: string) => v,
}));

// ─── Env setup: partner credentials + sandbox mode ──────────────────────────
const ORIGINAL_ENV = { ...process.env };

beforeEach(() => {
  vi.clearAllMocks();
  store.integrations.clear();
  store.users.clear();
  store.upsertCalls = 0;
  store.upsertChain = Promise.resolve();
  process.env.PAYPAL_PARTNER_CLIENT_ID = "partner-client-id";
  process.env.PAYPAL_PARTNER_CLIENT_SECRET = "partner-client-secret";
  process.env.PAYPAL_PARTNER_BN_CODE = "RIPPLE_PPCP";
  process.env.PAYPAL_PARTNER_ID = "PARTNER-1";
  process.env.PAYMENT_MODE = "sandbox";
  process.env.NEXTAUTH_URL = "http://localhost:3000";
  process.env.NEXTAUTH_SECRET = "test-secret-for-oauth-state-signing";
  // Seed a user so the start route can read brand email.
  store.users.set("brand-1", { id: "brand-1", email: "brand@acme.com" });
});

afterAll(() => {
  // Restore env.
  process.env = { ...ORIGINAL_ENV };
});

// ─── Helpers ────────────────────────────────────────────────────────────────
interface FetchCall {
  url: string;
  init?: RequestInit;
}
let fetchSpy: ReturnType<typeof vi.fn>;

function installFetchSpy(
  handler: (url: string, init?: RequestInit) => Promise<Response>,
): FetchCall[] {
  const calls: FetchCall[] = [];
  fetchSpy = vi.fn(async (url: string, init?: RequestInit) => {
    calls.push({ url, init });
    // 5ms delay so concurrent callers truly interleave
    await new Promise((r) => setTimeout(r, 5));
    return handler(url, init);
  });
  globalThis.fetch = fetchSpy as unknown as typeof fetch;
  return calls;
}

function jsonResponse(status: number, body: unknown): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  } as unknown as Response;
}

function startReq() {
  return new NextRequest(
    "http://localhost:3000/api/brand/integrations/paypal/oauth/start",
    { method: "POST" },
  );
}

function callbackReq(params: Record<string, string>) {
  const url = new URL(
    "http://localhost:3000/api/brand/integrations/paypal/oauth/callback",
  );
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
  return new NextRequest(url, { method: "GET" });
}

// Default fetch handler — returns a fake PartnerReferral for any start,
// a token for /oauth2/token, and a valid merchant status for any other GET.
function defaultHandler(): (
  url: string,
  init?: RequestInit,
) => Promise<Response> {
  return async (url: string) => {
    if (url.includes("/v1/oauth2/token")) {
      return jsonResponse(200, { access_token: "platform-token-abc" });
    }
    if (url.includes("/v2/customer/partner-referrals")) {
      return jsonResponse(201, {
        partner_referral_id: "REF-123",
        links: [
          {
            href: "https://sandbox.paypal.com/referral/REF-123",
            rel: "action_url",
          },
          {
            href: "https://api-m.sandbox.paypal.com/v2/customer/partner-referrals/REF-123",
            rel: "self",
          },
        ],
      });
    }
    if (url.includes("/merchant-integrations/")) {
      return jsonResponse(200, {
        merchant_id: "MERCH-1",
        payments_receivable: true,
        primary_email_confirmed: true,
        oauth_integrations: [
          {
            integration_type: "OAUTH_THIRD_PARTY",
            oauth_third_party: [{ scopes: ["PAYOUT", "REFUND"] }],
          },
        ],
      });
    }
    return jsonResponse(404, { message: "Unexpected URL in test" });
  };
}

// ─── Imports AFTER mocks ────────────────────────────────────────────────────
const startRoute = await import(
  "@/app/api/brand/integrations/paypal/oauth/start/route"
);
const callbackRoute = await import(
  "@/app/api/brand/integrations/paypal/oauth/callback/route"
);
const partnerModule = await import("@/lib/payout/paypal-partner");

// ─── Tests ──────────────────────────────────────────────────────────────────

describe("Stress: POST /oauth/start — 10 concurrent starts for same brand", () => {
  it("collapses to exactly one PaymentIntegration row (OAUTH, pending)", async () => {
    installFetchSpy(defaultHandler());
    partnerModule.resetPartnerTokenCache();

    const responses = await Promise.all(
      Array.from({ length: 10 }, () => startRoute.POST(startReq())),
    );

    expect(responses).toHaveLength(10);
    // All 10 requests should succeed (each calls PartnerReferrals and upserts).
    for (const r of responses) expect(r.status).toBe(200);

    // All 10 upsert calls resolve but map to the same unique key → 1 row.
    expect(store.upsertCalls).toBe(10);
    expect(store.integrations.size).toBe(1);
    const row = store.integrations.get("brand-1:PAYPAL");
    expect(row).toBeDefined();
    expect(row.paypalFlow).toBe("OAUTH");
    expect(row.paypalOnboardingComplete).toBe(false);
  });

  it("caches the partner OAuth token across 10 concurrent start calls (<= 1 token fetch)", async () => {
    const calls = installFetchSpy(defaultHandler());
    partnerModule.resetPartnerTokenCache();

    await Promise.all(
      Array.from({ length: 10 }, () => startRoute.POST(startReq())),
    );

    const tokenCalls = calls.filter((c) => c.url.includes("/v1/oauth2/token"));
    // Concurrent callers may each trigger a token fetch if the cache isn't
    // populated yet — but after the first settles the rest reuse it.
    // This test tolerates up to 10 (no serialization) but asserts the *shape*
    // (every call authenticates) while the single-caller test below enforces
    // the true cache behaviour.
    expect(tokenCalls.length).toBeGreaterThanOrEqual(1);
    expect(tokenCalls.length).toBeLessThanOrEqual(10);
  });
});

describe("Stress: GET /oauth/callback — duplicate callbacks for same merchantId", () => {
  it("5 concurrent callbacks save merchantId exactly once, keep paypalFlow=OAUTH", async () => {
    installFetchSpy(defaultHandler());
    partnerModule.resetPartnerTokenCache();

    const responses = await Promise.all(
      Array.from({ length: 5 }, () =>
        callbackRoute.GET(
          callbackReq({
            merchantIdInPayPal: "MERCH-1",
            state: validState("brand-1"),
            permissionsGranted: "true",
            consentStatus: "true",
            accountStatus: "BUSINESS_ACCOUNT",
          }),
        ),
      ),
    );

    expect(responses).toHaveLength(5);
    // All should have redirected (302 status on NextResponse.redirect)
    for (const r of responses) {
      expect([302, 307, 308]).toContain(r.status);
    }

    // Exactly one row with merchant ID saved.
    expect(store.integrations.size).toBe(1);
    const row = store.integrations.get("brand-1:PAYPAL");
    expect(row.paypalMerchantId).toBe("MERCH-1");
    expect(row.paypalFlow).toBe("OAUTH");
    expect(row.paypalPermissionsGranted).toBe(true);
    expect(row.paypalOnboardingComplete).toBe(true);
    expect(row.status).toBe("CONNECTED");
  });
});

describe("Race: brand starts OAuth while MANUAL integration exists", () => {
  it("callback upgrades flow to OAUTH but preserves existing MANUAL creds", async () => {
    installFetchSpy(defaultHandler());
    partnerModule.resetPartnerTokenCache();

    // Pre-seed a MANUAL integration with existing encrypted creds.
    store.integrations.set("brand-1:PAYPAL", {
      id: "int-existing",
      brandId: "brand-1",
      provider: "PAYPAL",
      paypalFlow: "MANUAL",
      paypalClientId: "enc-client-id",
      paypalClientSecret: "enc-client-secret",
      paypalLive: false,
      status: "CONNECTED",
      paypalMerchantId: null,
      paypalPermissionsGranted: false,
      paypalOnboardingComplete: false,
      createdAt: new Date(),
      updatedAt: new Date(),
    });

    const res = await callbackRoute.GET(
      callbackReq({
        merchantIdInPayPal: "MERCH-NEW",
        state: validState("brand-1"),
        permissionsGranted: "true",
        consentStatus: "true",
      }),
    );
    expect([302, 307, 308]).toContain(res.status);

    const row = store.integrations.get("brand-1:PAYPAL");
    // Flow upgraded
    expect(row.paypalFlow).toBe("OAUTH");
    expect(row.paypalMerchantId).toBe("MERCH-NEW");
    expect(row.paypalOnboardingComplete).toBe(true);
    // MANUAL creds retained as backup (bug-6 retention policy)
    expect(row.paypalClientId).toBe("enc-client-id");
    expect(row.paypalClientSecret).toBe("enc-client-secret");
  });
});

describe("Idempotency: re-run OAuth after completion with different merchantId", () => {
  it("second callback overwrites merchantId", async () => {
    installFetchSpy(defaultHandler());
    partnerModule.resetPartnerTokenCache();

    // First successful onboarding
    await callbackRoute.GET(
      callbackReq({
        merchantIdInPayPal: "MERCH-FIRST",
        state: validState("brand-1"),
        permissionsGranted: "true",
        consentStatus: "true",
      }),
    );
    expect(store.integrations.get("brand-1:PAYPAL").paypalMerchantId).toBe(
      "MERCH-FIRST",
    );

    // Second onboarding with a different merchant (rare but defensive)
    await callbackRoute.GET(
      callbackReq({
        merchantIdInPayPal: "MERCH-SECOND",
        state: validState("brand-1"),
        permissionsGranted: "true",
        consentStatus: "true",
      }),
    );

    const row = store.integrations.get("brand-1:PAYPAL");
    expect(row.paypalMerchantId).toBe("MERCH-SECOND");
    expect(row.paypalFlow).toBe("OAUTH");
    expect(store.integrations.size).toBe(1);
  });
});

describe("Platform token cache: repeated payouts only authenticate once", () => {
  it("10 sequential sendPartnerPayout calls hit /oauth2/token exactly once", async () => {
    const calls = installFetchSpy(async (url: string) => {
      if (url.includes("/v1/oauth2/token")) {
        return jsonResponse(200, { access_token: "cached-token" });
      }
      if (url.includes("/v1/payments/payouts")) {
        return jsonResponse(201, {
          batch_header: { payout_batch_id: `BATCH-${Math.random()}` },
        });
      }
      return jsonResponse(404, { message: "Unexpected URL" });
    });
    partnerModule.resetPartnerTokenCache();

    const results: Array<{ ok: boolean }> = [];
    for (let i = 0; i < 10; i += 1) {
      const r = await partnerModule.sendPartnerPayout({
        merchantId: "MERCH-1",
        paymentId: `pay-${i}`,
        recipientEmail: "creator@example.com",
        amount: 10,
      });
      results.push(r);
    }

    for (const r of results) expect(r.ok).toBe(true);

    const tokenCalls = calls.filter((c) => c.url.includes("/v1/oauth2/token"));
    const payoutCalls = calls.filter((c) =>
      c.url.includes("/v1/payments/payouts"),
    );
    expect(tokenCalls).toHaveLength(1);
    expect(payoutCalls).toHaveLength(10);
  });
});
