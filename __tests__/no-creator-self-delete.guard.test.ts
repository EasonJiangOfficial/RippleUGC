/**
 * SOURCE GUARD — a creator cannot delete their own account.
 *
 * Owner ruling 2026-09-03, verbatim: "Just get rid of the account deletion
 * feature in its entirety. Creators shouldn't be able to delete their accounts
 * by themselves."
 *
 * The self-service route `app/api/user/delete/route.ts` and the settings
 * Danger Zone that called it are gone. Nothing here restates what the ADMIN
 * paths do: `app/api/admin/users`, `app/api/admin/brands` and the brand-owner
 * `app/api/brand/delete` still call `lib/user-delete.ts`, and their own suites
 * cover them. This file only pins that the CREATOR-side surface stays absent,
 * because no runtime test can assert the absence of a route.
 *
 * Replaces `app/api/user/delete/__tests__/route.test.ts`, which was pure
 * route-wiring for the deleted handler. The library behaviour it sat on top of
 * is covered by lib/__tests__/user-delete*.test.ts, which are untouched.
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it, expect } from "vitest";

const REPO_ROOT = process.cwd();

const ADMIN_AND_BRAND_DELETE_ROUTES = [
  "app/api/admin/users/route.ts",
  "app/api/admin/brands/route.ts",
  "app/api/brand/delete/route.ts",
];

describe("creator self-delete is gone", () => {
  it("no route file serves /api/user/delete", () => {
    expect(existsSync(join(REPO_ROOT, "app", "api", "user", "delete"))).toBe(
      false,
    );
  });

  it("the admin and brand delete paths survive, still on the guarded library", () => {
    for (const route of ADMIN_AND_BRAND_DELETE_ROUTES) {
      expect(
        existsSync(join(REPO_ROOT, route)),
        `${route} must survive: support and data-protection requests need it`,
      ).toBe(true);
      expect(
        readFileSync(join(REPO_ROOT, route), "utf8"),
        `${route} must call deleteUserPreservingFinancials, not a raw delete`,
      ).toContain("deleteUserPreservingFinancials");
    }
  });

  it("the creator settings surface has no delete control and no call to the old route", () => {
    const src = readFileSync(
      join(REPO_ROOT, "components", "settings", "CreatorSettingsSections.tsx"),
      "utf8",
    );
    expect(src).not.toContain("/api/user/delete");
    expect(src).not.toContain("Delete Account");
    expect(src).not.toContain("Danger Zone");
    // The support pointer that replaced it is the repo's existing pattern.
    expect(src).toContain('href="/support"');
  });
});
