/**
 * Creator billing page vs Stripe money APIs.
 *
 * `/billing` is a creator PAGE prefix. A flagged dual-account editor reaches
 * it (plan gates deep-link here). Stripe checkout/portal stay closed — the
 * flag adds the page, not the money APIs.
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

  it("a dual-account flag still cannot open Stripe portal", async () => {
    mockGetToken.mockResolvedValue({ ...EDITOR_TOKEN, isCreatorEnabled: true });
    const res = await middleware(req("POST", "/api/stripe/portal"));
    expect(res.status).toBe(403);
  });
});

describe("dual-account /billing page edges", () => {
  it("editor with two accounts (flagged) reaches GET /billing", async () => {
    mockGetToken.mockResolvedValue({ ...EDITOR_TOKEN, isCreatorEnabled: true });
    const res = await middleware(req("GET", "/billing"));
    expect(res.headers.get("location")).toBeNull();
    expect(res.status).toBe(200);
  });

  it("deep link /billing?from=gate reaches a flagged editor (query does not drop the prefix)", async () => {
    mockGetToken.mockResolvedValue({ ...EDITOR_TOKEN, isCreatorEnabled: true });
    const res = await middleware(req("GET", "/billing?from=gate"));
    expect(res.headers.get("location")).toBeNull();
    expect(res.status).toBe(200);
  });

  it("nested /billing/success reaches a flagged editor (prefix, not exact path)", async () => {
    mockGetToken.mockResolvedValue({ ...EDITOR_TOKEN, isCreatorEnabled: true });
    const res = await middleware(req("GET", "/billing/success"));
    expect(res.headers.get("location")).toBeNull();
    expect(res.status).toBe(200);
  });

  it("creator-only reaches GET /billing (no flag needed)", async () => {
    mockGetToken.mockResolvedValue({ role: "CREATOR" });
    const res = await middleware(req("GET", "/billing"));
    expect(res.headers.get("location")).toBeNull();
    expect(res.status).toBe(200);
  });

  it("member-only brand owner (no flag) is ejected from /billing to /brand/dashboard", async () => {
    mockGetToken.mockResolvedValue({ role: "BRAND" });
    const res = await middleware(req("GET", "/billing"));
    expect(res.status).toBe(307);
    expect(res.headers.get("location") ?? "").toContain("/brand/dashboard");
  });

  it("member-only brand owner is ejected from a /billing deep link too", async () => {
    mockGetToken.mockResolvedValue({ role: "BRAND" });
    const res = await middleware(req("GET", "/billing?from=gate"));
    expect(res.status).toBe(307);
    expect(res.headers.get("location") ?? "").toContain("/brand/dashboard");
  });

  it("unflagged editor is still bounced from /billing to /editor", async () => {
    mockGetToken.mockResolvedValue(EDITOR_TOKEN);
    const res = await middleware(req("GET", "/billing"));
    expect(res.status).toBeGreaterThanOrEqual(300);
    expect(res.status).toBeLessThan(400);
    expect(new URL(res.headers.get("location") ?? "", "http://localhost").pathname).toBe(
      "/editor",
    );
  });

  it("flagged dual-account brand owner reaches /billing", async () => {
    mockGetToken.mockResolvedValue({ role: "BRAND", isCreatorEnabled: true });
    const res = await middleware(req("GET", "/billing"));
    expect(res.headers.get("location")).toBeNull();
    expect(res.status).toBe(200);
  });

  it("flagged VA reaches GET /billing (same page exemption as editor)", async () => {
    mockGetToken.mockResolvedValue({
      role: "CREATOR",
      isCreatorEnabled: true,
      teamMemberships: [{ role: "VA", orgType: "BRAND" }],
    });
    const res = await middleware(req("GET", "/billing"));
    expect(res.headers.get("location")).toBeNull();
    expect(res.status).toBe(200);
  });

  it("anonymous deep link to /billing lands on login with callbackUrl preserved", async () => {
    mockGetToken.mockResolvedValue(null);
    const res = await middleware(req("GET", "/billing?from=gate"));
    expect(res.status).toBe(307);
    const loc = new URL(res.headers.get("location") ?? "", "http://localhost");
    expect(loc.pathname).toBe("/login");
    expect(loc.searchParams.get("callbackUrl")).toBe("/billing?from=gate");
  });
});
