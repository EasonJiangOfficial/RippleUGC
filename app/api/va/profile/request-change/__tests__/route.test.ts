/**
 * app/api/va/profile/request-change/__tests__/route.test.ts
 *
 * ADVERSARIAL coverage for the NOTIFY-ONLY VA shift-change request (Inc 5, §2.4).
 * The bug this pins: a MALFORMED non-empty JSON body must NEVER be silently
 * coerced to {} and then notify the admin with a bogus "success". We prove:
 *   - malformed non-empty body → 400 "Invalid JSON", and NO admin notification,
 *   - a valid JSON body that violates the schema → 400, and NO notification,
 *   - an EMPTY (or whitespace) body is allowed → 200 and notifies with defaults,
 *   - a valid body → 200 and notifies with the VA's message quoted,
 *   - the JSON check happens BEFORE any notification side effect.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const mockRequireVa = vi.hoisted(() => vi.fn());
vi.mock("@/lib/va/auth", () => ({ requireVa: () => mockRequireVa() }));

const mockCheckRateLimit = vi.hoisted(() => vi.fn());
vi.mock("@/lib/rate-limit", () => ({
  checkRateLimit: (...a: unknown[]) => mockCheckRateLimit(...a),
}));

const mockNotifyAdmins = vi.hoisted(() => vi.fn());
vi.mock("@/lib/notify-admins", () => ({
  notifyAdminsInApp: (...a: unknown[]) => mockNotifyAdmins(...a),
}));

const mockUserFindUnique = vi.hoisted(() => vi.fn());
vi.mock("@/lib/prisma", () => ({
  prisma: { user: { findUnique: (...a: unknown[]) => mockUserFindUnique(...a) } },
}));

import { POST } from "../route";

function req(body?: string): Request {
  return new Request("http://localhost/api/va/profile/request-change", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body,
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  mockRequireVa.mockResolvedValue({ vaUserId: "va-1", error: null });
  mockCheckRateLimit.mockResolvedValue({ allowed: true });
  mockNotifyAdmins.mockResolvedValue(undefined);
  mockUserFindUnique.mockResolvedValue({ name: "Val VA", email: "val@x.com" });
});

describe("POST /api/va/profile/request-change — malformed JSON", () => {
  it("rejects a malformed NON-EMPTY body with 400 and does NOT notify admins", async () => {
    const res = await POST(req("{ not: valid json"));
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "Invalid JSON" });
    expect(mockNotifyAdmins).not.toHaveBeenCalled();
  });

  it("rejects a truncated JSON body with 400 and does NOT notify", async () => {
    const res = await POST(req('{"message": "hi'));
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "Invalid JSON" });
    expect(mockNotifyAdmins).not.toHaveBeenCalled();
  });
});

describe("POST /api/va/profile/request-change — schema violation", () => {
  it("rejects valid JSON of the wrong shape (400) without notifying", async () => {
    // Parses as JSON, but `message` must be a string → zod rejects.
    const res = await POST(req('{"message": 123}'));
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "Invalid request body" });
    expect(mockNotifyAdmins).not.toHaveBeenCalled();
  });
});

describe("POST /api/va/profile/request-change — empty body allowed", () => {
  it("treats an empty body as {} → 200 and notifies with the default detail", async () => {
    const res = await POST(req(undefined));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
    expect(mockNotifyAdmins).toHaveBeenCalledTimes(1);
    const arg = mockNotifyAdmins.mock.calls[0][0] as { type: string; body: string };
    expect(arg.type).toBe("VA_SHIFT_CHANGE_REQUEST");
    // No message → the "." default detail, not a quoted string.
    expect(arg.body).toBe("Val VA requested a change to their shift.");
  });

  it("treats a whitespace-only body as {} → 200 and notifies", async () => {
    const res = await POST(req("   \n  "));
    expect(res.status).toBe(200);
    expect(mockNotifyAdmins).toHaveBeenCalledTimes(1);
  });
});

describe("POST /api/va/profile/request-change — valid body", () => {
  it("notifies admins with the VA's message quoted (200)", async () => {
    const res = await POST(req(JSON.stringify({ message: "Move me to nights" })));
    expect(res.status).toBe(200);
    expect(mockNotifyAdmins).toHaveBeenCalledTimes(1);
    const arg = mockNotifyAdmins.mock.calls[0][0] as { body: string };
    expect(arg.body).toBe('Val VA requested a change to their shift: "Move me to nights"');
  });
});

describe("POST /api/va/profile/request-change — actor label never leaks the VA's email", () => {
  it("falls to 'A VA' (never the email) when the VA has no name on file", async () => {
    mockUserFindUnique.mockResolvedValue({ name: null, email: "val@x.com" });
    const res = await POST(req(undefined));
    expect(res.status).toBe(200);
    expect(mockNotifyAdmins).toHaveBeenCalledTimes(1);
    const arg = mockNotifyAdmins.mock.calls[0][0] as { body: string };
    expect(arg.body).toBe("A VA requested a change to their shift.");
    expect(arg.body).not.toContain("val@x.com");
  });
});

describe("POST /api/va/profile/request-change — auth & rate limit gate", () => {
  it("returns the requireVa error and never reads a body or notifies", async () => {
    const { NextResponse } = await import("next/server");
    mockRequireVa.mockResolvedValue({
      vaUserId: null,
      error: NextResponse.json({ error: "VA access required" }, { status: 403 }),
    });
    const res = await POST(req('{"message":"x"}'));
    expect(res.status).toBe(403);
    expect(mockNotifyAdmins).not.toHaveBeenCalled();
  });

  it("returns 429 when rate-limited, before any notification", async () => {
    mockCheckRateLimit.mockResolvedValue({ allowed: false });
    const res = await POST(req(JSON.stringify({ message: "hi" })));
    expect(res.status).toBe(429);
    expect(mockNotifyAdmins).not.toHaveBeenCalled();
  });
});
