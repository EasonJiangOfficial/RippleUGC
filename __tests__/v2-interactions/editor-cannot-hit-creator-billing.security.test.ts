/**
 * An editor cannot hit creator billing.
 *
 * Middleware confines an editor to /editor. /billing and /api/stripe/checkout
 * are creator money surfaces. Even a dual-account flag does not open Stripe.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

process.env.NEXTAUTH_SECRET = "test-secret-for-editor-billing-wall";

const mockGetToken = vi.hoisted(() => vi.fn());
vi.mock("next-auth/jwt", () => ({
  getToken: (...args: unknown[]) => mockGetToken(...args),
}));

import { middleware, config } from "@/middleware";

const EDITOR_TOKEN = {
  role: "CREATOR",
  teamMemberships: [{ role: "EDITOR", orgType: "BRAND" }],
};

function req(method: string, path: string): NextRequest {
  return new NextRequest(`http://localhost${path}`, { method });
}

function matcherHits(pathname: string): boolean {
  return config.matcher.some((pattern) => new RegExp(`^${pattern}$`).test(pathname));
}

beforeEach(() => {
  mockGetToken.mockReset();
  mockGetToken.mockResolvedValue(EDITOR_TOKEN);
});

describe("middleware matcher sees creator billing", () => {
  it("admits /billing and /api/stripe/checkout", () => {
    expect(matcherHits("/billing")).toBe(true);
    expect(matcherHits("/api/stripe/checkout")).toBe(true);
  });
});

describe("an editor cannot open creator billing", () => {
  it("GET /billing bounces to /editor", async () => {
    const res = await middleware(req("GET", "/billing"));
    expect(res.status).toBeGreaterThanOrEqual(300);
    expect(res.status).toBeLessThan(400);
    expect(new URL(res.headers.get("location") ?? "", "http://localhost").pathname).toBe(
      "/editor",
    );
  });

  it("POST /api/stripe/checkout is 403", async () => {
    const res = await middleware(req("POST", "/api/stripe/checkout"));
    expect(res.status).toBe(403);
    const body = (await res.json()) as { error?: string };
    expect(body.error).toMatch(/Forbidden/i);
  });

  it("a dual-account flag still cannot open Stripe checkout", async () => {
    mockGetToken.mockResolvedValue({ ...EDITOR_TOKEN, isCreatorEnabled: true });
    const res = await middleware(req("POST", "/api/stripe/checkout"));
    expect(res.status).toBe(403);
  });

  it("a dual-account flag still cannot open /billing — it is not a creator page prefix", async () => {
    mockGetToken.mockResolvedValue({ ...EDITOR_TOKEN, isCreatorEnabled: true });
    const res = await middleware(req("GET", "/billing"));
    expect(res.status).toBeGreaterThanOrEqual(300);
    expect(res.status).toBeLessThan(400);
    expect(new URL(res.headers.get("location") ?? "", "http://localhost").pathname).toBe(
      "/editor",
    );
  });
});
