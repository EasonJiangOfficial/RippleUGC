/**
 * Team-member provisioning — the "coaching account" core shared by the brand
 * (`/api/brand/team`) and community (`/api/community/team`) staff-invite
 * routes.
 *
 * Behavior (owner's spec):
 *
 *  - Invited email has NO account → auto-provision a COACHING account: a
 *    cryptographically random password (emailed, never stored/logged/returned
 *    in plaintext), hashed with the SAME bcrypt cost the register route uses.
 *    The account is `emailVerified: true` (the credentials arrive by email —
 *    that IS the verification), `onboardingCompleted: true` (org-side staff
 *    skip the creator tour), `isCoachingAccount: true` (post-login routing
 *    lands them on the org workspace), and keeps the default FREE plan with
 *    NO trial — a coach is an org-side role, not a creator subscription, so
 *    it must never consume or require a plan tier (`needsTrialDecision` is
 *    false when `trialEndsAt` is null, so the trial gate never fires however
 *    many posts the seat makes).
 *
 *  - Invited email HAS an account (creator or otherwise) → their password,
 *    plan, role, and flags are NEVER touched. We only add the BrandTeamMember
 *    row — coaching status lives ALONGSIDE whatever the account already is —
 *    and send a light "you've been added" notification instead of credentials.
 *
 *  - The BrandTeamMember row IS the coaching link to the org. Re-inviting an
 *    existing member is idempotent: no duplicate row, no password churn, no
 *    repeated credentials email.
 *
 *  - Email delivery failures do NOT roll back the account/membership (the
 *    account stays reachable via forgot-password) but ARE surfaced via
 *    `emailDelivered: false` so the route can warn the inviter.
 */
import crypto from "crypto";
import bcrypt from "bcryptjs";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { defaultEmailOnCreatorAlertsForRole } from "@/lib/team/manage";
import {
  findCrossOrgConfinedSeat,
  isConfinedStaffRole,
  preserveCreatorAccess,
} from "@/lib/team/seat-conflict";
import {
  sendTeamCredentialsEmail,
  sendTeamAddedEmail,
  type TeamOrgKind,
} from "@/lib/email/team-credentials";

export type { TeamOrgKind };

/** Same bcrypt cost as app/api/auth/register/route.ts — keep in lockstep. */
const BCRYPT_COST = 12;

/** Generated password length — comfortably above the 16-char floor. */
const PASSWORD_LENGTH = 20;

/**
 * Password alphabet: alphanumerics + symbols, minus visually ambiguous
 * characters (I/l/1, O/o/0) since recipients may retype it from the email.
 */
const PASSWORD_CHARSET =
  "ABCDEFGHJKLMNPQRSTUVWXYZ" +
  "abcdefghijkmnpqrstuvwxyz" +
  "23456789" +
  "!@#$%^&*-_=+?";

export interface InviteTeamMemberParams {
  /** The org (brand or community) User id the membership attaches to. */
  orgId: string;
  /** Org display name — used in the email copy. */
  orgName: string;
  /** Drives email wording only ("brand team" vs "community team"). */
  orgKind: TeamOrgKind;
  /** The acting user (owner) sending the invite — blocked from self-invite. */
  inviterUserId: string;
  /** Canonicalised (trim + lowercase) invitee email — routes enforce this. */
  email: string;
  /** Optional display name; falls back to the email local-part. */
  name?: string;
  /**
   * Membership role for the new member. MANAGER = a delegated org manager; VA
   * = a virtual-assistant staff seat confined to the /va workspace (managed
   * creators via VaAssignment); EDITOR / HEAD_EDITOR = editor workspace seats;
   * the /editor workspace (assigned students via EditorAssignment). All are
   * provisioned as coaching accounts.
   */
  role?: "MANAGER" | "VA" | "EDITOR" | "HEAD_EDITOR";
}

/** Public, password-free summary of the resulting membership row. */
export interface TeamMemberSummary {
  id: string;
  userId: string;
  name: string | null;
  email: string;
  image: string | null;
  role: string;
}

export type InviteTeamMemberResult =
  /** Invitee is the inviter or the org account itself. */
  | { status: "invalid"; reason: "self" | "org-owner" }
  /** Idempotent re-invite — membership already exists, nothing changed. */
  | { status: "already-member"; memberId: string }
  /** Lost a creation race (unique constraint) — safe to surface as conflict. */
  | { status: "conflict" }
  /**
   * The invitee already holds a CONFINED-workspace staff seat (VA/EDITOR/
   * HEAD_EDITOR) in a DIFFERENT org, and this invite would grant a second such
   * seat. Refused because the /va and /editor workspaces resolve a single
   * OLDEST seat (lib/team/seat-conflict.ts), so the second org's work would be
   * silently invisible and the slot burned. A distinct variant (not `conflict`)
   * so the route can surface the actionable, constraint-naming 409 instead of
   * the transient "raced another change" retry copy. Managers are unaffected.
   */
  | { status: "cross-org-staff" }
  /** Membership created (and, for new emails, an account provisioned). */
  | {
      status: "added";
      member: TeamMemberSummary;
      /** True when a brand-new coaching account was provisioned. */
      accountCreated: boolean;
      /** False when the (credentials/notification) email could not be sent. */
      emailDelivered: boolean;
      /** Which email variant was attempted. */
      emailKind: "credentials" | "notification";
    };

/**
 * Generate a cryptographically random password from {@link PASSWORD_CHARSET}.
 *
 * Uses rejection sampling over `crypto.randomBytes` so every character is
 * uniformly distributed (a plain modulo would bias toward the charset's
 * start). The plaintext result must only ever flow into bcrypt and the
 * credentials email — never into logs, the DB, or API responses.
 */
export function generateTeamPassword(length: number = PASSWORD_LENGTH): string {
  if (length < 16) {
    throw new Error("Team passwords must be at least 16 characters");
  }
  const charsetLength = PASSWORD_CHARSET.length;
  // Largest multiple of charsetLength that fits in a byte — bytes at or above
  // this are rejected to keep the distribution uniform.
  const acceptBelow = 256 - (256 % charsetLength);
  const chars: string[] = [];
  while (chars.length < length) {
    // Draw a margin of extra bytes per round so rejections rarely loop.
    const bytes = crypto.randomBytes((length - chars.length) * 2);
    for (const byte of bytes) {
      if (chars.length >= length) break;
      if (byte >= acceptBelow) continue;
      chars.push(PASSWORD_CHARSET[byte % charsetLength]);
    }
  }
  return chars.join("");
}

/** Derive a humane default display name from the email local-part. */
function nameFromEmail(email: string): string {
  const localPart = email.split("@")[0] ?? email;
  // "jane.doe-smith" → "jane doe smith" — light touch, no capitalization
  // games (we can't know the right casing for every name).
  return localPart.replace(/[._-]+/g, " ").trim() || email;
}

function isUniqueViolation(err: unknown): boolean {
  return (
    err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002"
  );
}

interface MemberRowWithUser {
  id: string;
  userId: string;
  role: string;
  user: { name: string | null; email: string; image: string | null };
}

function toSummary(row: MemberRowWithUser): TeamMemberSummary {
  return {
    id: row.id,
    userId: row.userId,
    name: row.user.name,
    email: row.user.email,
    image: row.user.image,
    role: row.role,
  };
}

/**
 * Add `params.email` to the org's team, auto-provisioning a coaching account
 * when no User exists for that email. See the module docstring for the full
 * behavioral contract. Never throws for expected business outcomes (the
 * discriminated result covers them); unexpected DB errors propagate so the
 * route's error handler can 500.
 */
export async function inviteTeamMember(
  params: InviteTeamMemberParams,
): Promise<InviteTeamMemberResult> {
  const { orgId, orgName, orgKind, inviterUserId, email } = params;
  const role = params.role ?? "MANAGER";

  const existingUser = await prisma.user.findUnique({
    where: { email },
    select: { id: true, name: true, email: true, image: true },
  });

  if (existingUser) {
    if (existingUser.id === inviterUserId) {
      return { status: "invalid", reason: "self" };
    }
    if (existingUser.id === orgId) {
      return { status: "invalid", reason: "org-owner" };
    }

    const existingMember = await prisma.brandTeamMember.findUnique({
      where: { brandId_userId: { brandId: orgId, userId: existingUser.id } },
      select: { id: true },
    });
    if (existingMember) {
      // Idempotent re-invite: the membership row already links this account
      // to the org. Do NOT touch their password and do NOT re-email.
      return { status: "already-member", memberId: existingMember.id };
    }

    // Cross-org confined-workspace guard (see lib/team/seat-conflict.ts). It is
    // ROLE-AWARE since multi-seat: a second EDITOR/HEAD_EDITOR seat is now fully
    // supported and is NOT blocked (owner: platform-pool, brand and community
    // editor seats co-exist), while a VA seat still confines to one org and is.
    // Checked AFTER the same-org already-member short-circuit and scoped
    // `brandId != orgId`, so an idempotent same-org re-invite is unaffected;
    // MANAGER is not confined and is never blocked here.
    if (isConfinedStaffRole(role)) {
      const conflictingRole = await findCrossOrgConfinedSeat(
        orgId,
        existingUser.id,
        role,
      );
      if (conflictingRole) {
        return { status: "cross-org-staff" };
      }
    }

    // EXISTING account: add the membership ALONGSIDE whatever the account
    // already is (creator, etc). Password/plan/role are never modified.
    let member: MemberRowWithUser;
    try {
      member = await prisma.brandTeamMember.create({
        data: {
          brandId: orgId,
          userId: existingUser.id,
          role,
          emailOnCreatorAlerts: defaultEmailOnCreatorAlertsForRole(role),
        },
        include: {
          user: { select: { name: true, email: true, image: true } },
        },
      });
    } catch (err) {
      // Concurrent duplicate invite — the unique (brandId, userId) makes the
      // race harmless; report it like the sequential already-member case.
      if (isUniqueViolation(err)) return { status: "conflict" };
      throw err;
    }

    // A confined seat (VA/EDITOR/HEAD_EDITOR) would otherwise lock an existing
    // CREATOR out of their own account via the middleware confinement — see
    // preserveCreatorAccess in lib/team/seat-conflict.ts. Runs AFTER the seat
    // exists so we never widen an account whose seat failed to create.
    await preserveCreatorAccess(prisma, existingUser.id, role);

    const emailDelivered = await sendTeamEmail(() =>
      sendTeamAddedEmail({ to: existingUser.email, orgId, orgName, orgKind }),
    );

    return {
      status: "added",
      member: toSummary(member),
      accountCreated: false,
      emailDelivered,
      emailKind: "notification",
    };
  }

  // NEW email: provision a coaching account. The plaintext password exists
  // only in this scope and the email body — it is hashed before any write
  // and never logged or returned.
  const password = generateTeamPassword();
  const passwordHash = await bcrypt.hash(password, BCRYPT_COST);
  const displayName = params.name?.trim() || nameFromEmail(email);

  let member: MemberRowWithUser;
  try {
    // One transaction so we never strand a credential-bearing account
    // without its membership (or vice versa).
    member = await prisma.$transaction(async (tx) => {
      const created = await tx.user.create({
        data: {
          email,
          name: displayName,
          passwordHash,
          // Credentials are delivered to this exact address — receiving them
          // IS the verification, and login requires emailVerified.
          emailVerified: true,
          // Org-side staff skip the creator onboarding tour entirely.
          onboardingCompleted: true,
          // Provenance marker for post-login routing (see schema docstring).
          isCoachingAccount: true,
          // Deliberately NO plan/trial fields: the FREE default with a null
          // trialEndsAt means the trial-decision gate can never fire and no
          // plan tier is consumed — coaching is not a subscription.
        },
        select: { id: true, name: true, email: true, image: true },
      });

      const row = await tx.brandTeamMember.create({
        data: {
          brandId: orgId,
          userId: created.id,
          role,
          emailOnCreatorAlerts: defaultEmailOnCreatorAlertsForRole(role),
        },
        select: { id: true, userId: true, role: true },
      });

      return {
        ...row,
        user: { name: created.name, email: created.email, image: created.image },
      };
    });
  } catch (err) {
    // Email unique race (simultaneous invite or registration). The competing
    // writer owns the row now; surface a conflict so the inviter retries and
    // takes the existing-account path.
    if (isUniqueViolation(err)) return { status: "conflict" };
    throw err;
  }

  const emailDelivered = await sendTeamEmail(() =>
    sendTeamCredentialsEmail({ to: email, orgId, orgName, orgKind, password }),
  );

  return {
    status: "added",
    member: toSummary(member),
    accountCreated: true,
    emailDelivered,
    emailKind: "credentials",
  };
}

export type AttachTeamMemberResult =
  | { status: "already-member"; memberId: string }
  | { status: "added"; memberId: string }
  /**
   * The user already holds a DIFFERENT-role seat in this org. The schema
   * allows exactly ONE BrandTeamMember row per (brandId, userId) — role
   * coexistence is impossible — and silently rewriting the role would either
   * downgrade a higher role (MANAGER → VA) or strip another workspace's
   * access (EDITOR → VA, flipping their middleware confinement). Fail closed:
   * the caller must NOT treat the seat as provisioned (e.g. a VA-invite
   * accept must 409 WITHOUT consuming the invite) and an admin resolves the
   * seat manually.
   */
  | { status: "role-conflict"; memberId: string; existingRole: string };

/**
 * Idempotently attach an EXISTING user to an org as a team member, using the
 * CALLER'S transaction client so the membership row commits ATOMICALLY with the
 * caller's other writes. This is the in-transaction half of inviteTeamMember's
 * existing-account path, split out so a VA-invite accept can create the
 * VaAssignment, consume the invite, AND provision the /va seat in one tx — a
 * failure rolls the whole thing back instead of stranding the VA without a
 * BrandTeamMember seat (requireVa needs it).
 *
 * Does NOT provision accounts or send email — the invitee already has an
 * account (they are the acting session user), and the "you've been added"
 * email is a post-commit best-effort side effect (see notifyTeamMemberAdded).
 *
 * An existing membership with the SAME role returns `already-member` (no
 * duplicate row, no email). An existing membership with a DIFFERENT role
 * returns `role-conflict` and touches NOTHING — `requireVa`
 * (lib/va/auth.ts resolveVaCreatorIds) authorizes off a BrandTeamMember row
 * with role "VA", so e.g. a MANAGER seat does NOT grant /va, and we refuse to
 * silently rewrite roles (see AttachTeamMemberResult).
 * Any genuine insert failure — a P2002 create race, or a vanished org FK —
 * PROPAGATES so the caller's transaction rolls back. (We do NOT swallow P2002
 * here: inside a Postgres tx a constraint violation aborts the transaction, so
 * recovering by re-querying is unsafe; letting it bubble gives correct
 * single-winner semantics.)
 */
export async function attachTeamMemberTx(
  tx: Prisma.TransactionClient,
  params: {
    orgId: string;
    userId: string;
    role: "MANAGER" | "VA" | "EDITOR" | "HEAD_EDITOR";
  },
): Promise<AttachTeamMemberResult> {
  const { orgId, userId, role } = params;

  const existing = await tx.brandTeamMember.findUnique({
    where: { brandId_userId: { brandId: orgId, userId } },
    select: { id: true, role: true },
  });
  if (existing) {
    if (existing.role !== role) {
      return {
        status: "role-conflict",
        memberId: existing.id,
        existingRole: existing.role,
      };
    }
    return { status: "already-member", memberId: existing.id };
  }

  const row = await tx.brandTeamMember.create({
    data: {
      brandId: orgId,
      userId,
      role,
      emailOnCreatorAlerts: defaultEmailOnCreatorAlertsForRole(role),
    },
    select: { id: true },
  });
  return { status: "added", memberId: row.id };
}

/**
 * Best-effort "you've been added to the team" email for an EXISTING member who
 * was just attached in a transaction (e.g. a VA accepting an invite). Split out
 * of inviteTeamMember so the membership row commits in the caller's tx while
 * this side effect stays POST-commit. Never throws; returns delivery status.
 */
export async function notifyTeamMemberAdded(params: {
  to: string;
  orgId: string;
  orgName: string;
  orgKind: TeamOrgKind;
}): Promise<boolean> {
  return sendTeamEmail(() => sendTeamAddedEmail(params));
}

/**
 * Run an email send, converting failure into a boolean. The catch logs WHICH
 * send failed but never the email body/params (the credentials body contains
 * the plaintext password — it must never reach logs).
 */
async function sendTeamEmail(send: () => Promise<void>): Promise<boolean> {
  try {
    await send();
    return true;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error(`[team-provision] team email send failed: ${message}`);
    return false;
  }
}
