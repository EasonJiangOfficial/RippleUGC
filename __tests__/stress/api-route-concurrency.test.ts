/**
 * Stress tests — General API route concurrency.
 *
 * Fire 20 concurrent requests at key endpoints and assert the final state is
 * consistent. These tests surface places where we rely on check-then-write
 * patterns without DB-level uniqueness constraints.
 *
 * Endpoints exercised:
 *   - POST /api/brand/invites                    (duplicate invites)
 *   - POST /api/creator/brand-payout-info        (concurrent upserts)
 *   - POST /api/brand/integrations/paypal        (concurrent integration saves)
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

// ─── Auth mocks ─────────────────────────────────────────────────────────────
const mockGetServerSession = vi.hoisted(() => vi.fn());
vi.mock("next-auth", () => ({
  getServerSession: (...args: unknown[]) => mockGetServerSession(...args),
}));
vi.mock("@/lib/auth", () => ({ authOptions: { providers: [] } }));

// ─── Session requirements ──────────────────────────────────────────────────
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

// ─── Prisma mock with concurrency-revealing behaviour ─────────────────────
const store = vi.hoisted(() => ({
  users: new Map<string, any>(),
  brandInvites: [] as any[],
  campaigns: new Map<string, any>(),
  memberships: new Map<string, any>(),
  payoutInfos: new Map<string, any>(),
  integrations: new Map<string, any>(),
  notifications: [] as any[],
  seq: 0,
}));

// Serialize $transaction callbacks to model Postgres Serializable isolation:
// no two transaction bodies can interleave, so check-then-create becomes
// atomic. This matches the real DB guarantee invoked by the invites route.
let txChain: Promise<unknown> = Promise.resolve();

vi.mock("@/lib/prisma", () => {
  const prisma = {
    $transaction: vi.fn(async (cb: (tx: unknown) => unknown) => {
      const next = txChain.then(() => cb(prisma));
      txChain = next.catch(() => undefined);
      return next;
    }),
    user: {
      findUnique: vi.fn(async ({ where }: any) => {
        if (where?.email)
          return (
            [...store.users.values()].find((u) => u.email === where.email) ??
            null
          );
        if (where?.id) return store.users.get(where.id) ?? null;
        return null;
      }),
    },
    campaign: {
      findFirst: vi.fn(async ({ where }: any) => {
        return (
          [...store.campaigns.values()].find((c) =>
            where.brandId ? c.brandId === where.brandId : true,
          ) ?? null
        );
      }),
      findUnique: vi.fn(async ({ where }: any) => {
        return store.campaigns.get(where.id) ?? null;
      }),
      create: vi.fn(async ({ data }: any) => {
        const id = `camp-${++store.seq}`;
        const rec = { ...data, id, createdAt: new Date() };
        store.campaigns.set(id, rec);
        return rec;
      }),
    },
    brandInvite: {
      findFirst: vi.fn(async ({ where }: any) => {
        return (
          store.brandInvites.find(
            (i) =>
              i.brandId === where.brandId &&
              i.email === where.email &&
              i.status === where.status &&
              (!where.createdAt?.gte || i.createdAt >= where.createdAt.gte),
          ) ?? null
        );
      }),
      create: vi.fn(async ({ data }: any) => {
        // Simulate a small write delay to widen the race window.
        await new Promise((r) => setTimeout(r, 5));
        const id = `invite-${++store.seq}`;
        const rec = { ...data, id, createdAt: new Date() };
        store.brandInvites.push(rec);
        return rec;
      }),
    },
    brandMembership: {
      findUnique: vi.fn(async ({ where }: any) => {
        const key = `${where.brandId_creatorId.brandId}:${where.brandId_creatorId.creatorId}`;
        return store.memberships.get(key) ?? null;
      }),
    },
    creatorPayoutInfo: {
      // S1: the POST route reads the prior record (for the change fingerprint) before upsert.
      findUnique: vi.fn(async ({ where }: any) => {
        const key = `${where.creatorId_brandId.creatorId}:${where.creatorId_brandId.brandId}`;
        return store.payoutInfos.get(key) ?? null;
      }),
      upsert: vi.fn(async ({ where, update, create }: any) => {
        // Simulate network latency so concurrent upserts race
        await new Promise((r) => setTimeout(r, 5));
        const key = `${where.creatorId_brandId.creatorId}:${where.creatorId_brandId.brandId}`;
        if (store.payoutInfos.has(key)) {
          const existing = store.payoutInfos.get(key);
          const next = { ...existing, ...update, updatedAt: new Date() };
          store.payoutInfos.set(key, next);
          return next;
        }
        const rec = { ...create, id: `info-${++store.seq}`, updatedAt: new Date() };
        store.payoutInfos.set(key, rec);
        return rec;
      }),
    },
    // S1: the POST route appends an audit row on a payout-destination change.
    creatorPayoutInfoHistory: {
      create: vi.fn(async ({ data }: any) => ({
        ...data,
        id: `hist-${++store.seq}`,
      })),
    },
    paymentIntegration: {
      upsert: vi.fn(async ({ where, update, create }: any) => {
        await new Promise((r) => setTimeout(r, 5));
        const key = `${where.brandId_provider.brandId}:${where.brandId_provider.provider}`;
        if (store.integrations.has(key)) {
          const existing = store.integrations.get(key);
          const next = { ...existing, ...update };
          store.integrations.set(key, next);
          return next;
        }
        const rec = { ...create, id: `int-${++store.seq}` };
        store.integrations.set(key, rec);
        return rec;
      }),
      findUnique: vi.fn(async ({ where }: any) => {
        const key = `${where.brandId_provider.brandId}:${where.brandId_provider.provider}`;
        return store.integrations.get(key) ?? null;
      }),
      // Read by `resolveBrandAcceptedPayoutMethods` (lib/payout/creator-payout-methods.ts)
      // on the brand-payout-info write path: a creator may only save a
      // destination the brand can actually pay.
      findMany: vi.fn(async ({ where }: any) => {
        const providers: string[] | undefined = where?.provider?.in;
        return [...store.integrations.values()].filter(
          (i) =>
            i.brandId === where?.brandId &&
            (where?.status === undefined || i.status === where.status) &&
            (providers === undefined || providers.includes(i.provider)),
        );
      }),
    },
  };
  return { prisma };
});

// ─── Other lib mocks ────────────────────────────────────────────────────────
vi.mock("@/lib/brand-invite-email", () => ({
  sendBrandInviteEmail: vi.fn(async () => ({ id: "email-sent" })),
}));

const createNotificationSpy = vi.hoisted(() =>
  vi.fn(async (params: any) => {
    store.notifications.push({ ...params, id: `notif-${++store.seq}` });
    return { id: "notif" };
  }),
);
vi.mock("@/lib/notification-service", () => ({
  createNotification: (...args: unknown[]) =>
    createNotificationSpy(...(args as [any])),
}));

vi.mock("@/lib/storage", () => ({
  createSignedDownloadUrl: vi.fn(async () => "https://example.com/signed"),
}));

// Mock paypalTestConnection — otherwise it'd make real HTTP calls.
const paypalTestState = vi.hoisted(() => ({ calls: 0 }));
vi.mock("@/lib/payout/paypal-client", () => ({
  paypalTestConnection: vi.fn(async () => {
    paypalTestState.calls += 1;
    await new Promise((r) => setTimeout(r, 10));
    return { ok: true, accountEmail: "brand@paypal.com" };
  }),
  paypalGetAccessToken: vi.fn(async () => "tok"),
  getPayPalBaseUrl: () => "https://api-m.sandbox.paypal.com",
}));

// Mock encrypt to avoid ENV requirement and keep it deterministic
vi.mock("@/lib/encrypt", () => ({
  encrypt: (v: string) => `enc(${v})`,
  decrypt: (v: string) => v.replace(/^enc\(|\)$/g, ""),
}));

// S1: the payout-info routes fingerprint the destination — mock it so no ENCRYPTION_KEY
// is required and the digest is deterministic.
vi.mock("@/lib/payout/recipient-fingerprint", () => ({
  recipientFingerprint: (d: any) =>
    `fp(${d.method}:${d.paypalEmail ?? ""}:${d.wiseEmail ?? ""}:${d.wisePaymentLink ?? ""})`,
  maskRecipientEmail: (e: string) => e,
}));

// Mock getOrCreateBrandCampaign to avoid a complex multi-call fixture
vi.mock("@/lib/brand-campaign", () => ({
  getOrCreateBrandCampaign: vi.fn(async (brandId: string) => {
    const existing = [...store.campaigns.values()].find(
      (c) => c.brandId === brandId,
    );
    if (existing) return existing;
    const id = `camp-${++store.seq}`;
    const rec = {
      id,
      brandId,
      userId: brandId,
      name: "Acme UGC Program",
      color: "#000",
      inviteCode: "ACME1234",
      paymentPerVideo: 50,
      createdAt: new Date(),
    };
    store.campaigns.set(id, rec);
    return rec;
  }),
}));

// ─── Route imports ──────────────────────────────────────────────────────────
const invitesRoute = await import("@/app/api/brand/invites/route");
const payoutInfoRoute = await import(
  "@/app/api/creator/brand-payout-info/route"
);
const integrationsRoute = await import(
  "@/app/api/brand/integrations/paypal/route"
);

// ─── Helpers ────────────────────────────────────────────────────────────────
function seedBrand(brandId = "brand-1") {
  store.users.set(brandId, {
    id: brandId,
    role: "BRAND",
    email: "acme@test.com",
    brandName: "Acme",
    brandLogo: null,
    brandColors: null,
    name: "Acme Inc",
  });
}

/**
 * A CONNECTED payout provider for the brand. The brand-payout-info write path
 * refuses a destination the brand cannot pay, so a creator saving PayPal needs
 * the brand to actually accept PayPal — otherwise the route 422s before it ever
 * reaches the upsert this stress test is measuring.
 */
function seedIntegration(brandId: string, provider: "PAYPAL" | "WISE") {
  store.integrations.set(`${brandId}:${provider}`, {
    id: `int-seed-${provider}`,
    brandId,
    provider,
    status: "CONNECTED",
  });
}

function seedCreator(creatorId = "creator-1", email = "jane@example.com") {
  store.users.set(creatorId, {
    id: creatorId,
    role: "CREATOR",
    email,
    name: "Jane",
  });
}

function seedMembership(brandId: string, creatorId: string) {
  const key = `${brandId}:${creatorId}`;
  store.memberships.set(key, {
    id: `mem-${++store.seq}`,
    brandId,
    creatorId,
    joinedAt: new Date(),
  });
}

function asBrandSession(brandId: string) {
  mockGetServerSession.mockResolvedValue({
    user: { id: brandId, role: "BRAND", email: "acme@test.com" },
  });
  mockRequireBrandSession.mockResolvedValue({
    userId: brandId,
    brandId,
    teamRole: "OWNER",
    error: null,
  });
}

function asCreatorSession(creatorId: string, email: string) {
  mockGetServerSession.mockResolvedValue({
    user: { id: creatorId, role: "CREATOR", email },
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  store.users.clear();
  store.brandInvites.length = 0;
  store.campaigns.clear();
  store.memberships.clear();
  store.payoutInfos.clear();
  store.integrations.clear();
  store.notifications.length = 0;
  store.seq = 0;
  paypalTestState.calls = 0;
});

process.env.NEXTAUTH_URL = "https://test.app";

// ─── Tests ──────────────────────────────────────────────────────────────────

describe("Stress: POST /api/brand/invites — concurrent duplicate invites", () => {
  it("20 concurrent invites for the SAME email → exactly 1 invite row (Bug 7 fix)", async () => {
    seedBrand("brand-1");
    asBrandSession("brand-1");

    const makeReq = () =>
      new NextRequest("https://test.app/api/brand/invites", {
        method: "POST",
        body: JSON.stringify({ email: "jane@example.com" }),
        headers: { "content-type": "application/json" },
      });

    const responses = await Promise.all(
      Array.from({ length: 20 }, () => invitesRoute.POST(makeReq())),
    );

    const successes = responses.filter((r) => r.status === 201);
    const conflicts = responses.filter((r) => r.status === 409);

    // After Bug 7 fix: check-then-create is wrapped in $transaction with
    // Serializable isolation, so exactly one writer wins and the other 19
    // see a PENDING row and return 409.
    expect(successes.length + conflicts.length).toBe(20);
    expect(successes.length).toBe(1);
    expect(conflicts.length).toBe(19);
    expect(store.brandInvites.length).toBe(1);
  });

  it("sequential duplicate invite is correctly rejected with 409 (control test)", async () => {
    seedBrand("brand-1");
    asBrandSession("brand-1");

    const makeReq = () =>
      new NextRequest("https://test.app/api/brand/invites", {
        method: "POST",
        body: JSON.stringify({ email: "jane@example.com" }),
        headers: { "content-type": "application/json" },
      });

    const r1 = await invitesRoute.POST(makeReq());
    expect(r1.status).toBe(201);

    const r2 = await invitesRoute.POST(makeReq());
    expect(r2.status).toBe(409);

    // Only 1 invite row
    expect(store.brandInvites.length).toBe(1);
  });
});

describe("Stress: POST /api/creator/brand-payout-info — concurrent upserts", () => {
  it("20 concurrent upserts for the same (creator, brand) → 1 row, consistent final state", async () => {
    seedBrand("brand-1");
    seedCreator("creator-1", "jane@example.com");
    seedMembership("brand-1", "creator-1");
    seedIntegration("brand-1", "PAYPAL");
    asCreatorSession("creator-1", "jane@example.com");

    const makeReq = (i: number) =>
      new NextRequest("https://test.app/api/creator/brand-payout-info", {
        method: "POST",
        body: JSON.stringify({
          brandId: "brand-1",
          method: "PAYPAL",
          details: { paypalEmail: `creator-${i}@example.com` },
        }),
        headers: { "content-type": "application/json" },
      });

    const responses = await Promise.all(
      Array.from({ length: 20 }, (_, i) => payoutInfoRoute.POST(makeReq(i))),
    );

    const successes = responses.filter((r) => r.status === 200);
    expect(successes.length).toBe(20);

    // Upsert semantics collapse to exactly one row
    expect(store.payoutInfos.size).toBe(1);

    // Final state reflects ONE of the 20 writes (last-write-wins under racing
    // upserts). We assert the row exists and has valid data — not a specific
    // winner, because the winner is non-deterministic under concurrency.
    const info = [...store.payoutInfos.values()][0]!;
    expect(info.method).toBe("PAYPAL");
    expect(info.details).toMatch(/^enc\(/);
  });

  it("rejects upsert when creator is not a member of the brand (403)", async () => {
    seedBrand("brand-1");
    seedCreator("creator-1", "jane@example.com");
    // NO membership seeded
    asCreatorSession("creator-1", "jane@example.com");

    const req = new NextRequest(
      "https://test.app/api/creator/brand-payout-info",
      {
        method: "POST",
        body: JSON.stringify({
          brandId: "brand-1",
          method: "PAYPAL",
          details: { paypalEmail: "creator@example.com" },
        }),
        headers: { "content-type": "application/json" },
      },
    );
    const res = await payoutInfoRoute.POST(req);
    expect(res.status).toBe(403);
  });
});

describe("Stress: POST /api/brand/integrations/paypal — concurrent integration saves", () => {
  it("20 concurrent saves for the same brand → 1 integration row, all 20 test calls fire (EXPECTED FAIL: reveals wasted external calls)", async () => {
    seedBrand("brand-1");
    asBrandSession("brand-1");

    const makeReq = (i: number) =>
      new NextRequest("https://test.app/api/brand/integrations/paypal", {
        method: "POST",
        body: JSON.stringify({
          clientId: `client-${i}`,
          clientSecret: `secret-${i}`,
          live: false,
        }),
        headers: { "content-type": "application/json" },
      });

    const responses = await Promise.all(
      Array.from({ length: 20 }, (_, i) => integrationsRoute.POST(makeReq(i))),
    );

    const successes = responses.filter((r) => r.status === 200);
    expect(successes.length).toBe(20);

    // Upsert → one row
    expect(store.integrations.size).toBe(1);

    // KNOWN ISSUE: paypalTestConnection is called N times, each hits the real
    // PayPal sandbox when unmocked. At 20 concurrent saves, that's 20 OAuth
    // round-trips. Consider: (a) debouncing the save, (b) checking if
    // credentials are unchanged before re-testing.
    expect(paypalTestState.calls).toBe(20);
  });

  it("final integration row is consistent (CONNECTED status, upsert collapses)", async () => {
    seedBrand("brand-1");
    asBrandSession("brand-1");

    const req = new NextRequest(
      "https://test.app/api/brand/integrations/paypal",
      {
        method: "POST",
        body: JSON.stringify({
          clientId: "client-a",
          clientSecret: "secret-a",
          live: false,
        }),
        headers: { "content-type": "application/json" },
      },
    );
    await integrationsRoute.POST(req);

    const integration = store.integrations.get("brand-1:PAYPAL")!;
    expect(integration.status).toBe("CONNECTED");
    expect(integration.paypalClientId).toMatch(/^enc\(/);
    expect(integration.paypalClientSecret).toMatch(/^enc\(/);
    expect(integration.paypalLive).toBe(false);
  });
});
