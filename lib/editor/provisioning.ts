/**
 * lib/editor/provisioning.ts — EDITOR IDENTITY: SELF-SERVE APPLICATION, MANUAL
 * APPROVAL, AND THE ONBOARDING STAMP.
 *
 * ═══ THIS MODULE IS THE ONLY WRITER OF `EditorProfile` ═════════════════════
 * Application, review decision and onboarding completion are three writes to
 * one row, and keeping them in one file is what keeps the whole audit surface
 * one file wide. `__tests__/editor-profile-single-writer.test.ts` closes the
 * loop by statically asserting no other file writes `editorProfile`.
 *
 * ═══ APPROVAL MINTS THE EXISTING PLATFORM-ORG SEAT ═════════════════════════
 * There is NO parallel seat concept here. An approved editor gets an `EDITOR`
 * `BrandTeamMember` row in the Ripple platform org (`lib/platform-org.ts`) —
 * the exact seat every in-house editor already holds — so `requireEditor`,
 * `lib/editor/exclusivity.ts` and the middleware confinement keep working
 * untouched. An applicant who ALREADY holds an editor seat somewhere keeps it
 * and gains nothing extra: `EditorProfile` is an identity record, not a seat.
 *
 * ⛔ NO CREDITS, NO PAYOUT ACCOUNT, NO TAX FORM, NO EARNINGS. Approval grants a
 * seat and nothing else. There is no money model on this branch and this module
 * must never grow one.
 */
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { getOrCreatePlatformOrg } from "@/lib/platform-org";
import { EDITOR_STAFF_ROLES, EDITOR_TEAM_ROLE } from "@/lib/editor/session";
import type { EditorApplicationAnswers } from "@/lib/editor/application";

/**
 * `EditorProfile.status` — a plain String column (the `BrandTeamMember.role`
 * convention), so these four names are the whole vocabulary.
 *
 * REVOKED is distinct from REJECTED on purpose: access taken away is not the
 * same fact as an application turned down, and a revoked profile keeps its
 * `reviewedByUserId` provenance instead of being deleted.
 */
export const EDITOR_PROFILE_STATUS = {
  PENDING: "PENDING",
  APPROVED: "APPROVED",
  REJECTED: "REJECTED",
  REVOKED: "REVOKED",
} as const;

export type EditorProfileStatus =
  (typeof EDITOR_PROFILE_STATUS)[keyof typeof EDITOR_PROFILE_STATUS];

/** What an applicant's own surface (`/become-editor`) renders. */
export type EditorApplicationState =
  | "none"
  | "pending"
  | "approved"
  | "rejected"
  | "revoked";

export function applicationStateFor(
  profile: { status: string } | null | undefined,
): EditorApplicationState {
  if (!profile) return "none";
  switch (profile.status) {
    case EDITOR_PROFILE_STATUS.APPROVED:
      return "approved";
    case EDITOR_PROFILE_STATUS.REJECTED:
      return "rejected";
    case EDITOR_PROFILE_STATUS.REVOKED:
      return "revoked";
    default:
      return "pending";
  }
}

export type ApplyResult =
  | {
      ok: true;
      editorProfileId: string;
      state: EditorApplicationState;
      /** True when this call created the application (vs found an existing one). */
      created: boolean;
      /**
       * TRUE when the answers in this call were STORED. False means a decision
       * has already been taken on this account and the submitted answers were
       * DISCARDED — the route turns that into a 409 with a message, because the
       * one thing a form must never do is bin what somebody just typed without
       * saying so.
       */
      answersUpdated: boolean;
    }
  | { ok: false; status: 404; message: string };

/**
 * SELF-SERVE APPLICATION. Anyone signed in may call this. It GRANTS NOTHING:
 * the row is written `PENDING`, no seat is minted, and `requireEditor` still
 * 403s the applicant because they hold no editor `BrandTeamMember` row. It is a
 * REQUEST that is durable and reviewable instead of an email to the owner.
 *
 * IDEMPOTENT, but not INERT. A second submit never creates a second row, and
 * the two states get different rules:
 *
 *   PENDING → the answers are UPDATED IN PLACE. People fix a portfolio link
 *             that 404s, or notice they typed something wrong.
 *   ANY DECIDED STATE → the answers are REFUSED (`answersUpdated: false`). A
 *             decision was taken against a specific set of claims about
 *             somebody's work; letting them be edited afterwards would rewrite
 *             the evidence the decision was made on.
 *
 * ⚠️ AN EXISTING EDITOR MAY APPLY AND LOSE NOTHING. Someone seated the old way
 * (by `TeamInvite`) who fills in this form gets a PENDING profile — and
 * `requireEditor`'s onboarding gate only blocks `APPROVED` profiles, so their
 * access is untouched. See lib/editor/auth.ts.
 */
export async function applyToBecomeEditor(input: {
  userId: string;
  answers: EditorApplicationAnswers;
}): Promise<ApplyResult> {
  const user = await prisma.user.findUnique({
    where: { id: input.userId },
    select: { id: true },
  });
  if (!user) return { ok: false, status: 404, message: "No such user." };

  const existing = await prisma.editorProfile.findUnique({
    where: { userId: input.userId },
    select: { id: true, status: true },
  });

  // The blob and its one promoted scalar, built ONCE so they cannot disagree.
  // `portfolioUrl` is the link a reviewer actually clicks, which is why it is a
  // column rather than a key nobody can index inside the blob.
  const answerColumns = {
    answers: input.answers as unknown as Prisma.InputJsonValue,
    portfolioUrl: input.answers.portfolioUrls[0] ?? null,
  };

  const mayUpdateAnswers =
    !existing || existing.status === EDITOR_PROFILE_STATUS.PENDING;

  const profile = existing
    ? mayUpdateAnswers
      ? await prisma.editorProfile.update({
          where: { userId: input.userId },
          data: answerColumns,
          select: { id: true, status: true },
        })
      : existing
    : await prisma.editorProfile.create({
        data: {
          userId: input.userId,
          status: EDITOR_PROFILE_STATUS.PENDING,
          ...answerColumns,
        },
        select: { id: true, status: true },
      });

  return {
    ok: true,
    editorProfileId: profile.id,
    state: applicationStateFor(profile),
    created: !existing,
    answersUpdated: mayUpdateAnswers,
  };
}

export type ReviewDecision = "APPROVE" | "DECLINE";

export type ReviewResult =
  | {
      ok: true;
      editorProfileId: string;
      status: EditorProfileStatus;
      /** The platform-org seat id, when one had to be minted. */
      platformSeatId: string | null;
    }
  | { ok: false; status: 403 | 404; message: string };

/**
 * ADMIN REVIEW — approve or decline one application.
 *
 * ═══ TWO INDEPENDENT ADMIN CHECKS, ON PURPOSE ══════════════════════════════
 * The route calls `requireAdmin()` (session `adminRole`) AND this function
 * re-verifies against `User.adminRole` IN THE DATABASE. The second is not
 * redundant: it is what makes the rule hold for a FUTURE caller — a script, a
 * worker job, another route — that forgets the route guard. Fail-closed: an
 * unreadable actor is not an admin.
 *
 * ⚠️ APPROVING IS IDEMPOTENT AND `reviewedAt` MOVES. The seat upsert is safe to
 * repeat; re-approving simply re-stamps who last reviewed. Declining an already
 * approved editor writes `REJECTED` but deliberately does NOT remove their seat
 * — seat removal is org staff management (`/api/brand/team`), and a review
 * decision quietly deleting somebody's access from a different surface is how
 * two systems start disagreeing about who is an editor.
 */
export async function reviewEditorApplication(input: {
  actorUserId: string;
  targetUserId: string;
  decision: ReviewDecision;
  note?: string | null;
}): Promise<ReviewResult> {
  const actor = await prisma.user
    .findUnique({
      where: { id: input.actorUserId },
      select: { adminRole: true },
    })
    .catch(() => null);
  if (actor?.adminRole !== "ADMIN") {
    return {
      ok: false,
      status: 403,
      message: "Only an admin may review an editor application.",
    };
  }

  const existing = await prisma.editorProfile.findUnique({
    where: { userId: input.targetUserId },
    select: { id: true },
  });
  if (!existing) {
    return { ok: false, status: 404, message: "No application for that user." };
  }

  const approved = input.decision === "APPROVE";

  // The seat comes FIRST. If it fails, nothing is stamped and the admin can
  // retry — the alternative (an APPROVED profile with no seat) is an editor who
  // is told they are in and cannot open the workspace.
  const platformSeatId = approved
    ? await ensurePlatformEditorSeat(input.targetUserId)
    : null;

  const profile = await prisma.editorProfile.update({
    where: { userId: input.targetUserId },
    data: {
      status: approved
        ? EDITOR_PROFILE_STATUS.APPROVED
        : EDITOR_PROFILE_STATUS.REJECTED,
      reviewedAt: new Date(),
      reviewedByUserId: input.actorUserId,
      reviewNote: input.note?.trim() || null,
    },
    select: { id: true, status: true },
  });

  return {
    ok: true,
    editorProfileId: profile.id,
    status: profile.status as EditorProfileStatus,
    platformSeatId,
  };
}

/**
 * Ensure an approved editor holds an `EDITOR` seat in the RIPPLE PLATFORM ORG.
 *
 * Returns the seat id when one was minted, else null (they already had one).
 *
 * ⚠️ `isCreatorEnabled` IS SET AT THE SAME MOMENT, AND THIS IS THE MOMENT TO DO
 * IT. middleware.ts confines an account holding an editor seat to /editor
 * unless that flag is set — so without it, an ordinary Ripple creator who
 * applies to edit is locked out of their own dashboard the instant they are
 * approved. The flag only ADDS surfaces; it removes nothing.
 */
async function ensurePlatformEditorSeat(
  targetUserId: string,
): Promise<string | null> {
  await prisma.user.update({
    where: { id: targetUserId },
    data: { isCreatorEnabled: true },
  });

  const existingSeat = await prisma.brandTeamMember.findFirst({
    where: { userId: targetUserId, role: { in: [...EDITOR_STAFF_ROLES] } },
    select: { id: true },
  });
  // Already an editor somewhere — a second seat would add nothing and would
  // widen `requireEditor().brandIds` with an org they were never invited to.
  if (existingSeat) return null;

  const platformOrg = await getOrCreatePlatformOrg(prisma);
  const seat = await prisma.brandTeamMember.upsert({
    where: {
      brandId_userId: { brandId: platformOrg.id, userId: targetUserId },
    },
    create: {
      brandId: platformOrg.id,
      userId: targetUserId,
      role: EDITOR_TEAM_ROLE,
    },
    update: { role: EDITOR_TEAM_ROLE },
    select: { id: true },
  });
  return seat.id;
}

/**
 * Stamp `onboardingCompletedAt` — the one write that clears the gate in
 * `requireEditor`.
 *
 * Only an APPROVED profile can complete onboarding: stamping a PENDING one
 * would leave a decided-looking row for an application nobody has read.
 * Idempotent — a second call keeps the FIRST timestamp, which is the audit
 * fact.
 *
 * Returns null when there is no profile to stamp. It must never CREATE one:
 * an editor seated the old way has no profile ON PURPOSE (see the gate in
 * lib/editor/auth.ts) and minting one here would invent an application nobody
 * submitted.
 */
export async function completeEditorOnboarding(
  userId: string,
): Promise<Date | null> {
  const existing = await prisma.editorProfile.findUnique({
    where: { userId },
    select: { status: true, onboardingCompletedAt: true },
  });
  if (!existing || existing.status !== EDITOR_PROFILE_STATUS.APPROVED) {
    return null;
  }
  if (existing.onboardingCompletedAt) return existing.onboardingCompletedAt;

  const updated = await prisma.editorProfile.update({
    where: { userId },
    data: { onboardingCompletedAt: new Date() },
    select: { onboardingCompletedAt: true },
  });
  return updated.onboardingCompletedAt;
}
