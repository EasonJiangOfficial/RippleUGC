/**
 * app/api/admin/ultra/staff/route.ts — admin-provisioned IN-HOUSE production
 * staff (Ultra tier). Lets an admin mint a fresh EDITOR / HEAD_EDITOR / VA
 * account with a chosen email + password and attach it to a chosen org as a
 * BrandTeamMember seat — the "in-house team of editors and VAs" surface.
 *
 *   POST   → create ONE staff account + org seat (+ VaProfile when role=VA).
 *   GET    ?brandId=… → list an org's EDITOR/HEAD_EDITOR/VA seats.
 *   DELETE { userId, brandId } → revoke a seat (never deletes the User).
 *
 * SECURITY POSTURE (see the brief):
 *  - `requireAdmin()` gates EVERY method, BEFORE the body is parsed.
 *  - Per-admin fail-closed rate limit on create (20/hour).
 *  - Password hashed with bcrypt cost 12 (lockstep with register/brands/
 *    provision) — the plaintext flows ONLY into bcrypt.hash and is NEVER
 *    logged, echoed, returned, or persisted.
 *  - The staff account is created with the DEFAULT `User.role` (CREATOR) — we
 *    do NOT set User.role="VA" (AccountRole.VA is a dead enum value that would
 *    trip sessionIsVa() middleware confinement). VA-ness lives entirely on the
 *    BrandTeamMember.role="VA" seat, matching lib/va/auth.ts.
 *  - `emailVerified: true` — lib/auth/credentials.ts:90 REFUSES login when
 *    emailVerified is false, so an unverified staff account could never sign in.
 *  - Email canonicalised (trim + lowercase) before the DB so case/whitespace
 *    variants can't create duplicate rows (User.email is a case-sensitive
 *    @unique).
 *  - Account + seat (+ VaProfile) commit in ONE Serializable transaction, so a
 *    failure never strands a credential-bearing account without its seat.
 */
import { NextRequest, NextResponse } from "next/server";
import { Prisma } from "@prisma/client";
import { z } from "zod";
import bcrypt from "bcryptjs";
import { requireAdmin } from "@/lib/admin-auth";
import { prisma } from "@/lib/prisma";
import { checkRateLimit } from "@/lib/rate-limit";
import { attachTeamMemberTx } from "@/lib/team/provision";
import { getOrCreatePlatformOrg } from "@/lib/platform-org";
import { buildShiftProfile } from "@/lib/ultra/schedule-context";
import {
  adminWorkingHoursSchema,
  isValidIanaTimezone,
  toWorkingHoursJson,
} from "@/lib/ultra/va-profile-contract";

/** bcrypt cost — LOCKSTEP with register/admin-brands/team-provision (all 12). */
const BCRYPT_COST = 12;

/** The staff roles this endpoint may mint. Deliberately EXCLUDES OWNER/MANAGER
 * — this surface is for in-house PRODUCTION staff only (editors + VAs). */
const STAFF_ROLES = ["EDITOR", "HEAD_EDITOR", "VA"] as const;
type StaffRole = (typeof STAFF_ROLES)[number];

/**
 * Membership set for "is this arbitrary string a staff role?" checks — e.g. a
 * `seat.role` read from the DB (BrandTeamMember.role is a plain String that can
 * hold OWNER | MANAGER | EDITOR | HEAD_EDITOR | VA). Typed `ReadonlySet<string>`
 * so `.has(seat.role)` type-checks against a `string` WITHOUT a lossy cast.
 */
const STAFF_ROLE_SET: ReadonlySet<string> = new Set(STAFF_ROLES);

/**
 * Canonicalise an email the SAME way lib/email/outbox.ts:57 (normaliseEmail)
 * and the login boundary (lib/auth/credentials.ts) do — trim + lowercase — so
 * a staff email created here resolves to the exact row a later login looks up.
 * Inlined (not imported) to keep this route off the email/alerts import graph;
 * the `.toLowerCase()` here is the guard that stops case-variant duplicates.
 */
function canonicaliseEmail(value: string): string {
  return value.trim().toLowerCase();
}

/** Shared fields for every staff role. */
const baseStaffFields = {
  email: z.preprocess(
    (v) => (typeof v === "string" ? canonicaliseEmail(v) : v),
    z.string().email("A valid email is required"),
  ),
  // Min 12 — DELIBERATELY stricter than the 8-char floor used by
  // admin/brands + register, because a staff seat can READ creator content, so
  // a weak staff password is a wider blast radius than a self-serve signup.
  password: z.string().min(12, "Password must be at least 12 characters long"),
  name: z.string().trim().min(1).max(120).optional(),
  // OPTIONAL: omitting it provisions the staffer under the Ripple PLATFORM org
  // (getOrCreatePlatformOrg) — Ultra staff work for Ripple, not an external
  // brand. An explicit brandId still attaches to that (BRAND/BRAND-only) org.
  brandId: z.string().min(1).optional(),
};

/**
 * A discriminated union on `role`: EDITOR/HEAD_EDITOR need no shift; VA MUST
 * carry the SAME VaProfile payload the admin PUT writer requires (timezone +
 * workingHours), mirroring lib/ultra/va-profile-contract.ts exactly. This makes
 * "VA without shift fields → 400" and "role OWNER/MANAGER → 400 (invalid
 * discriminator)" fall out of the schema, not ad-hoc checks.
 */
const staffCreateSchema = z.discriminatedUnion("role", [
  z.object({ ...baseStaffFields, role: z.literal("EDITOR") }),
  z.object({ ...baseStaffFields, role: z.literal("HEAD_EDITOR") }),
  z.object({
    ...baseStaffFields,
    role: z.literal("VA"),
    timezone: z
      .string()
      .min(1)
      .refine(isValidIanaTimezone, { message: "invalid IANA time zone" }),
    // `null` = the default 09:00–17:00 shift (the only legal fallback), same
    // contract as the va-profile PUT.
    workingHours: adminWorkingHoursSchema.nullable(),
  }),
]);

type StaffCreateInput = z.infer<typeof staffCreateSchema>;

class StaffError extends Error {
  constructor(
    public readonly status: 400 | 404 | 409,
    message: string,
  ) {
    super(message);
  }
}

/**
 * Retryable-contention Prisma codes → 409 (never a 500). P2002 = a unique
 * race (two admins minting the same email at once), P2034 = a Serializable
 * write conflict. Duck-typed on `code` (repo convention — see the accept
 * route) so it works across Prisma client instances and under test mocks.
 */
function isRetryableWrite(err: unknown): boolean {
  if (typeof err !== "object" || err === null || !("code" in err)) return false;
  const code = (err as { code?: unknown }).code;
  return code === "P2002" || code === "P2034";
}

/** Humane default display name from an email local-part (no casing games). */
function nameFromEmail(email: string): string {
  const local = email.split("@")[0] ?? email;
  return local.replace(/[._-]+/g, " ").trim() || email;
}

// ─────────────────────────────────────────────────────────────────────────────
// POST — create ONE staff account + org seat (+ VaProfile when VA).
// ─────────────────────────────────────────────────────────────────────────────
export async function POST(req: NextRequest): Promise<NextResponse> {
  // (1) Admin gate FIRST — before we read the body or touch the DB.
  const { userId: adminUserId, error } = await requireAdmin();
  if (error) return error;

  // (2) Per-admin fail-closed rate limit (20/hour). Mirrors
  //     app/api/ultra/va-invites/route.ts:169. failClosed → a Redis outage
  //     DENIES rather than waving through unbounded account creation.
  const rl = await checkRateLimit(`admin-staff-create:${adminUserId}`, {
    maxRequests: 20,
    windowSec: 3600,
    failClosed: true,
  });
  if (!rl.allowed) {
    return NextResponse.json(
      { error: "Too many staff accounts created — try again later." },
      { status: 429 },
    );
  }

  // (3) Parse + (4) validate. zod's preprocess canonicalises the email BEFORE
  //     the `.email()` check, so " Foo@Bar.COM " normalises to foo@bar.com.
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }

  const parsed = staffCreateSchema.safeParse(body);
  if (!parsed.success) {
    const msg = parsed.error.issues.map((i) => i.message).join("; ");
    return NextResponse.json(
      { error: msg || "Invalid staff payload" },
      { status: 400 },
    );
  }
  const data: StaffCreateInput = parsed.data;
  const { email, password, role } = data;
  const explicitBrandId = data.brandId;
  const displayName = data.name?.trim() || nameFromEmail(email);

  // (5) Resolve the org this seat attaches to.
  //  - EXPLICIT brandId → it MUST be a live BRAND-TYPE org (role BRAND AND
  //    orgType BRAND). The orgType check closes the latent hole where a
  //    metrics-only COMMUNITY org could receive a production staff seat (the
  //    dropdown never offered one, but the API must not trust that).
  //  - OMITTED → the Ripple PLATFORM org (Ultra staff work for Ripple, not an
  //    external brand). We only READ any EXISTING platform org here, to scope
  //    the cross-org guard below; the authoritative resolve-or-CREATE happens
  //    INSIDE the seat-write tx (getOrCreatePlatformOrg) so a lazily-created org
  //    commits atomically with the seat. `preCheckOrgId` is null only on the
  //    first-ever platform staff mint (no platform org exists yet).
  let preCheckOrgId: string | null;
  if (explicitBrandId) {
    const org = await prisma.user.findUnique({
      where: { id: explicitBrandId },
      select: { id: true, role: true, orgType: true },
    });
    if (!org || org.role !== "BRAND" || org.orgType !== "BRAND") {
      return NextResponse.json(
        { error: "Organization not found." },
        { status: 404 },
      );
    }
    preCheckOrgId = org.id;
  } else {
    const platform = await prisma.user.findFirst({
      where: { isPlatformOrg: true },
      select: { id: true },
    });
    preCheckOrgId = platform?.id ?? null;
  }

  // (6/7) Existing-email handling. This route MINTS fresh accounts, so ANY
  //       existing email is a conflict — and we NEVER touch the existing row's
  //       password (no clobber). For a VA we first surface the MORE-SPECIFIC
  //       cross-org staff conflict (mirrors accept:210-239): an account already
  //       staffing another org as VA/EDITOR/HEAD_EDITOR must not silently become
  //       a second-org VA (resolveVaCreatorIds resolves only the OLDEST VA org,
  //       so the second seat's work would be invisible and the VA slot burned).
  const existing = await prisma.user.findUnique({
    where: { email },
    select: { id: true },
  });
  if (existing) {
    if (role === "VA") {
      const crossOrgSeat = await prisma.brandTeamMember.findFirst({
        where: {
          userId: existing.id,
          role: { in: ["VA", "EDITOR", "HEAD_EDITOR"] },
          // Exclude the TARGET org's own seat. On the first-ever platform mint
          // (no platform org yet → preCheckOrgId null) there is nothing to
          // exclude, so ANY existing staff seat counts as cross-org.
          ...(preCheckOrgId ? { brandId: { not: preCheckOrgId } } : {}),
        },
        select: { id: true },
      });
      if (crossOrgSeat) {
        return NextResponse.json(
          {
            error:
              "This person already holds a VA or editor seat on another team. A VA can staff only one team — resolve their existing seat first.",
          },
          { status: 409 },
        );
      }
    }
    return NextResponse.json(
      { error: "An account with this email already exists." },
      { status: 409 },
    );
  }

  // VA-only: validate the shift payload up front (belt-and-suspenders, same as
  // the PUT writer) so a write can never leave a VA in the dispatch throw-state.
  let vaProfileWrite:
    | { timezone: string; workingHours: Prisma.InputJsonValue | typeof Prisma.DbNull }
    | null = null;
  if (data.role === "VA") {
    const whJson = toWorkingHoursJson(data.workingHours);
    try {
      buildShiftProfile({ timezone: data.timezone, workingHours: whJson });
    } catch {
      return NextResponse.json(
        { error: "Working hours failed the scheduler contract" },
        { status: 400 },
      );
    }
    vaProfileWrite = {
      timezone: data.timezone,
      workingHours:
        whJson === null ? Prisma.DbNull : (whJson as Prisma.InputJsonValue),
    };
  }

  // Hash BEFORE the tx (CPU work, never inside a DB transaction). The plaintext
  // `password` exists only in this scope and flows ONLY into bcrypt.hash — it is
  // never logged, echoed, returned, or persisted.
  const passwordHash = await bcrypt.hash(password, BCRYPT_COST);

  // (8) Account + seat (+ VaProfile) in ONE Serializable tx.
  let result: { userId: string; orgId: string };
  try {
    result = await prisma.$transaction(
      async (tx) => {
        // Resolve the seat org INSIDE the tx: an explicit brand is used as-is,
        // otherwise the platform org is resolved-or-created here so a lazily
        // created "Ripple" org commits ATOMICALLY with the seat (a rollback
        // leaves no orphan org). getOrCreatePlatformOrg reuses the existing
        // flagged/"Ripple" org on every call after the first.
        const orgId = explicitBrandId ?? (await getOrCreatePlatformOrg(tx)).id;

        const user = await tx.user.create({
          data: {
            email,
            name: displayName,
            passwordHash,
            // Credentials are chosen by the admin and handed to the staffer —
            // login requires emailVerified (credentials.ts:90).
            emailVerified: true,
            // Org-side staff skip the creator onboarding tour.
            onboardingCompleted: true,
            // Post-login routing marker (matches team-provision coaching accts).
            isCoachingAccount: true,
            // NOTE: default User.role (CREATOR) — do NOT set role:"VA".
            // No plan / no trial: a staff seat is not a creator subscription.
          },
          select: { id: true },
        });

        // Reuse the shared atomic seat writer — do NOT hand-roll a second path.
        const seat = await attachTeamMemberTx(tx, {
          orgId,
          userId: user.id,
          role,
        });
        // A brand-new user cannot already hold a seat in this org, but stay
        // fail-closed if the impossible happens rather than mis-provision.
        if (seat.status === "role-conflict") {
          throw new StaffError(
            409,
            "This account already holds a different seat in this organization.",
          );
        }

        if (data.role === "VA" && vaProfileWrite) {
          // maxCreators is intentionally OMITTED → schema @default(3) applies
          // (prisma/schema.prisma VaProfile.maxCreators). Creating the profile
          // here makes the VA immediately assignable (va-assignments requires a
          // VaProfile row).
          await tx.vaProfile.create({
            data: {
              vaUserId: user.id,
              timezone: vaProfileWrite.timezone,
              workingHours: vaProfileWrite.workingHours,
            },
          });
        }

        return { userId: user.id, orgId };
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
    );
  } catch (e) {
    if (e instanceof StaffError) {
      return NextResponse.json({ error: e.message }, { status: e.status });
    }
    // A unique/serialization race (e.g. the email was minted concurrently) is a
    // 409, not a 500 — the whole tx rolled back, so no orphan row remains.
    if (isRetryableWrite(e)) {
      return NextResponse.json(
        { error: "An account with this email already exists." },
        { status: 409 },
      );
    }
    // Never log the request body / password — only the failure itself.
    console.error("[admin-staff-create] unexpected failure:", e);
    return NextResponse.json(
      { error: "Something went wrong creating the staff account." },
      { status: 500 },
    );
  }

  // Response carries NO password and NO hash — only the safe identifiers. The
  // returned brandId is the RESOLVED org (the platform org when none was given).
  return NextResponse.json({
    ok: true,
    userId: result.userId,
    email,
    role,
    brandId: result.orgId,
  });
}

// ─────────────────────────────────────────────────────────────────────────────
// GET ?brandId=… — list an org's EDITOR/HEAD_EDITOR/VA seats. NEVER passwordHash.
// ─────────────────────────────────────────────────────────────────────────────
export async function GET(req: NextRequest): Promise<NextResponse> {
  const { userId: adminUserId, error } = await requireAdmin();
  if (error) return error;

  // Fail-closed read cap (defense in depth). Listing is non-mutating, so this is
  // deliberately LOOSER than the 20/hour mint cap — 120/minute per admin is
  // ample for a staff-list UI while still bounding scripted enumeration. Own
  // key, independent of create/revoke. failClosed → a Redis outage denies.
  const rl = await checkRateLimit(`admin-staff-list:${adminUserId}`, {
    maxRequests: 120,
    windowSec: 60,
    failClosed: true,
  });
  if (!rl.allowed) {
    return NextResponse.json(
      { error: "Too many requests — try again shortly." },
      { status: 429 },
    );
  }

  // Default to the Ripple PLATFORM org when no org is specified — the staff card
  // no longer picks one (staff belong to Ripple). A LIST never creates the org:
  // if none exists yet there are simply no seats to show. An explicit brandId
  // still lists that org's seats exactly as before.
  const brandIdParam = req.nextUrl.searchParams.get("brandId");
  let brandId = brandIdParam;
  if (!brandId) {
    const platform = await prisma.user.findFirst({
      where: { isPlatformOrg: true },
      select: { id: true },
    });
    if (!platform) {
      // No platform org yet → no seats, and no org id for the card to revoke
      // against (there is nothing to revoke).
      return NextResponse.json({ staff: [], brandId: null });
    }
    brandId = platform.id;
  }

  const seats = await prisma.brandTeamMember.findMany({
    where: { brandId, role: { in: [...STAFF_ROLES] } },
    select: {
      userId: true,
      role: true,
      invitedAt: true,
      // Only non-sensitive User columns — passwordHash is never selected.
      user: { select: { email: true, name: true } },
    },
    orderBy: { invitedAt: "desc" },
  });

  // Which of the VA seats already have a shift profile (assignable-ready).
  const vaUserIds = seats
    .filter((s) => s.role === "VA")
    .map((s) => s.userId);
  const profiles = vaUserIds.length
    ? await prisma.vaProfile.findMany({
        where: { vaUserId: { in: vaUserIds } },
        select: { vaUserId: true },
      })
    : [];
  const withProfile = new Set(profiles.map((p) => p.vaUserId));

  const staff = seats.map((s) => ({
    userId: s.userId,
    email: s.user.email,
    name: s.user.name,
    role: s.role,
    // The seat's creation time (when this person became staff for this org).
    createdAt: s.invitedAt.toISOString(),
    hasVaProfile: s.role === "VA" ? withProfile.has(s.userId) : false,
  }));

  // Return the resolved org id so the card can revoke a seat (DELETE requires
  // brandId) without a separate org lookup — the card no longer selects one.
  return NextResponse.json({ staff, brandId });
}

// ─────────────────────────────────────────────────────────────────────────────
// DELETE { userId, brandId } — revoke a seat. NEVER deletes the User (a VA may
// own VaAssignment/history). A VA with live assignments 409s (naming the count)
// so the admin reassigns creators first.
// ─────────────────────────────────────────────────────────────────────────────
const revokeSchema = z.object({
  userId: z.string().min(1),
  brandId: z.string().min(1),
});

export async function DELETE(req: NextRequest): Promise<NextResponse> {
  const { userId: adminUserId, error } = await requireAdmin();
  if (error) return error;

  // Fail-closed revoke cap (defense in depth). Revocation is destructive, so a
  // tighter cap than reads — 30/hour per admin, its own key, independent of the
  // create limiter. failClosed → a Redis outage denies rather than waving
  // through unbounded seat deletion.
  const rl = await checkRateLimit(`admin-staff-revoke:${adminUserId}`, {
    maxRequests: 30,
    windowSec: 3600,
    failClosed: true,
  });
  if (!rl.allowed) {
    return NextResponse.json(
      { error: "Too many revoke attempts — try again later." },
      { status: 429 },
    );
  }

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }

  const parsed = revokeSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "userId and brandId are required" },
      { status: 400 },
    );
  }
  const { userId, brandId } = parsed.data;

  try {
    await prisma.$transaction(
      async (tx) => {
        const seat = await tx.brandTeamMember.findUnique({
          where: { brandId_userId: { brandId, userId } },
          select: { id: true, role: true },
        });
        if (!seat) throw new StaffError(404, "Staff seat not found.");

        // This surface revokes IN-HOUSE PRODUCTION staff ONLY (editors + VAs).
        // A MANAGER or delegated-OWNER seat is a governance role that belongs to
        // the owner-only removal route (app/api/brand/team/[id]) — silently
        // deleting one here would strip an org of a delegated manager with no
        // audit trail and no self-removal guard. Treat a non-staff seat as if no
        // staff seat exists: the SAME 404 body as a genuinely-absent seat, so
        // the response reveals nothing about which privileged role the user
        // actually holds (a 409 "cannot revoke a manager here" would confirm the
        // seat exists — an enumeration leak this route must not create).
        if (!STAFF_ROLE_SET.has(seat.role)) {
          throw new StaffError(404, "Staff seat not found.");
        }

        // A VA with live assignments must not be revoked out from under the
        // creators they manage — read the count INSIDE the tx so a concurrent
        // assignment can't slip past. The admin reassigns those creators first.
        if (seat.role === "VA") {
          const assigned = await tx.vaAssignment.count({
            where: { vaUserId: userId },
          });
          if (assigned > 0) {
            throw new StaffError(
              409,
              `This VA still manages ${assigned} creator${
                assigned === 1 ? "" : "s"
              }. Reassign them before revoking the seat.`,
            );
          }
        }

        // Delete ONLY the seat — the User row stays (it may own history rows).
        await tx.brandTeamMember.delete({ where: { id: seat.id } });
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
    );
  } catch (e) {
    if (e instanceof StaffError) {
      return NextResponse.json({ error: e.message }, { status: e.status });
    }
    // A Serializable write-conflict (P2034) or unique race (P2002) on a
    // concurrent revoke is retryable contention, not a server fault — map it to
    // 409 exactly like POST (same isRetryableWrite helper), never an unhandled
    // 500.
    if (isRetryableWrite(e)) {
      return NextResponse.json(
        { error: "This seat is being modified concurrently — please retry." },
        { status: 409 },
      );
    }
    throw e;
  }

  return NextResponse.json({ ok: true });
}
