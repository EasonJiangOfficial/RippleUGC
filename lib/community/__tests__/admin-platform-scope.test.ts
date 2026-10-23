// @vitest-environment jsdom
/**
 * lib/community/admin-platform-scope.ts — the client-side signal that tells
 * requireOrgLeader() "this is the ADMIN panel's Editor Course/Roadmap/
 * Resources surface, resolve the platform org, not whatever org this
 * account leads": `window.location.pathname` starts with `/admin`.
 *
 * TWO prior shapes of this signal (a header sent only from the two original
 * tabs, then a query param carried across a navigation to
 * /community/resources) were each found incomplete by external review — see
 * the module docblock. Both replaced the fragile-carry-through design with a
 * THIRD admin tab (Editor Resources) so there is no navigation left to carry
 * a signal across: `pathname` stays `/admin` for the tab's whole lifetime.
 * These tests pin the (now sufficient) pathname-only signal directly.
 */
import { afterEach, describe, expect, it } from "vitest";
import {
  ADMIN_PLATFORM_SCOPE_HEADER,
  adminPlatformScopeHeader,
  pathnameIsAdminPlatformSurface,
} from "@/lib/community/admin-platform-scope";

afterEach(() => {
  window.history.pushState({}, "", "/");
});

describe("pathnameIsAdminPlatformSurface", () => {
  it("true under /admin", () => {
    expect(pathnameIsAdminPlatformSurface("/admin")).toBe(true);
  });
  it("true regardless of which admin tab is active (?tab= is a query param, pathname is still /admin)", () => {
    expect(pathnameIsAdminPlatformSurface("/admin")).toBe(true);
  });
  it("false for a real org's own dashboard", () => {
    expect(pathnameIsAdminPlatformSurface("/community/course")).toBe(false);
    expect(pathnameIsAdminPlatformSurface("/community/resources")).toBe(false);
    expect(pathnameIsAdminPlatformSurface("/brand/roadmap")).toBe(false);
  });
  it("false for null/undefined", () => {
    expect(pathnameIsAdminPlatformSurface(null)).toBe(false);
    expect(pathnameIsAdminPlatformSurface(undefined)).toBe(false);
  });
});

describe("adminPlatformScopeHeader — the actual signal every fetch attaches", () => {
  it("attaches the header anywhere under /admin, independent of the ?tab= value", () => {
    window.history.pushState({}, "", "/admin?tab=editor-resources");
    expect(adminPlatformScopeHeader()).toEqual({ [ADMIN_PLATFORM_SCOPE_HEADER]: "1" });
  });

  it("attaches nothing for a real leader's own /community/resources visit", () => {
    window.history.pushState({}, "", "/community/resources");
    expect(adminPlatformScopeHeader()).toEqual({});
  });

  it("attaches nothing on /brand/resources", () => {
    window.history.pushState({}, "", "/brand/resources");
    expect(adminPlatformScopeHeader()).toEqual({});
  });

  it("keeps attaching the header across repeated calls with no state change — nothing to lose by construction", () => {
    window.history.pushState({}, "", "/admin?tab=editor-resources");
    // Simulates N in-page actions (open a folder, create a resource, ...):
    // each is just another call to this function against the same URL.
    for (let i = 0; i < 5; i++) {
      expect(adminPlatformScopeHeader()).toEqual({ [ADMIN_PLATFORM_SCOPE_HEADER]: "1" });
    }
  });
});
