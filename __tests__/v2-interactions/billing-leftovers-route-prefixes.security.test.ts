/**
 * V2 leftovers — `/billing` belongs in CREATOR_ROUTE_PREFIXES.
 *
 * A flagged dual-account editor reaches the creator plan page.
 * A member-only brand owner does not. Stripe money APIs stay closed.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

process.env.NEXTAUTH_SECRET = "test-secret-for-billing-leftover-prefixes";

const mockGetToken = vi.hoisted(() => vi.fn());
vi.mock("next-auth/jwt", () => ({
  getToken: (...args: unknown[]) => mockGetToken(...args),
}));

import { middleware } from "@/middleware";

const EDITOR = {
  role: "CREATOR",
  teamMemberships: [{ role: "EDITOR", orgType: "BRAND" }],
};

function req(path: string, method = "GET"): NextRequest {
  return new NextRequest(`http://localhost${path}`, { method });
}

function prefixesFromMiddlewareSource(): string[] {
  const src = readFileSync(
    fileURLToPath(new URL("../../middleware.ts", import.meta.url)),
    "utf8",
  );
  const block = src.match(
    /const CREATOR_ROUTE_PREFIXES = \[([\s\S]*?)\];/,
  );
  if (!block) throw new Error("CREATOR_ROUTE_PREFIXES not found");
  return [...block[1].matchAll(/"(\/[^"]+)"/g)].map((m) => m[1]);
}

beforeEach(() => {
  mockGetToken.mockReset();
});

describe("CREATOR_ROUTE_PREFIXES leftover — /billing is a creator page", () => {
  it("lists /billing next to the other creator page prefixes", () => {
    const prefixes = prefixesFromMiddlewareSource();
    expect(prefixes).toContain("/billing");
    expect(prefixes).toContain("/dashboard");
    expect(prefixes).toContain("/deals");
    expect(prefixes).not.toContain("/brand/dashboard");
    expect(prefixes).not.toContain("/editor");
  });
});

describe("dual-account editor /billing", () => {
  it("flagged editor reaches GET /billing (plan gates deep-link here)", async () => {
    mockGetToken.mockResolvedValue({ ...EDITOR, isCreatorEnabled: true });
    const res = await middleware(req("/billing"));
    expect(res.headers.get("location")).toBeNull();
    expect(res.status).toBe(200);
  });

  it("flagged editor reaches a /billing?from=gate deep link", async () => {
    mockGetToken.mockResolvedValue({ ...EDITOR, isCreatorEnabled: true });
    const res = await middleware(req("/billing?from=gate"));
    expect(res.headers.get("location")).toBeNull();
    expect(res.status).toBe(200);
  });

  it("flag still does not open Stripe checkout or portal", async () => {
    mockGetToken.mockResolvedValue({ ...EDITOR, isCreatorEnabled: true });
    for (const path of ["/api/stripe/checkout", "/api/stripe/portal"]) {
      const res = await middleware(req(path, "POST"));
      expect(res.status, path).toBe(403);
    }
  });
});

describe("member-only — no billing", () => {
  it("unflagged brand owner is ejected from /billing to /brand/dashboard", async () => {
    mockGetToken.mockResolvedValue({ role: "BRAND" });
    const res = await middleware(req("/billing"));
    expect(res.status).toBe(307);
    expect(res.headers.get("location") ?? "").toContain("/brand/dashboard");
  });

  it("unflagged brand owner is ejected from /billing/success too", async () => {
    mockGetToken.mockResolvedValue({ role: "BRAND" });
    const res = await middleware(req("/billing/success"));
    expect(res.status).toBe(307);
    expect(res.headers.get("location") ?? "").toContain("/brand/dashboard");
  });

  it("unflagged editor is bounced from /billing to /editor", async () => {
    mockGetToken.mockResolvedValue(EDITOR);
    const res = await middleware(req("/billing"));
    expect(res.status).toBeGreaterThanOrEqual(300);
    expect(res.status).toBeLessThan(400);
    expect(new URL(res.headers.get("location") ?? "", "http://localhost").pathname).toBe(
      "/editor",
    );
  });
});
