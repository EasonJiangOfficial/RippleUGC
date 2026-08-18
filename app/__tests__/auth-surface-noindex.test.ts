import { readFileSync } from "node:fs";
import { describe, it, expect } from "vitest";
import nextConfig from "@/next.config";

/**
 * Auth-surface noindex hardening (Google Safe Browsing "deceptive pages"
 * classification incident, 2026-07-16). The flagged sample URLs were all
 * auth/account pages (/, /login, /register, /settings, /api/auth/callback/...).
 * These tests pin the three noindex mechanisms so a regression can't silently
 * make the auth surface crawlable/indexable again:
 *
 *  1. next.config headers() emits X-Robots-Tag: noindex on /api/auth/* (plus
 *     Referrer-Policy: no-referrer so the OAuth one-time code never leaks via
 *     Referer) and X-Robots-Tag: noindex on the auth/account pages.
 *  2. Each auth/account layout exports metadata.robots.index === false.
 *  3. public/robots.txt disallows /login and /register.
 */

type NextHeader = { key: string; value: string };
type NextHeaderRule = { source: string; headers: NextHeader[] };

async function getHeaderRules(): Promise<NextHeaderRule[]> {
  // next.config's headers() is declared async and returns the rule array.
  const rules = await nextConfig.headers!();
  return rules as NextHeaderRule[];
}

function findRule(rules: NextHeaderRule[], source: string): NextHeaderRule | undefined {
  return rules.find((r) => r.source === source);
}

function headerValue(rule: NextHeaderRule | undefined, key: string): string | undefined {
  return rule?.headers.find((h) => h.key.toLowerCase() === key.toLowerCase())?.value;
}

describe("next.config headers() — auth surface noindex", () => {
  it("emits X-Robots-Tag: noindex, nofollow on EVERY /api/:path* route", async () => {
    // Widened from /api/auth/:path* on 2026-08-14: Safe Browsing flagged the
    // site a second time and the samples included /api/oauth/google-drive/
    // callback, an OAuth callback outside the NextAuth namespace. The broad
    // rule covers /api/auth/* too, so the narrow one no longer carries it.
    const rules = await getHeaderRules();
    const rule = findRule(rules, "/api/:path*");
    expect(rule, "expected an /api/:path* header rule").toBeDefined();
    expect(headerValue(rule, "X-Robots-Tag")).toBe("noindex, nofollow");
  });

  it("sets Referrer-Policy: no-referrer on /api/auth/:path* so the OAuth code can't leak via Referer", async () => {
    const rules = await getHeaderRules();
    const rule = findRule(rules, "/api/auth/:path*");
    expect(headerValue(rule, "Referrer-Policy")).toBe("no-referrer");
  });

  it("orders the no-referrer /api/auth rule AFTER the site-wide /(.*) rule so no-referrer wins", async () => {
    const rules = await getHeaderRules();
    const siteWideIdx = rules.findIndex((r) => r.source === "/(.*)");
    const authIdx = rules.findIndex((r) => r.source === "/api/auth/:path*");
    expect(siteWideIdx).toBeGreaterThanOrEqual(0);
    expect(authIdx).toBeGreaterThan(siteWideIdx);
  });

  it("keeps the site-wide securityHeaders rule intact (X-Frame-Options DENY still present)", async () => {
    const rules = await getHeaderRules();
    const siteWide = findRule(rules, "/(.*)");
    expect(headerValue(siteWide, "X-Frame-Options")).toBe("DENY");
  });

  it.each([
    "/login",
    "/login/:path*",
    "/register",
    "/verify-email",
    "/settings",
    "/settings/:path*",
  ])("emits X-Robots-Tag noindex on %s", async (source) => {
    const rules = await getHeaderRules();
    const rule = findRule(rules, source);
    expect(rule, `expected a header rule for ${source}`).toBeDefined();
    expect(headerValue(rule, "X-Robots-Tag")).toContain("noindex");
  });
});

describe("auth/account layout metadata is noindex", () => {
  it.each([
    ["@/app/login/layout", "/login"],
    ["@/app/register/layout", "/register"],
    ["@/app/verify-email/layout", "/verify-email"],
    ["@/app/settings/layout", "/settings"],
    ["@/app/login/brand/layout", "/login/brand"],
  ])("%s exports metadata.robots.index === false", async (mod) => {
    const { metadata } = (await import(mod)) as {
      metadata: { robots?: { index?: boolean } };
    };
    expect(metadata).toBeDefined();
    expect(metadata.robots).toBeDefined();
    expect(metadata.robots!.index).toBe(false);
  });
});

describe("public/robots.txt disallows the auth pages", () => {
  const robots = readFileSync(
    new URL("../../public/robots.txt", import.meta.url),
    "utf8",
  );

  it("disallows /login", () => {
    expect(robots).toMatch(/^Disallow: \/login$/m);
  });

  it("disallows /register", () => {
    expect(robots).toMatch(/^Disallow: \/register$/m);
  });

  it("disallows /verify-email", () => {
    expect(robots).toMatch(/^Disallow: \/verify-email$/m);
  });

  it("still disallows /settings and /api/", () => {
    expect(robots).toMatch(/^Disallow: \/settings$/m);
    expect(robots).toMatch(/^Disallow: \/api\/$/m);
  });
});

describe("next.config rewrites() — creator deals URLs", () => {
  it("rewrites /deals and /deals/new onto the campaigns pages", async () => {
    const rules = (await nextConfig.rewrites!()) as Array<{
      source: string;
      destination: string;
    }>;
    const bySource = Object.fromEntries(rules.map((r) => [r.source, r.destination]));
    expect(bySource["/deals"]).toBe("/campaigns");
    expect(bySource["/deals/new"]).toBe("/campaigns/new");
    expect(bySource["/deals/join"]).toBe("/campaigns/join");
    expect(bySource["/deals/:id"]).toBe("/campaigns/:id");
  });
});
