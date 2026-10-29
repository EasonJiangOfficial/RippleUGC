/**
 * Signup repair — S1 ([object Object] on a weak password) and S3 (the chosen
 * tier is dropped, everyone silently lands on MAX) at the register boundary.
 *
 * S1: `parsed.error.flatten().fieldErrors` is an OBJECT. The client does
 * `throw new Error(data.error)`, so the FIRST form in the product renders the
 * literal string "[object Object]" for the most ordinary mistake there is — a
 * password under 8 characters. The server must hand back a human sentence.
 *
 * S3: the landing cards all link to a bare `/register`, and the route
 * hard-writes `plan: "MAX"`. The route must ACCEPT a tier, VALIDATE it against
 * the real sold-tier list, and echo the validated value back so the client can
 * route to it — while leaving the account FREE until acceptance, because a query param must
 * never be able to grant a tier nobody paid for.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { NextRequest } from "next/server";
import { SOLD_TIERS } from "@/lib/pricing-display";

const mockPrisma = vi.hoisted(() => ({
  user: { findUnique: vi.fn(), create: vi.fn(), update: vi.fn() },
}));
const mockCheckRateLimit = vi.hoisted(() => vi.fn());

vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));
vi.mock("@/lib/rate-limit", () => ({
  checkRateLimit: (...a: unknown[]) => mockCheckRateLimit(...a),
  getClientIp: (req: Request) => req.headers.get("x-real-ip") ?? "unknown",
}));
vi.mock("bcryptjs", () => ({
  default: { hash: vi.fn().mockResolvedValue("hashed-pw") },
}));
vi.mock("@/lib/notifications", () => ({
  sendVerificationEmail: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("@/lib/referral/attribution", () => ({
  attributeSignup: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("@/lib/referral/cookie", () => ({
  hashIp: () => "hashed-ip",
  readReferralCodeFromRequest: () => null,
}));

const grantTrialCredits = vi.hoisted(() => vi.fn());
vi.mock("@/lib/credits", () => ({ grantTrialCredits }));

import { POST } from "@/app/api/auth/register/route";

function req(body: Record<string, unknown>, ip = "9.9.9.9") {
  return new NextRequest("http://localhost/api/auth/register", {
    method: "POST",
    headers: { "content-type": "application/json", "x-real-ip": ip },
    body: JSON.stringify(body),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  mockCheckRateLimit.mockResolvedValue({ allowed: true });
  mockPrisma.user.findUnique.mockResolvedValue(null);
  mockPrisma.user.create.mockResolvedValue({ id: "u1" });
  mockPrisma.user.update.mockResolvedValue({ id: "u1" });
});

describe("S1 — validation errors are human-readable strings", () => {
  it("returns a STRING for a short password, not an object", async () => {
    const res = await POST(
      req({ email: "a@b.com", password: "short", name: "A" }),
    );
    expect(res.status).toBe(400);
    const data = await res.json();

    // The actual defect: `new Error(data.error)` on the client stringifies an
    // object to "[object Object]".
    expect(typeof data.error).toBe("string");
    expect(String(data.error)).not.toContain("[object Object]");
    expect(data.error).toMatch(/8 characters/i);
  });

  it("keeps the structured field data under a separate key", async () => {
    const res = await POST(req({ email: "not-an-email", password: "short" }));
    const data = await res.json();
    expect(typeof data.error).toBe("string");
    expect(data.fieldErrors).toBeTypeOf("object");
    expect(data.fieldErrors.email?.length).toBeGreaterThan(0);
  });

  it("never renders an object for ANY invalid field", async () => {
    for (const body of [
      { email: "a@b.com", password: "1234567" },
      { email: "nope", password: "password123" },
      { email: "a@b.com", password: "password123", name: "" },
    ]) {
      const data = await (await POST(req(body))).json();
      expect(typeof data.error, JSON.stringify(body)).toBe("string");
    }
  });
});

describe("S3 — the chosen tier is carried and validated, never granted", () => {
  it("echoes back a valid tier so the client can route to it", async () => {
    const res = await POST(
      req({ email: "a@b.com", password: "password123", plan: "max" }),
    );
    expect(res.status).toBe(200);
    expect((await res.json()).plan).toBe("max");
  });

  // SPEC CHANGE 2026-10-23 (owner: "make sure lite plan is still a thing"):
  // this said a ?plan=lite is validated away because Lite was off sale
  // (2026-10-21). Lite is a sold tier again, so it is echoed like Pro and Max.
  it("echoes lite — it is a sold tier again", async () => {
    const res = await POST(
      req({ email: "a@b.com", password: "password123", plan: "lite" }),
    );
    expect(res.status).toBe(200);
    expect((await res.json()).plan).toBe("lite");
  });

  it("accepts the tier case-insensitively (landing keys vs checkout ids)", async () => {
    const res = await POST(
      req({ email: "a@b.com", password: "password123", plan: "PRO" }),
    );
    expect((await res.json()).plan).toBe("pro");
  });

  it("defaults to no tier when absent", async () => {
    const res = await POST(req({ email: "a@b.com", password: "password123" }));
    expect(res.status).toBe(200);
    expect((await res.json()).plan).toBeNull();
  });

  it("REJECTS a tier that is not a real sold tier", async () => {
    for (const bogus of ["ULTRA", "FREE", "enterprise", "../admin", ""]) {
      const res = await POST(
        req({ email: "a@b.com", password: "password123", plan: bogus }),
      );
      const data = await res.json();
      // Either a 400 with a human string, or silently ignored — but NEVER
      // reflected back as a routable tier.
      if (res.status === 200) expect(data.plan).toBeNull();
      else expect(typeof data.error).toBe("string");
    }
  });

  it("the query param CANNOT grant a plan — the row stays FREE until acceptance", async () => {
    await POST(req({ email: "a@b.com", password: "password123", plan: "max" }));
    const written = mockPrisma.user.create.mock.calls[0][0].data;
    expect(written.plan).toBe("FREE");
    expect(written.trialEndsAt).toBeNull();
  });

  it("choosing LITE does not grant an unpaid entitlement", async () => {
    await POST(req({ email: "a@b.com", password: "password123", plan: "lite" }));
    const written = mockPrisma.user.create.mock.calls[0][0].data;
    // Honouring the CHOICE must not become honouring an unpaid TIER — and it
    // must not start a trial before the user chooses it either.
    expect(written.plan).toBe("FREE");
  });

  it("the accepted set is exactly the real sold-tier list", async () => {
    for (const tier of SOLD_TIERS) {
      const res = await POST(
        req({ email: "a@b.com", password: "password123", plan: tier }),
      );
      expect((await res.json()).plan).toBe(tier);
    }
  });
});


describe("new creator Decide offer", () => {
  beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(new Date("2026-09-07T06:55:00.000Z")); });
  afterEach(() => vi.useRealTimers());
  it("offers every new email creator at midnight Pacific while waiting for trial acceptance", async () => {
    const res = await POST(req({ email: "new@example.com", password: "password123", plan: "pro" }));
    expect(res.status).toBe(200);
    const data = mockPrisma.user.create.mock.calls[0][0].data;
    expect(data.creatorTrialOfferAt).toEqual(new Date("2026-09-07T07:00:00.000Z"));
    expect(data.plan).toBe("FREE");
    expect(grantTrialCredits).not.toHaveBeenCalled();
    expect(data.trialEndsAt).toBeNull();
    expect(data.stripeSubscriptionId).toBeUndefined();
    expect(data.creatorTrialAcceptedAt).toBeUndefined();
    expect(data.creatorTrialCompletedAt).toBeUndefined();
  });
  it("does not reset the offer or decisions on unverified retries", async () => {
    mockPrisma.user.findUnique.mockResolvedValue({ id: "existing", emailVerified: false, creatorTrialOfferAt: new Date("2026-09-07T07:00:00Z"), creatorTrialAcceptedAt: new Date("2026-09-08Z"), creatorTrialCompletedAt: new Date("2026-09-09Z") });
    await POST(req({ email: "existing@example.com", password: "password123", plan: "max" }));
    const data = mockPrisma.user.update.mock.calls[0][0].data;
    expect(data.plan).toBeUndefined();
    expect(data.trialEndsAt).toBeUndefined();
    expect(grantTrialCredits).not.toHaveBeenCalled();
    expect(data.creatorTrialOfferAt).toBeUndefined();
    expect(data.creatorTrialAcceptedAt).toBeUndefined();
    expect(data.creatorTrialCompletedAt).toBeUndefined();
    expect(mockPrisma.user.create).not.toHaveBeenCalled();
  });
});
