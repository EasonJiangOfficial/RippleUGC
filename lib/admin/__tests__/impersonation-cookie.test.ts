/**
 * Unit tests for lib/admin/impersonation-cookie.ts — the signed cookie for the
 * admin "Log in as" (full act-as) session.
 *
 * jose runs LIVE with a test NEXTAUTH_SECRET (no mocks) — these tests pin the
 * actual cryptographic behavior:
 *  - sign → verify roundtrip preserves the claim,
 *  - tampered / malformed / absent tokens verify to null (never throw),
 *  - CROSS-SYSTEM NON-INTERFERENCE: a community "View as" token (same secret,
 *    same HS256) does NOT verify as an admin act-as claim, and an admin token
 *    does not verify as a community claim — the two impersonation systems
 *    must stay fully distinct even at the token layer.
 */
import { describe, it, expect } from "vitest";

process.env.NEXTAUTH_SECRET = "test-secret-for-admin-impersonation-tests";

import {
  ADMIN_IMPERSONATION_COOKIE,
  ADMIN_IMPERSONATION_MAX_AGE_SEC,
  signAdminImpersonationToken,
  verifyAdminImpersonationToken,
} from "@/lib/admin/impersonation-cookie";
import {
  IMPERSONATION_COOKIE,
  signImpersonationToken,
  verifyImpersonationToken,
} from "@/lib/community/cookie";

const CLAIM = {
  sessionId: "row-1",
  adminId: "admin-1",
  targetUserId: "target-1",
};

describe("lib/admin/impersonation-cookie", () => {
  it("uses a cookie name distinct from the community impersonation cookie", () => {
    expect(ADMIN_IMPERSONATION_COOKIE).toBe("admin_impersonation");
    expect(ADMIN_IMPERSONATION_COOKIE).not.toBe(IMPERSONATION_COOKIE);
  });

  it("keeps the session lifetime short (2h)", () => {
    expect(ADMIN_IMPERSONATION_MAX_AGE_SEC).toBe(2 * 60 * 60);
  });

  it("round-trips a claim through sign → verify", async () => {
    const token = await signAdminImpersonationToken(CLAIM);
    const decoded = await verifyAdminImpersonationToken(token);
    expect(decoded).toEqual(CLAIM);
  });

  it("returns null for an absent token", async () => {
    expect(await verifyAdminImpersonationToken(undefined)).toBeNull();
    expect(await verifyAdminImpersonationToken(null)).toBeNull();
    expect(await verifyAdminImpersonationToken("")).toBeNull();
  });

  it("returns null for a malformed token", async () => {
    expect(await verifyAdminImpersonationToken("not.a.jwt")).toBeNull();
    expect(await verifyAdminImpersonationToken("garbage")).toBeNull();
  });

  it("returns null for a tampered token (signature mismatch)", async () => {
    const token = await signAdminImpersonationToken(CLAIM);
    const [header, payload] = token.split(".");
    // Re-sign-free payload swap: same header, altered payload, original sig.
    const forgedPayload = Buffer.from(
      JSON.stringify({
        sessionId: "row-1",
        adminId: "attacker",
        targetUserId: "target-1",
      }),
    ).toString("base64url");
    const forged = `${header}.${forgedPayload}.${token.split(".")[2]}`;
    expect(await verifyAdminImpersonationToken(forged)).toBeNull();
    // Sanity: the untampered token still verifies.
    expect(await verifyAdminImpersonationToken(token)).toEqual(CLAIM);
    expect(payload).not.toBe(forgedPayload);
  });

  it("REJECTS a community 'View as' token replayed as an admin act-as token", async () => {
    // Same secret, same HS256 — but the community token carries
    // leaderId/creatorId and no admin-impersonation audience, so it must not
    // verify here even if an attacker copies it under the admin cookie name.
    const communityToken = await signImpersonationToken({
      sessionId: "row-9",
      leaderId: "leader-1",
      creatorId: "creator-1",
    });
    expect(await verifyAdminImpersonationToken(communityToken)).toBeNull();
  });

  it("admin act-as token does NOT verify as a community 'View as' claim with matching fields", async () => {
    const adminToken = await signAdminImpersonationToken(CLAIM);
    const decoded = await verifyImpersonationToken(adminToken);
    // The community verifier requires leaderId/creatorId string fields, which
    // the admin token does not carry — shape check fails.
    expect(decoded).toBeNull();
  });
});
