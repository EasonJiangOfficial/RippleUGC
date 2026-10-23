/**
 * PAGES AS THE HIGHER-LEVEL THING — the three walls, and the dead password gate.
 *
 * Owner (2026-08-27): *"pages as a higher level thing in case I dont want some
 * admins to see certain pages entirely"*.
 *
 * Wall 1 — middleware, edge, token-only, denial-only. Stops a partner loading
 *          the /admin/escrow/<brandId> break-glass SHELL.
 * Wall 2 — app/admin/escrow/layout.tsx, a server guard that re-reads the row.
 * Wall 3 — the routes (route-guard-map.test.ts).
 *
 * Plus: the password gate that made this whole feature unreachable is gone. It
 * only ever became true from a 200 on `GET /api/admin` (full admin only) or
 * from `POST /api/admin`, an endpoint that was DELETED and is a permanent 405.
 */
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import {
  adminSurfaceForPath,
  grantedSurfaces,
  scopedAdminTabs,
  PARTNER_PRESET,
  sanitizeGrants,
} from "@/lib/admin/surfaces";

const ROOT = process.cwd();
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), "utf8");

describe("the middleware wall", () => {
  const src = read("middleware.ts");

  it("denies a scoped admin on any /admin path its grants do not claim", () => {
    expect(src).toContain("adminSurfaceForPath(pathname)");
    expect(src).toContain("grantedSurfaces(token.adminCapabilities)");
    expect(src).toContain('surface === null || !allowed.includes(surface)');
    // Full admins are excluded from the whole block.
    expect(src).toContain('isAdminPage && (token.adminRole as string | undefined) !== "ADMIN"');
  });

  it("is only about PAGES — /api/admin is gated by its routes, not by pathname", () => {
    // A path→surface rule on the API would be a second, drifting map.
    expect(src).not.toContain("adminSurfaceForPath(pathname) && isAdminApi");
  });

  it("the decision it makes, on the real registry", () => {
    // A partner holding only the partner preset.
    const held = grantedSurfaces([...PARTNER_PRESET]);
    expect(held).not.toContain("escrow");
    expect(adminSurfaceForPath("/admin/escrow/brand-123")).toBe("escrow");
    expect(held.includes(adminSurfaceForPath("/admin/escrow/brand-123")!)).toBe(false);

    // With the grant, the same path is allowed.
    const withEscrow = grantedSurfaces([...PARTNER_PRESET, "page:escrow"]);
    expect(withEscrow.includes("escrow")).toBe(true);

    // An UNCLAIMED /admin path denies everyone scoped — fail closed.
    expect(adminSurfaceForPath("/admin/some-future-page")).toBeNull();
  });
});

describe("the escrow server guard (wall 2)", () => {
  const src = read("app/admin/escrow/layout.tsx");

  it("redirects anyone without page:escrow, and is a SERVER component", () => {
    expect(src).toContain('hasAdminGrant("page:escrow")');
    expect(src).toContain('redirect("/admin")');
    expect(src).not.toContain('"use client"');
  });
});

describe("tab visibility is derived from the granted pages", () => {
  // Spec change 2026-10-21: boosted posting ended and the Boosted accounts and
  // Partner calls tabs with it. The grants still parse; they open no tab.
  it("the partner preset opens no tab any more", () => {
    expect(scopedAdminTabs([...PARTNER_PRESET])).toEqual([]);
  });

  it("legacy capability strings open no tab any more", () => {
    expect(
      scopedAdminTabs(["BOOSTED_CAMPAIGNS", "SOCIAL_ACCOUNTS", "PARTNER_CALLS"]),
    ).toEqual([]);
  });

  it("holding an ACTION but not its PAGE shows nothing", () => {
    expect(sanitizeGrants(["boosted-accounts.attach"])).toEqual([]);
    expect(scopedAdminTabs(["boosted-accounts.attach"])).toEqual([]);
  });

  it("an escrow-only admin sees exactly the Escrow tab", () => {
    expect(scopedAdminTabs(["page:escrow"])).toEqual(["escrow"]);
    expect(scopedAdminTabs(["page:escrow", "page:refresh-tags"])).toEqual([
      "escrow",
    ]);
  });

  // SPEC CHANGE 2026-10-23: the credit calculator is deleted with plan credits.
  it("a stored calculator grant is dropped (the calculator is gone)", () => {
    expect(sanitizeGrants(["page:credit-calculator"])).toEqual([]);
    expect(scopedAdminTabs(["page:credit-calculator"])).toEqual([]);
  });
});

describe("the dead password gate is gone", () => {
  const src = read("app/admin/page.tsx");

  it("no password field, no handleLogin, no POST to /api/admin", () => {
    expect(src).not.toContain('type="password"');
    // `handleLoginAs` (impersonation) is a different thing and stays.
    expect(src).not.toContain("const handleLogin =");
    expect(src).not.toContain("setAuthenticated");
    expect(/method:\s*"POST"[\s\S]{0,200}\/api\/admin"/.test(src)).toBe(false);
  });

  it("access is read off the session instead", () => {
    expect(src).toContain("const canSeeAdmin = isFullAdmin || grants.length > 0");
    // And the nav is never rendered before the session resolves.
    expect(src).toContain('sessionStatus === "loading"');
  });

  it("the data loaders are gated so a scoped admin fires no 403-ing requests", () => {
    // `canLoadStats`, not `canStats`: GET /api/admin is
    // requireAdminAny(["page:stats", "page:manage"]) now, because the Manage
    // tab's brand and creator lists ride in the same response as the Stats
    // tiles. Gating the FETCH on page:stats alone left a page:manage admin's
    // Manage tab permanently empty. Still a gate, just the route's real one.
    expect(src).toContain("const canLoadStats = canStats || canManage;");
    expect(src).toContain("if (canLoadStats) loadStats();");
    expect(src).toContain("if (canSettings) loadSettings();");
    expect(src).toContain("canManage && effectiveTab === \"manage\"");
  });
});
