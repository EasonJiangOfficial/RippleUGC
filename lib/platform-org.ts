/**
 * lib/platform-org.ts — the single "Ripple" platform org.
 *
 * Ripple's own in-house staff (editors + VAs) and the creators they manage
 * belong to Ripple itself, NOT to some external brand org — so admin flows that
 * would otherwise require picking a brand instead resolve THIS org.
 *
 * The org rows live in the "User" table (role=BRAND, orgType=BRAND). Exactly
 * ONE row may carry `isPlatformOrg = true` — enforced by a partial unique index
 * (migration 20260710120000_platform_org). This module is the ONLY place that
 * creates or stamps it, so the "which org is Ripple?" decision is centralised.
 *
 * SECURITY: the platform org row is NOT a loginable account. It mirrors the
 * admin create-brand row shape (app/api/admin/brands/route.ts) EXCEPT that its
 * passwordHash is the bcrypt of a cryptographically random secret that is
 * discarded immediately — no one holds the plaintext, so credentials login can
 * never succeed against it.
 */
import crypto from "crypto";
import bcrypt from "bcryptjs";
import { Prisma } from "@prisma/client";
import type { PrismaClient } from "@prisma/client";

/** Same bcrypt cost as the rest of the app (register / admin-brands / staff). */
const BCRYPT_COST = 12;

/** Reserved, non-routable email for the auto-created platform org row. The
 *  `.internal` TLD is not deliverable, reinforcing the non-loginable posture. */
const PLATFORM_ORG_EMAIL = "platform-org@ripple.internal";

/** Display + brand name for the auto-created platform org. */
const PLATFORM_ORG_NAME = "Ripple";

/**
 * A Prisma transaction client OR the base client — every function here accepts
 * whichever the caller has, so an org resolution can commit ATOMICALLY inside a
 * caller's existing transaction (staff-seat write, VA assignment, Ultra approval).
 */
type PrismaLike = Prisma.TransactionClient | PrismaClient;

/** The minimal platform-org shape callers need (its id + its flag). */
export interface PlatformOrg {
  id: string;
  isPlatformOrg: boolean;
}

function isUniqueViolation(err: unknown): boolean {
  if (err instanceof Prisma.PrismaClientKnownRequestError) {
    return err.code === "P2002";
  }
  // Duck-typed fallback (test mocks / raw index violations that surface a
  // `code`), matching the repo convention for staff-provisioning routes.
  if (typeof err === "object" && err !== null && "code" in err) {
    return (err as { code?: unknown }).code === "P2002";
  }
  return false;
}

/**
 * Build a NON-loginable bcrypt hash from a fresh random secret. The plaintext
 * exists only within this call and is never returned, logged, or stored — so
 * the resulting account cannot be signed into with credentials.
 */
async function unusablePasswordHash(): Promise<string> {
  const randomSecret = crypto.randomBytes(32).toString("hex");
  return bcrypt.hash(randomSecret, BCRYPT_COST);
}

/**
 * Resolve THE platform org, creating it lazily on first use.
 *
 *   (a) an org already flagged isPlatformOrg → return it;
 *   (b) else the OLDEST org literally named "Ripple" (role=BRAND, orgType=BRAND,
 *       case-insensitive) → stamp it isPlatformOrg and return it;
 *   (c) else CREATE a fresh "Ripple" org (role=BRAND, orgType=BRAND, flagged,
 *       non-loginable) and return it.
 *
 * Create race: two concurrent first-creations both reach (c); the partial
 * unique index (or the email @unique) lets exactly one win. The loser catches
 * the unique violation and re-reads the winner. (Inside a real Postgres
 * transaction a constraint violation aborts the tx, so the re-read then fails
 * too and the original error propagates for the caller to retry — see the
 * module CONCERNS; in practice the migration backfill makes (c) essentially
 * never run in production.)
 */
export async function getOrCreatePlatformOrg(
  tx: PrismaLike,
): Promise<PlatformOrg> {
  // (a) Already flagged.
  const flagged = await tx.user.findFirst({
    where: { isPlatformOrg: true },
    select: { id: true, isPlatformOrg: true },
  });
  if (flagged) return flagged;

  // (b) An unflagged "Ripple" org — stamp the OLDEST one.
  const ripple = await tx.user.findFirst({
    where: {
      role: "BRAND",
      orgType: "BRAND",
      brandName: { equals: PLATFORM_ORG_NAME, mode: "insensitive" },
    },
    select: { id: true },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
  });
  if (ripple) {
    const stamped = await tx.user.update({
      where: { id: ripple.id },
      data: { isPlatformOrg: true },
      select: { id: true, isPlatformOrg: true },
    });
    return stamped;
  }

  // (c) Create it. Non-loginable: a random, discarded passwordHash.
  const passwordHash = await unusablePasswordHash();
  try {
    const created = await tx.user.create({
      data: {
        email: PLATFORM_ORG_EMAIL,
        name: PLATFORM_ORG_NAME,
        passwordHash,
        role: "BRAND",
        orgType: "BRAND",
        brandName: PLATFORM_ORG_NAME,
        brandColors: { primary: "#3B82F6", secondary: "#06B6D4" },
        // Admin-created org rows are pre-verified (mirrors admin/brands), but the
        // random password keeps this one out of reach of credentials login.
        emailVerified: true,
        isPlatformOrg: true,
      },
      select: { id: true, isPlatformOrg: true },
    });
    return created;
  } catch (err) {
    // Lost the create race — the winner now holds the single flagged row.
    //
    // ⚠️ THIS RE-READ RAISES 25P02 ON REAL POSTGRES AND THAT IS THE POINT.
    // The failed INSERT above has already aborted this transaction, and a JS
    // catch cannot un-abort it, so the `findFirst` below cannot run: it throws
    // "current transaction is aborted" and the caller sees an error. That is
    // the SAFE half of this failure mode — loud, and everything rolls back.
    // What must never be written here is a bare `return` with no query, which
    // would let COMMIT silently become ROLLBACK and lose the whole transaction
    // with no error anywhere (see lib/editor/earnings.ts
    // `recordEditorEarningInTx`, which cost every editor delivery, and
    // __tests__/no-silent-unique-swallow-in-transaction.test.ts, which now
    // fails the build on that shape).
    //
    // Reaching here at all needs two admins provisioning the platform org in
    // the same instant, and the retry succeeds. Left as-is deliberately rather
    // than restructured: an unreachable path that fails closed is not worth
    // rewriting money-adjacent code for.
    if (isUniqueViolation(err)) {
      const winner = await tx.user.findFirst({
        where: { isPlatformOrg: true },
        select: { id: true, isPlatformOrg: true },
      });
      if (winner) return winner;
    }
    throw err;
  }
}

/**
 * True iff `orgId` is THE platform org — a pure read of its flag (no creation
 * side effect). Used by the VA/editor assignment paths, which already have a
 * concrete acting/seat org id and only need to know whether it is Ripple.
 * A null/absent id, or a row without the flag, is not the platform org.
 */
export async function isPlatformOrgId(
  tx: PrismaLike,
  orgId: string | null | undefined,
): Promise<boolean> {
  if (!orgId) return false;
  const org = await tx.user.findUnique({
    where: { id: orgId },
    select: { isPlatformOrg: true },
  });
  return org?.isPlatformOrg === true;
}
