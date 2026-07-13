/**
 * Tests for POST/DELETE /api/accounts/[id]/cookies. This route had ZERO
 * try/catch before the tranche-1 JSON error boundary sweep — an uncaught
 * Prisma throw (e.g. mid-update) would have produced a bodyless response.
 * Covers ownership scoping, cookie-schema validation, and the boundary's
 * 500 mapping when the underlying Prisma update rejects.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const mocks = vi.hoisted(() => ({
  prisma: {
    connectedAccount: { findFirst: vi.fn(), update: vi.fn() },
  },
  requireSession: vi.fn(),
  encrypt: vi.fn((s: string) => `enc:${s}`),
}));

vi.mock("@/lib/prisma", () => ({ prisma: mocks.prisma }));
vi.mock("@/lib/session", () => ({ requireSession: mocks.requireSession }));
vi.mock("@/lib/encrypt", () => ({
  encrypt: mocks.encrypt,
  decrypt: vi.fn((s: string) => s.replace(/^enc:/, "")),
}));

import { POST, DELETE } from "../route";

const USER = "user-1";
const ACCOUNT_ID = "acct-1";

function account(overrides: Partial<{ platform: string }> = {}) {
  return {
    id: ACCOUNT_ID,
    userId: USER,
    platform: overrides.platform ?? "INSTAGRAM",
    browserCookies: null,
    cookieLinkedAt: null,
    cookieExpiresAt: null,
  };
}

function validCookiesBody() {
  return {
    cookies: [
      { name: "sessionid", value: "abc123", domain: ".instagram.com" },
    ],
  };
}

function postReq(body?: unknown, raw?: string) {
  return new NextRequest(`http://localhost/api/accounts/${ACCOUNT_ID}/cookies`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: raw !== undefined ? raw : body !== undefined ? JSON.stringify(body) : undefined,
  });
}

function deleteReq() {
  return new NextRequest(`http://localhost/api/accounts/${ACCOUNT_ID}/cookies`, {
    method: "DELETE",
  });
}

function params(id = ACCOUNT_ID) {
  return { params: Promise.resolve({ id }) };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.requireSession.mockResolvedValue({ userId: USER, error: null });
  mocks.prisma.connectedAccount.findFirst.mockResolvedValue(account());
  mocks.prisma.connectedAccount.update.mockResolvedValue({});
});

describe("POST /api/accounts/[id]/cookies", () => {
  it("saves cookies for an account the caller owns (200)", async () => {
    const res = await POST(postReq(validCookiesBody()), params());
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toEqual({
      success: true,
      cookieCount: 1,
      expiresAt: expect.any(String),
      daysUntilExpiry: 90,
    });
    expect(mocks.encrypt).toHaveBeenCalled();
    expect(mocks.prisma.connectedAccount.update).toHaveBeenCalledWith({
      where: { id: ACCOUNT_ID },
      data: expect.objectContaining({
        // zod applies the schema's `path` default ("/") before encryption.
        browserCookies:
          "enc:" +
          JSON.stringify([{ ...validCookiesBody().cookies[0], path: "/" }]),
      }),
    });
  });

  it("returns 404 when the account doesn't exist or isn't owned by the caller (IDOR guard)", async () => {
    mocks.prisma.connectedAccount.findFirst.mockResolvedValue(null);
    const res = await POST(postReq(validCookiesBody()), params());
    expect(res.status).toBe(404);
    expect(mocks.prisma.connectedAccount.update).not.toHaveBeenCalled();
  });

  it("returns 400 on malformed JSON (the route's own guard, not parseJsonBody)", async () => {
    const res = await POST(postReq(undefined, "{not valid json"), params());
    expect(res.status).toBe(400);
    await expect(res.json()).resolves.toEqual({ error: "Invalid JSON" });
  });

  it("returns 400 when cookies array is empty", async () => {
    const res = await POST(postReq({ cookies: [] }), params());
    expect(res.status).toBe(400);
  });

  it("returns 400 when a cookie value exceeds the max length", async () => {
    const res = await POST(
      postReq({ cookies: [{ name: "x", value: "a".repeat(5000), domain: "d" }] }),
      params(),
    );
    expect(res.status).toBe(400);
  });

  it("MUTATION-TARGET: maps a rejected Prisma update to 500 with a generic JSON body, never an empty one", async () => {
    const consoleErrorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    mocks.prisma.connectedAccount.update.mockRejectedValue(
      new Error("relation \"connected_account\" does not exist"),
    );

    const res = await POST(postReq(validCookiesBody()), params());

    expect(res.status).toBe(500);
    await expect(res.json()).resolves.toEqual({ error: "Internal server error" });
    expect(consoleErrorSpy).toHaveBeenCalled();

    consoleErrorSpy.mockRestore();
  });
});

describe("DELETE /api/accounts/[id]/cookies", () => {
  it("clears cookies for an account the caller owns (200)", async () => {
    const res = await DELETE(deleteReq(), params());
    expect(res.status).toBe(200);
    expect(mocks.prisma.connectedAccount.update).toHaveBeenCalledWith({
      where: { id: ACCOUNT_ID },
      data: { browserCookies: null, cookieLinkedAt: null, cookieExpiresAt: null },
    });
  });

  it("returns 404 for an account not owned by the caller", async () => {
    mocks.prisma.connectedAccount.findFirst.mockResolvedValue(null);
    const res = await DELETE(deleteReq(), params());
    expect(res.status).toBe(404);
    expect(mocks.prisma.connectedAccount.update).not.toHaveBeenCalled();
  });

  it("MUTATION-TARGET: maps a rejected Prisma update to 500, never a bodyless response", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    mocks.prisma.connectedAccount.update.mockRejectedValue(new Error("db down"));

    const res = await DELETE(deleteReq(), params());

    expect(res.status).toBe(500);
    await expect(res.json()).resolves.toEqual({ error: "Internal server error" });
  });
});
