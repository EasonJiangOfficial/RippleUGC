/**
 * Unit tests for lib/org/preview-role-cookie.ts — the signed cookie for the
 * read-only "Preview as a team-member role" session.
 *
 * jose runs LIVE with a test NEXTAUTH_SECRET (no mocks) — these pin the actual
 * cryptographic behavior: sign→verify roundtrip; tampered/malformed/absent →
 * null (never throws); and CROSS-SYSTEM NON-INTERFERENCE — a View-as
 * (`rc_impersonate`) or admin act-as token (same secret, same HS256) does NOT
 * verify as a preview-role claim, because the preview cookie pins a distinct
 * JWT audience.
 */
import { describe, it, expect } from "vitest";

process.env.NEXTAUTH_SECRET = "test-secret-for-preview-role-tests";

import {
  PREVIEW_ROLE_COOKIE,
  PREVIEW_ROLE_EXIT_PATH,
  PREVIEW_ROLE_MAX_AGE_SEC,
  isPreviewRole,
  signPreviewRoleToken,
  verifyPreviewRoleToken,
  type PreviewRoleClaim,
} from "@/lib/org/preview-role-cookie";
import {
  IMPERSONATION_COOKIE,
  signImpersonationToken,
} from "@/lib/community/cookie";
import {
  ADMIN_IMPERSONATION_COOKIE,
  signAdminImpersonationToken,
} from "@/lib/admin/impersonation-cookie";

const CLAIM: PreviewRoleClaim = {
  previewId: "preview-row-1",
  orgId: "org-1",
  orgKind: "brand",
  role: "MANAGER",
  targetUserId: "member-1",
};

describe("lib/org/preview-role-cookie", () => {
  it("uses a cookie name distinct from BOTH impersonation cookies", () => {
    expect(PREVIEW_ROLE_COOKIE).toBe("rc_preview_role");
    expect(PREVIEW_ROLE_COOKIE).not.toBe(IMPERSONATION_COOKIE);
    expect(PREVIEW_ROLE_COOKIE).not.toBe(ADMIN_IMPERSONATION_COOKIE);
  });

  it("exposes the exit path and a short (30m) lifetime", () => {
    expect(PREVIEW_ROLE_EXIT_PATH).toBe("/api/org/preview-role/exit");
    expect(PREVIEW_ROLE_MAX_AGE_SEC).toBe(30 * 60);
  });

  it("isPreviewRole accepts only non-owner seat roles", () => {
    for (const r of ["MANAGER", "HEAD_EDITOR", "EDITOR", "VA"]) {
      expect(isPreviewRole(r)).toBe(true);
    }
    for (const r of ["OWNER", "owner", "", "ADMIN", 42, null, undefined]) {
      expect(isPreviewRole(r)).toBe(false);
    }
  });

  it("round-trips a claim through sign → verify", async () => {
    const token = await signPreviewRoleToken(CLAIM);
    expect(await verifyPreviewRoleToken(token)).toEqual(CLAIM);
  });

  it("returns null for absent / malformed tokens (never throws)", async () => {
    expect(await verifyPreviewRoleToken(undefined)).toBeNull();
    expect(await verifyPreviewRoleToken(null)).toBeNull();
    expect(await verifyPreviewRoleToken("")).toBeNull();
    expect(await verifyPreviewRoleToken("not.a.jwt")).toBeNull();
    expect(await verifyPreviewRoleToken("garbage")).toBeNull();
  });

  it("returns null when the claim carries an OWNER (or unknown) role", async () => {
    // Hand-mint a token whose role is OWNER by signing a doctored claim shape.
    const forged = await signPreviewRoleToken({
      ...CLAIM,
      // @ts-expect-error deliberately invalid role to prove verify rejects it
      role: "OWNER",
    });
    expect(await verifyPreviewRoleToken(forged)).toBeNull();
  });

  it("CROSS-SYSTEM: a View-as token does NOT verify as a preview-role claim", async () => {
    const viewAs = await signImpersonationToken({
      sessionId: "s",
      leaderId: "org-1",
      creatorId: "creator-1",
    });
    expect(await verifyPreviewRoleToken(viewAs)).toBeNull();
    expect(IMPERSONATION_COOKIE).not.toBe(PREVIEW_ROLE_COOKIE);
  });

  it("CROSS-SYSTEM: an admin act-as token does NOT verify as a preview-role claim", async () => {
    const adminToken = await signAdminImpersonationToken({
      sessionId: "s",
      adminId: "admin-1",
      targetUserId: "target-1",
    });
    expect(await verifyPreviewRoleToken(adminToken)).toBeNull();
  });
});
