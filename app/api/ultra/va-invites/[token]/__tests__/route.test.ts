import { describe, it, expect, vi, beforeEach } from "vitest";
import { createHash } from "crypto";
import {
  activeTrialPlanFields,
  ENTITLED_PRO_PLAN_FIELDS,
} from "@/lib/va/__tests__/fixtures/managed-fulfilment";

const mockPrisma = vi.hoisted(() => ({
  vaInvite: { findUnique: vi.fn() },
}));

vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));

import { GET } from "../route";

const RAW_TOKEN = "rawEmailedToken_abc123";
const RAW_TOKEN_HASH = createHash("sha256")
  .update(RAW_TOKEN, "utf8")
  .digest("hex");

function ctx(token: string) {
  return { params: Promise.resolve({ token }) };
}

const dbInvite = {
  id: "inv1",
  vaEmail: "va@test.com",
  expiresAt: new Date(Date.now() + 86400000),
  acceptedAt: null,
  // ENTITLEMENT (spec Q17): a paying MAX creator, resolved via effectivePlan.
  creator: {
    name: "Creator Name",
    plan: "MAX",
    trialEndsAt: null,
    stripeSubscriptionId: "sub_live",
    trialDecisionMade: true,
  },
};

beforeEach(() => {
  vi.clearAllMocks();
  // The mock DB only answers to the BACKFILLED/STORED hash — exactly how the
  // unique tokenHash index behaves. A route querying by raw token gets null.
  mockPrisma.vaInvite.findUnique.mockImplementation(
    async (args: { where: { tokenHash?: string; token?: string } }) =>
      args.where.tokenHash === RAW_TOKEN_HASH ? dbInvite : null,
  );
});

describe("GET /api/ultra/va-invites/[token]", () => {
  it("looks up by SHA-256 of the URL token, never by the raw value", async () => {
    const res = await GET(new Request("http://localhost"), ctx(RAW_TOKEN));
    expect(res.status).toBe(200);
    const where = mockPrisma.vaInvite.findUnique.mock.calls[0][0].where;
    expect(where).toEqual({ tokenHash: RAW_TOKEN_HASH });
    expect(where.token).toBeUndefined();
  });

  it("keeps an OUTSTANDING pre-migration emailed link working (backfilled hash)", async () => {
    // The row above simulates the migration backfill: tokenHash =
    // encode(sha256(convert_to(token,'UTF8')),'hex') of the raw token that is
    // still sitting in a 7-day-old invite email. Accepting the same raw URL
    // token must resolve to that row.
    const res = await GET(new Request("http://localhost"), ctx(RAW_TOKEN));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.invite.id).toBe("inv1");
  });

  it("404s an unknown / forged token", async () => {
    const res = await GET(new Request("http://localhost"), ctx("forged-token"));
    expect(res.status).toBe(404);
  });

  it("404s the STORED hash itself (a DB leak is not replayable)", async () => {
    // Presenting the digest from a leaked DB row must NOT resolve — the route
    // hashes the input again, so only the raw preimage works.
    const res = await GET(new Request("http://localhost"), ctx(RAW_TOKEN_HASH));
    expect(res.status).toBe(404);
  });

  it("never returns the creator email (minimized details)", async () => {
    const res = await GET(new Request("http://localhost"), ctx(RAW_TOKEN));
    const body = await res.json();
    expect(body.invite.creator).toEqual({ name: "Creator Name" });
    expect(body.invite.creator.email).toBeUndefined();
    // The query itself never selects the creator's email.
    const include = mockPrisma.vaInvite.findUnique.mock.calls[0][0].include;
    expect(include.creator.select.email).toBeUndefined();
  });

  it("flags an expired invite", async () => {
    mockPrisma.vaInvite.findUnique.mockResolvedValue({
      ...dbInvite,
      expiresAt: new Date(Date.now() - 1000),
    });
    const res = await GET(new Request("http://localhost"), ctx(RAW_TOKEN));
    const body = await res.json();
    expect(body.invite.expired).toBe(true);
  });

  it("a creator on an ACTIVE TRIAL is NOT creatorStillEntitled (a trial would give away real human labour)", async () => {
    mockPrisma.vaInvite.findUnique.mockResolvedValue({
      ...dbInvite,
      creator: { name: "Trial Creator", ...activeTrialPlanFields() },
    });
    const res = await GET(new Request("http://localhost"), ctx(RAW_TOKEN));
    const body = await res.json();
    expect(body.invite.creatorStillEntitled).toBe(false);
  });

  it("a genuinely paid PRO creator is still creatorStillEntitled (control)", async () => {
    mockPrisma.vaInvite.findUnique.mockResolvedValue({
      ...dbInvite,
      creator: { name: "Pro Creator", ...ENTITLED_PRO_PLAN_FIELDS },
    });
    const res = await GET(new Request("http://localhost"), ctx(RAW_TOKEN));
    const body = await res.json();
    expect(body.invite.creatorStillEntitled).toBe(true);
  });

  it("flags accepted + a creator whose entitlement lapsed", async () => {
    mockPrisma.vaInvite.findUnique.mockResolvedValue({
      ...dbInvite,
      acceptedAt: new Date(),
      creator: {
        name: "Creator Name",
        // Column still MAX; lapsed undecided trial → effectivePlan FREE.
        plan: "MAX",
        trialEndsAt: new Date(Date.now() - 86_400_000),
        stripeSubscriptionId: null,
        trialDecisionMade: false,
      },
    });
    const res = await GET(new Request("http://localhost"), ctx(RAW_TOKEN));
    const body = await res.json();
    expect(body.invite.accepted).toBe(true);
    expect(body.invite.creatorStillEntitled).toBe(false);
  });
});
