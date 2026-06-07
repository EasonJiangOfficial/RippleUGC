/**
 * Unit tests for lib/community/cookie.ts — signed impersonation-cookie helpers.
 *
 * The cookie value is a jose HS256 JWT signed with NEXTAUTH_SECRET. We exercise
 * the real jose round-trip (sign → verify) plus the never-throws failure modes:
 * absent token, wrong-secret/tampered token, malformed payload, expired token.
 * NEXTAUTH_SECRET is set before importing so secretKey() resolves.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { SignJWT } from "jose";

process.env.NEXTAUTH_SECRET = "test-secret-for-community-cookie-tests";

import {
  IMPERSONATION_COOKIE,
  IMPERSONATION_MAX_AGE_SEC,
  signImpersonationToken,
  verifyImpersonationToken,
} from "@/lib/community/cookie";
import type { ImpersonationClaim } from "@/lib/community/types";

const CLAIM: ImpersonationClaim = {
  sessionId: "sess-1",
  leaderId: "leader-1",
  creatorId: "creator-1",
};

describe("lib/community/cookie", () => {
  describe("constants", () => {
    it("exposes the rc_impersonate cookie name", () => {
      expect(IMPERSONATION_COOKIE).toBe("rc_impersonate");
    });

    it("uses a 2h max-age", () => {
      expect(IMPERSONATION_MAX_AGE_SEC).toBe(2 * 60 * 60);
    });
  });

  describe("sign + verify round-trip", () => {
    it("signs a claim and verifies back the same fields", async () => {
      const token = await signImpersonationToken(CLAIM);
      expect(typeof token).toBe("string");
      // Compact JWS has 3 dot-separated segments.
      expect(token.split(".")).toHaveLength(3);

      const decoded = await verifyImpersonationToken(token);
      expect(decoded).toEqual(CLAIM);
    });
  });

  describe("verifyImpersonationToken — never throws, returns null on failure", () => {
    it("returns null for an undefined token", async () => {
      await expect(verifyImpersonationToken(undefined)).resolves.toBeNull();
    });

    it("returns null for a null token", async () => {
      await expect(verifyImpersonationToken(null)).resolves.toBeNull();
    });

    it("returns null for an empty string", async () => {
      await expect(verifyImpersonationToken("")).resolves.toBeNull();
    });

    it("returns null for a garbage / non-JWT string", async () => {
      await expect(verifyImpersonationToken("not-a-jwt")).resolves.toBeNull();
    });

    it("returns null for a token signed with a different secret (tampered)", async () => {
      const forged = await new SignJWT({ ...CLAIM })
        .setProtectedHeader({ alg: "HS256" })
        .setIssuedAt()
        .setExpirationTime("2h")
        .sign(new TextEncoder().encode("a-totally-different-secret"));

      await expect(verifyImpersonationToken(forged)).resolves.toBeNull();
    });

    it("returns null when a required claim field is missing/non-string", async () => {
      const secret = new TextEncoder().encode(process.env.NEXTAUTH_SECRET);
      const partial = await new SignJWT({
        sessionId: "sess-1",
        leaderId: "leader-1",
        // creatorId omitted on purpose
      })
        .setProtectedHeader({ alg: "HS256" })
        .setIssuedAt()
        .setExpirationTime("2h")
        .sign(secret);

      await expect(verifyImpersonationToken(partial)).resolves.toBeNull();
    });

    it("returns null for an expired token", async () => {
      const secret = new TextEncoder().encode(process.env.NEXTAUTH_SECRET);
      const expired = await new SignJWT({ ...CLAIM })
        .setProtectedHeader({ alg: "HS256" })
        .setIssuedAt(Math.floor(Date.now() / 1000) - 7200)
        .setExpirationTime(Math.floor(Date.now() / 1000) - 3600) // 1h in the past
        .sign(secret);

      await expect(verifyImpersonationToken(expired)).resolves.toBeNull();
    });
  });

  describe("missing NEXTAUTH_SECRET", () => {
    const original = process.env.NEXTAUTH_SECRET;

    beforeEach(() => {
      delete process.env.NEXTAUTH_SECRET;
    });

    afterEach(() => {
      process.env.NEXTAUTH_SECRET = original;
    });

    it("signing throws a clear error when the secret is unset", async () => {
      await expect(signImpersonationToken(CLAIM)).rejects.toThrow(
        /NEXTAUTH_SECRET/,
      );
    });
  });
});
