/**
 * Integration tests for POST /api/marketplace/creators/[slug]/inquiries — the
 * marketplace's only PUBLIC write surface.
 *
 * Pinned (the route docblock's defense ordering + privacy contract):
 *  - Honeypot: a non-empty `website` field → fake 202, nothing persisted.
 *  - Rate limits: any of the three layers tripping → 429 + Retry-After; no write.
 *  - The email rate-limit key is a HASH of the email, never the raw email.
 *  - Zod validation: a bad body → 400 before any write.
 *  - A valid body → 201 and the response NEVER echoes the submitted message.
 *  - A submit-time 404 (unlisted/unclaimed/missing slug) passes through as 404.
 *
 * The REAL inquiry module runs (real inquiryInputSchema + real hmac for the
 * email key) over a mocked `@/lib/prisma`; only `@/lib/rate-limit` is mocked so
 * the test can drive allowed/denied per layer. `@/lib/notification-service` is
 * mocked to a no-op so the fire-and-forget notify never touches a real DB.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

// ─── Mocks ─────────────────────────────────────────────────────────────────

const mockPrisma = vi.hoisted(() => ({
  user: { findFirst: vi.fn() },
  portfolio: { findFirst: vi.fn() },
  creatorInquiry: { create: vi.fn() },
}));
vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));

const mockCreateNotification = vi.hoisted(() => vi.fn());
vi.mock("@/lib/notification-service", () => ({
  createNotification: (args: unknown) => mockCreateNotification(args),
}));

// Rate limit: default ALLOW all layers; getClientIp returns a fixed test IP.
const mockCheckRateLimit = vi.hoisted(() => vi.fn());
const mockGetClientIp = vi.hoisted(() => vi.fn());
vi.mock("@/lib/rate-limit", () => ({
  checkRateLimit: (key: string, opts: unknown) => mockCheckRateLimit(key, opts),
  getClientIp: (req: unknown) => mockGetClientIp(req),
}));

import { POST } from "@/app/api/marketplace/creators/[slug]/inquiries/route";
import { hmac } from "@/lib/marketplace/inquiry";

const SECRET = "test-nextauth-secret-for-route";

const allowed = { allowed: true, remaining: 9, retryAfterSec: 0 };
const denied = { allowed: false, remaining: 0, retryAfterSec: 42 };

function postReq(body: unknown): NextRequest {
  return new NextRequest(
    "http://localhost/api/marketplace/creators/katie/inquiries",
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: typeof body === "string" ? body : JSON.stringify(body),
    },
  );
}

const params = (slug = "katie") => ({ params: Promise.resolve({ slug }) });

const validBody = {
  fromName: "Jane Brand",
  fromEmail: "Jane@Brand.com",
  fromBrand: "Acme",
  message: "We'd love to collaborate on a campaign with you soon.",
};

beforeEach(() => {
  vi.clearAllMocks();
  process.env.NEXTAUTH_SECRET = SECRET;
  mockCheckRateLimit.mockResolvedValue(allowed);
  mockGetClientIp.mockReturnValue("203.0.113.9");
  mockCreateNotification.mockResolvedValue({ ok: true });
  // Default: slug resolves on User.marketplaceSlug; a live Portfolio exists
  // because CreatorInquiry.portfolioId is required.
  mockPrisma.user.findFirst.mockResolvedValue({ id: "creator-1" });
  mockPrisma.portfolio.findFirst.mockResolvedValue({
    id: "portfolio-1",
    userId: "creator-1",
  });
  mockPrisma.creatorInquiry.create.mockResolvedValue({ id: "inq-1" });
});

// ─── Bad JSON ─────────────────────────────────────────────────────────────────

describe("POST inquiries · malformed body", () => {
  it("400s on invalid JSON and writes nothing", async () => {
    const res = await POST(postReq("{not json"), params());
    expect(res.status).toBe(400);
    expect(mockPrisma.creatorInquiry.create).not.toHaveBeenCalled();
  });
});

// ─── Honeypot ─────────────────────────────────────────────────────────────────

describe("POST inquiries · honeypot", () => {
  it("returns a fake 202 and persists nothing when `website` is filled", async () => {
    const res = await POST(
      postReq({ ...validBody, website: "http://spam.example" }),
      params(),
    );
    expect(res.status).toBe(202);
    expect(mockPrisma.creatorInquiry.create).not.toHaveBeenCalled();
    // Honeypot trips BEFORE rate limiting, too.
    expect(mockCheckRateLimit).not.toHaveBeenCalled();
  });

  it("a blank/whitespace `website` is NOT treated as a bot (proceeds normally)", async () => {
    const res = await POST(postReq({ ...validBody, website: "   " }), params());
    expect(res.status).toBe(201);
    expect(mockPrisma.creatorInquiry.create).toHaveBeenCalledTimes(1);
  });
});

// ─── Rate limiting ────────────────────────────────────────────────────────────

describe("POST inquiries · rate limiting", () => {
  it("429s with a Retry-After header when ANY layer denies, and writes nothing", async () => {
    // Deny the second (ip+slug) layer specifically.
    mockCheckRateLimit
      .mockResolvedValueOnce(allowed)
      .mockResolvedValueOnce(denied)
      .mockResolvedValueOnce(allowed);
    const res = await POST(postReq(validBody), params());
    expect(res.status).toBe(429);
    expect(res.headers.get("Retry-After")).toBe("42");
    expect(mockPrisma.creatorInquiry.create).not.toHaveBeenCalled();
  });

  it("429s when the per-IP layer denies", async () => {
    mockCheckRateLimit.mockResolvedValueOnce(denied);
    const res = await POST(postReq(validBody), params());
    expect(res.status).toBe(429);
  });

  it("derives the email rate-limit key from a HASH of the email — never the raw email", async () => {
    await POST(postReq(validBody), params());
    const keys = mockCheckRateLimit.mock.calls.map((c) => c[0] as string);
    // No layer key may contain the raw (lowercased) email.
    const lowered = validBody.fromEmail.toLowerCase();
    for (const k of keys) {
      expect(k).not.toContain(lowered);
      expect(k).not.toContain(validBody.fromEmail);
    }
    // The email layer key embeds hmac(lowercased email).
    const emailKey = keys.find((k) => k.startsWith("inq:email:"));
    expect(emailKey).toBeDefined();
    expect(emailKey).toContain(hmac(lowered));
  });

  it("keys the per-IP layers off the resolved client IP", async () => {
    await POST(postReq(validBody), params());
    const keys = mockCheckRateLimit.mock.calls.map((c) => c[0] as string);
    expect(keys).toContain("inq:ip:203.0.113.9");
    expect(keys).toContain("inq:ipslug:203.0.113.9:katie");
  });
});

// ─── Validation ───────────────────────────────────────────────────────────────

describe("POST inquiries · validation", () => {
  it("400s on an invalid body (short message) and does not write", async () => {
    const res = await POST(
      postReq({ ...validBody, message: "short" }),
      params(),
    );
    expect(res.status).toBe(400);
    expect(mockPrisma.creatorInquiry.create).not.toHaveBeenCalled();
  });

  it("400s on a missing required field (no fromEmail)", async () => {
    const { fromEmail: _omit, ...noEmail } = validBody;
    void _omit;
    const res = await POST(postReq(noEmail), params());
    expect(res.status).toBe(400);
  });
});

// ─── Happy path (no echo) ─────────────────────────────────────────────────────

describe("POST inquiries · success", () => {
  it("201s on a valid submission and persists the inquiry", async () => {
    const res = await POST(postReq(validBody), params());
    expect(res.status).toBe(201);
    expect(mockPrisma.creatorInquiry.create).toHaveBeenCalledTimes(1);
  });

  it("NEVER echoes the submitted message back in the response", async () => {
    const res = await POST(postReq(validBody), params());
    const text = await res.text();
    expect(text).not.toContain(validBody.message);
    expect(text).not.toContain(validBody.fromName);
    expect(text).not.toContain(validBody.fromEmail);
    expect(JSON.parse(text)).toEqual({ ok: true });
  });
});

// ─── 404 passthrough ──────────────────────────────────────────────────────────

describe("POST inquiries · submit 404 passthrough", () => {
  it("passes a submit-time 404 (unlisted/unclaimed/missing) through as 404", async () => {
    mockPrisma.user.findFirst.mockResolvedValue(null);
    mockPrisma.portfolio.findFirst.mockResolvedValue(null);
    const res = await POST(postReq(validBody), params("ghost"));
    expect(res.status).toBe(404);
    const body = await res.json();
    expect(body.error).toBeTruthy();
    expect(mockPrisma.creatorInquiry.create).not.toHaveBeenCalled();
  });
});
