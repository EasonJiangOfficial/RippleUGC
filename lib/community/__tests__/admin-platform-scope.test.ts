// @vitest-environment jsdom
/**
 * lib/community/admin-platform-scope.ts — the two client-side signals that
 * tell requireOrgLeader() "this is the ADMIN panel's Editor Course/Roadmap
 * surface, resolve the platform org, not whatever org this account leads":
 *
 *  1. pathname === "/admin" (the two tabs themselves).
 *  2. a carried-through query param, for a page reached by a REAL navigation
 *     OFF /admin — the hole an external review found: resource creation
 *     lives on /community/resources, which the pathname check alone can
 *     never recognise as "admin intent" (see withAdminPlatformScopeParam).
 */
import { afterEach, describe, expect, it } from "vitest";
import {
  ADMIN_PLATFORM_SCOPE_HEADER,
  ADMIN_PLATFORM_SCOPE_QUERY_PARAM,
  adminPlatformScopeHeader,
  pathnameIsAdminPlatformSurface,
  searchIsAdminPlatformSurface,
  withAdminPlatformScopeParam,
} from "@/lib/community/admin-platform-scope";

afterEach(() => {
  window.history.pushState({}, "", "/");
});

describe("pathnameIsAdminPlatformSurface", () => {
  it("true under /admin", () => {
    expect(pathnameIsAdminPlatformSurface("/admin")).toBe(true);
  });
  it("false for a real org's own dashboard", () => {
    expect(pathnameIsAdminPlatformSurface("/community/course")).toBe(false);
    expect(pathnameIsAdminPlatformSurface("/brand/roadmap")).toBe(false);
  });
  it("false for null/undefined", () => {
    expect(pathnameIsAdminPlatformSurface(null)).toBe(false);
    expect(pathnameIsAdminPlatformSurface(undefined)).toBe(false);
  });
});

describe("searchIsAdminPlatformSurface", () => {
  it("true when the carry-through param is exactly \"1\"", () => {
    expect(searchIsAdminPlatformSurface("?adminPlatformScope=1")).toBe(true);
  });
  it("false when absent, empty, or any other value", () => {
    expect(searchIsAdminPlatformSurface("")).toBe(false);
    expect(searchIsAdminPlatformSurface(null)).toBe(false);
    expect(searchIsAdminPlatformSurface("?folderId=abc")).toBe(false);
    expect(searchIsAdminPlatformSurface("?adminPlatformScope=true")).toBe(false);
  });
});

describe("withAdminPlatformScopeParam", () => {
  it("appends the param when the link is generated FROM the admin surface", () => {
    expect(withAdminPlatformScopeParam("/community/resources", "/admin")).toBe(
      "/community/resources?adminPlatformScope=1",
    );
  });
  it("leaves a real leader's own link untouched", () => {
    expect(withAdminPlatformScopeParam("/community/resources", "/community/course")).toBe(
      "/community/resources",
    );
    expect(withAdminPlatformScopeParam("/brand/resources", "/brand/roadmap")).toBe(
      "/brand/resources",
    );
  });
  it("uses & when the href already has a query string", () => {
    expect(
      withAdminPlatformScopeParam("/community/resources?x=1", "/admin"),
    ).toBe("/community/resources?x=1&adminPlatformScope=1");
  });
});

describe("adminPlatformScopeHeader — the actual signal every fetch attaches", () => {
  it("attaches the header on the admin surface itself (pathname)", () => {
    window.history.pushState({}, "", "/admin");
    expect(adminPlatformScopeHeader()).toEqual({ [ADMIN_PLATFORM_SCOPE_HEADER]: "1" });
  });

  it("attaches the header on a page reached by carry-through (query param) — THE FIX for the resource-creation hole", () => {
    window.history.pushState({}, "", `/community/resources?${ADMIN_PLATFORM_SCOPE_QUERY_PARAM}=1`);
    expect(adminPlatformScopeHeader()).toEqual({ [ADMIN_PLATFORM_SCOPE_HEADER]: "1" });
  });

  it("attaches nothing for a real leader's own /community/resources visit (no param)", () => {
    window.history.pushState({}, "", "/community/resources");
    expect(adminPlatformScopeHeader()).toEqual({});
  });

  it("attaches nothing on /brand/resources without the param either", () => {
    window.history.pushState({}, "", "/brand/resources");
    expect(adminPlatformScopeHeader()).toEqual({});
  });
});
