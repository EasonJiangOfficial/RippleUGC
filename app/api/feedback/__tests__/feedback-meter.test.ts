/**
 * app/api/feedback — cost-dashboard metering (PR #898 S3). Feedback is
 * user-initiated → a booked send is attributed to the session user. The email
 * send (and now the meter) ride the route's existing fire-and-forget promise,
 * so tests flush microtasks via vi.waitFor. Resend/prisma/session/meter mocked.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const mocks = vi.hoisted(() => ({
  send: vi.fn(),
  meterUsage: vi.fn(),
  checkRateLimit: vi.fn(),
  requireSession: vi.fn(),
  prisma: {
    user: { findUnique: vi.fn() },
    scheduledPost: { count: vi.fn() },
    video: { count: vi.fn() },
    connectedAccount: { count: vi.fn() },
    campaign: { count: vi.fn() },
    debugRequest: { create: vi.fn() },
  },
}));

vi.mock("resend", () => ({
  // Must be a real constructor — the route does `new Resend(...)`.
  Resend: class {
    emails = { send: (...a: unknown[]) => mocks.send(...a) };
  },
}));
vi.mock("@/lib/email/providers", () => ({ resolveFromAddress: () => "owner@rippleugc.com" }));
vi.mock("@/lib/rate-limit", () => ({
  checkRateLimit: (...a: unknown[]) => mocks.checkRateLimit(...a),
  getClientIp: () => "1.2.3.4",
}));
vi.mock("@/lib/session", () => ({ requireSession: (...a: unknown[]) => mocks.requireSession(...a) }));
vi.mock("@/lib/prisma", () => ({ prisma: mocks.prisma }));
vi.mock("@/lib/usage/meter", () => ({ meterUsage: (...a: unknown[]) => mocks.meterUsage(...a) }));

import { POST } from "@/app/api/feedback/route";

function req(body: unknown): NextRequest {
  return new NextRequest("http://localhost/api/feedback", {
    method: "POST",
    body: JSON.stringify(body),
    headers: { "Content-Type": "application/json" },
  });
}

const VALID = {
  errorMessage: "Something broke",
  timestamp: new Date().toISOString(),
  pageUrl: "https://app.rippleugc.com/dashboard",
  userAgent: "Mozilla/5.0",
  userNote: "please help",
  errorLogs: [],
};

beforeEach(() => {
  mocks.send.mockReset().mockResolvedValue({ data: { id: "email_1" }, error: null });
  mocks.meterUsage.mockReset().mockResolvedValue({ ok: true });
  mocks.checkRateLimit.mockReset().mockResolvedValue({ allowed: true });
  mocks.requireSession.mockReset().mockResolvedValue({
    userId: "u-42",
    session: { user: { email: "u@x.com", name: "You" } },
    error: null,
  });
  mocks.prisma.user.findUnique.mockReset().mockResolvedValue({ plan: "PRO", createdAt: new Date() });
  mocks.prisma.scheduledPost.count.mockReset().mockResolvedValue(1);
  mocks.prisma.video.count.mockReset().mockResolvedValue(0);
  mocks.prisma.connectedAccount.count.mockReset().mockResolvedValue(0);
  mocks.prisma.campaign.count.mockReset().mockResolvedValue(0);
  mocks.prisma.debugRequest.create.mockReset().mockResolvedValue({ id: "dbg_abc123" });
});

async function flush() {
  // Let the fire-and-forget send().then(meter) chain settle.
  for (let i = 0; i < 5; i++) await Promise.resolve();
  await new Promise((r) => setTimeout(r, 0));
}

describe("POST /api/feedback — metering", () => {
  it("books exactly one email send attributed to the SESSION USER (user:<id>) after a successful send", async () => {
    const res = await POST(req(VALID));
    expect(res.status).toBe(200);
    await vi.waitFor(() => expect(mocks.meterUsage).toHaveBeenCalledTimes(1));
    expect(mocks.meterUsage).toHaveBeenCalledWith(
      expect.objectContaining({
        attributionKey: "user:u-42",
        userId: "u-42",
        provider: "email",
        operation: "send",
        unit: "send",
        quantity: 1,
      }),
    );
    expect(mocks.meterUsage.mock.calls[0][0].occurredAt).toBeInstanceOf(Date);
    expect(mocks.send.mock.calls[0][0].html).toContain(">Unsubscribe</a>");
    expect(mocks.send.mock.calls[0][0].html).toContain("/settings#emails");
  });

  it("books NOTHING when Resend resolves with an error (no real send happened)", async () => {
    mocks.send.mockResolvedValueOnce({ data: null, error: { message: "bounced" } });
    const res = await POST(req(VALID));
    expect(res.status).toBe(200);
    await flush();
    expect(mocks.meterUsage).not.toHaveBeenCalled();
  });

  it("books NOTHING when the send promise REJECTS (network error) — the .catch path never meters", async () => {
    mocks.send.mockRejectedValueOnce(new Error("network down"));
    const res = await POST(req(VALID));
    expect(res.status).toBe(200);
    await flush();
    expect(mocks.meterUsage).not.toHaveBeenCalled();
  });

  it("an unauthenticated request never reaches the provider or the meter", async () => {
    mocks.requireSession.mockResolvedValueOnce({
      userId: null,
      session: null,
      error: new Response("Unauthorized", { status: 401 }),
    });
    await POST(req(VALID));
    expect(mocks.send).not.toHaveBeenCalled();
    expect(mocks.meterUsage).not.toHaveBeenCalled();
  });

  it("a meterUsage rejection does not surface as an unhandled rejection out of POST (endpoint already responded)", async () => {
    mocks.meterUsage.mockRejectedValueOnce(new Error("meter down"));
    const res = await POST(req(VALID));
    expect(res.status).toBe(200);
    await flush(); // the .catch swallows it — no throw escapes
  });
});
