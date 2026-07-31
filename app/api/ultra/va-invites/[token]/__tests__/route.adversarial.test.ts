/**
 * ADVERSARIAL TESTS — Ultra Inc 9, AREA invite (independent test-author pass).
 *
 * GET /api/ultra/va-invites/[token] — the public invite-details endpoint the
 * /va-invite/[token] landing page consumes.
 *
 * Focus:
 *  - lookup is by SHA-256 digest of the URL token (a mock DB that answers
 *    ONLY to the stored hash — a route querying the raw value finds nothing);
 *  - the STORED digest pasted into the URL must NOT resolve (DB leak is not
 *    replayable);
 *  - the response NEVER contains the creator's email, even if the DB row
 *    (adversarially) carries one, and never echoes token material;
 *  - garbage / expired / accepted tokens produce clean, non-enumerable 4xx.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { createHash } from "crypto";

const mockFindUnique = vi.hoisted(() => vi.fn());
const mockPrisma = vi.hoisted(() => ({
  vaInvite: { findUnique: mockFindUnique },
}));

vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));

import { GET } from "../route";

const RAW_TOKEN = "outstanding-emailed-raw-token-42";
const STORED_HASH = createHash("sha256").update(RAW_TOKEN, "utf8").digest("hex");
const CREATOR_EMAIL = "creator-secret@own.com";

// Full row as Prisma would return it WITHOUT select-scoping — adversarially
// includes the creator email and both token columns. If the route ever
// serializes the row (or creator) wholesale, the leak assertions below fire.
const dbRow = {
  id: "inv-1",
  token: STORED_HASH,
  tokenHash: STORED_HASH,
  vaEmail: "va@test.com",
  creatorUserId: "creator-1",
  createdAt: new Date("2026-07-01T00:00:00Z"),
  expiresAt: new Date(Date.now() + 86_400_000),
  acceptedAt: null as Date | null,
  // ENTITLEMENT (spec Q17): a paying MAX creator, resolved through
  // `effectivePlan` — not the deleted ULTRA tier and not the raw column.
  creator: {
    name: "Cleo Creator",
    plan: "MAX",
    trialEndsAt: null,
    stripeSubscriptionId: "sub_live",
    trialDecisionMade: true,
    email: CREATOR_EMAIL,
  },
};

function details(token: string) {
  return GET(new Request(`http://localhost/api/ultra/va-invites/${token}`), {
    params: Promise.resolve({ token }),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  // The mock DB honours the unique tokenHash index and nothing else.
  mockFindUnique.mockImplementation(
    async (args: { where: { tokenHash?: string; token?: string } }) =>
      args.where.tokenHash === STORED_HASH ? dbRow : null,
  );
});

describe("GET /api/ultra/va-invites/[token] — hashed lookup", () => {
  it("resolves the RAW emailed token via its SHA-256 digest", async () => {
    const res = await details(RAW_TOKEN);
    expect(res.status).toBe(200);
    const where = mockFindUnique.mock.calls[0][0].where;
    expect(where).toEqual({ tokenHash: STORED_HASH });
    expect(where.token).toBeUndefined();
    const body = await res.json();
    expect(body.invite.id).toBe("inv-1");
    expect(body.invite.vaEmail).toBe("va@test.com");
    expect(body.invite.expired).toBe(false);
    expect(body.invite.accepted).toBe(false);
    expect(body.invite.creatorStillEntitled).toBe(true);
  });

  it("404s the STORED digest itself — a leaked DB row is not replayable", async () => {
    const res = await details(STORED_HASH);
    expect(res.status).toBe(404);
  });

  it("404s a garbage token with the SAME body as any other miss (no enumeration)", async () => {
    const garbage = await details("zzzz-not-a-token");
    const leakedHash = await details(STORED_HASH);
    expect(garbage.status).toBe(404);
    expect(leakedHash.status).toBe(404);
    expect(await garbage.json()).toEqual(await leakedHash.json());
  });
});

describe("GET /api/ultra/va-invites/[token] — response minimization", () => {
  it("NEVER exposes the creator email, even when the DB row carries it", async () => {
    const res = await details(RAW_TOKEN);
    const raw = JSON.stringify(await res.json());
    expect(raw).not.toContain(CREATOR_EMAIL);
    expect(raw).not.toContain("creator-secret");
    // Creator object is name-only.
    const body = JSON.parse(raw) as {
      invite: { creator: Record<string, unknown> };
    };
    expect(body.invite.creator).toEqual({ name: "Cleo Creator" });
  });

  it("asks Prisma for creator {name + the effective-plan inputs} ONLY — email never even queried", async () => {
    await details(RAW_TOKEN);
    const include = mockFindUnique.mock.calls[0][0].include as {
      creator: { select: Record<string, boolean> };
    };
    // Spec Q17 widened this select from `{ name, plan }` to `{ name,
    // ...EFFECTIVE_PLAN_SELECT }`: the gate resolves the EFFECTIVE plan now, so
    // it needs the trial/subscription columns too. `email` is still absent —
    // that is the minimization this test exists for.
    expect(include.creator.select).toEqual({
      name: true,
      plan: true,
      trialEndsAt: true,
      stripeSubscriptionId: true,
      trialDecisionMade: true,
    });
    expect(include.creator.select).not.toHaveProperty("email");
  });

  it("never echoes token material or internal creatorUserId in the body", async () => {
    const res = await details(RAW_TOKEN);
    const raw = JSON.stringify(await res.json());
    expect(raw).not.toContain(STORED_HASH);
    expect(raw).not.toContain(RAW_TOKEN);
    expect(raw).not.toContain("creator-1");
  });
});

describe("GET /api/ultra/va-invites/[token] — state flags for the landing page", () => {
  it("flags an EXPIRED invite (expired:true) instead of a fake-valid response", async () => {
    mockFindUnique.mockResolvedValue({
      ...dbRow,
      expiresAt: new Date(Date.now() - 1000),
    });
    const res = await details(RAW_TOKEN);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.invite.expired).toBe(true);
  });

  it("flags an ACCEPTED invite and a creator whose entitlement lapsed", async () => {
    mockFindUnique.mockResolvedValue({
      ...dbRow,
      acceptedAt: new Date("2026-07-05T00:00:00Z"),
      creator: {
        name: "Cleo Creator",
        // Column still reads MAX; the trial lapsed with no decision, so
        // `effectivePlan` resolves FREE and the invite must show as dead.
        plan: "MAX",
        trialEndsAt: new Date(Date.now() - 86_400_000),
        stripeSubscriptionId: null,
        trialDecisionMade: false,
        email: CREATOR_EMAIL,
      },
    });
    const res = await details(RAW_TOKEN);
    const body = await res.json();
    expect(body.invite.accepted).toBe(true);
    expect(body.invite.creatorStillEntitled).toBe(false);
    expect(JSON.stringify(body)).not.toContain(CREATOR_EMAIL);
  });
});
