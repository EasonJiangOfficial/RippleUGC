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
import bcrypt from "bcryptjs";
import { prisma } from "@/lib/prisma";
import { getOrCreatePlatformOrg } from "@/lib/platform-org";
import { EDITOR_STAFF_ROLES, EDITOR_TEAM_ROLE } from "@/lib/editor/session";
import type { EditorApplicationAnswers } from "@/lib/editor/application";
import { localeForCountry } from "@/lib/i18n/locales";
import { enqueueEmail, normaliseEmail } from "@/lib/email/outbox";
import { buildEditorApplicationApprovedEmail } from "@/lib/email/editor-marketplace";

/**
 * `EditorProfile.status` — a plain String column (the `BrandTeamMember.role`
 * convention), so these four names are the whole vocabulary.
 *
 * REVOKED is distinct from REJECTED on purpose: access taken away is not the
 * same fact as an application turned down, and a revoked profile keeps its
 * `reviewedByUserId` provenance instead of being deleted.
 */
/** Same bcrypt cost as the register route and lib/team/provision.ts. */
const BCRYPT_COST = 12;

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
    select: { id: true, editorLocale: true },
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

  /**
   * ─── THE COUNTRY, AND THE LANGUAGE IT SEEDS (owner, 2026-08-27) ──────────
   * Verbatim: *"when theyre creating their eidtor account they should choose
   * where theyre from ... and the languaeg switcher shoudl set the default
   * language to whatever chioce they select"*.
   *
   * ⚠️ THE LANGUAGE IS SEEDED ONCE AND NEVER RE-SEEDED. `editorLocale` is
   * written ONLY when it is still null, so an editor who applied from India,
   * switched their workspace to English, and then edits a pending application
   * keeps English. "Set the default" is a starting point; re-deriving it on
   * every write would turn it into a lock, which is the opposite of the
   * language SWITCHER the same owner asked for.
   *
   * ⚠️ ON `User`, NOT ON `EditorProfile`. The existing editor roster has no
   * profile row at all (see app/editor/layout.tsx), and `User` is the one row
   * every editor identity has. See the schema docblock.
   *
   * Only reached when the answers were actually stored: a decided application
   * is not re-read, so it must not quietly rewrite the person's language
   * either.
   */
  if (mayUpdateAnswers) {
    await prisma.user.update({
      where: { id: input.userId },
      data: {
        editorCountry: input.answers.country,
        ...(user.editorLocale
          ? {}
          : { editorLocale: localeForCountry(input.answers.country) }),
      },
    });
  }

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
 * repeat; re-approving simply re-stamps who last reviewed (and never moves the
 * original `approvedAt`). Declining writes `REJECTED` for someone who was never
 * approved and `REVOKED` for someone who was — the two are different sentences
 * to the person reading /become-editor, and `approvedAt` is what tells them
 * apart. It clears `active`, so the decision reaches the pool gate, but
 * deliberately does NOT remove their seat — seat removal is org staff
 * management (`/api/brand/team`), and a review decision quietly deleting
 * somebody's access from a different surface is how two systems start
 * disagreeing about who is an editor.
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

  // The applicant's address rides along on the lookup that is already
  // happening — see `notifyApprovedEditor` for why it is read at all.
  const existing = await prisma.editorProfile.findUnique({
    where: { userId: input.targetUserId },
    select: {
      id: true,
      approvedAt: true,
      user: { select: { email: true, name: true } },
    },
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

  const now = new Date();
  const profile = await prisma.editorProfile.update({
    where: { userId: input.targetUserId },
    data: {
      status: approved
        ? EDITOR_PROFILE_STATUS.APPROVED
        : existing.approvedAt
          ? EDITOR_PROFILE_STATUS.REVOKED
          : EDITOR_PROFILE_STATUS.REJECTED,
      // ⚠️ THE GATE COLUMNS, NOT JUST `status`. Every surface that decides
      // whether an approved editor can actually DO anything reads `approvedAt`
      // and `active` — lib/editor/scope.ts, lib/editor/course-access.ts,
      // app/editor/roadmap/page.tsx, app/editor/course/page.tsx. Stamping only
      // `status` produced an editor who had been told they were in (by the
      // email sent below) and could open nothing the email links to.
      //
      // The FIRST approval instant is the audit fact and is never overwritten,
      // matching `provisionMarketplaceEditor`. A decline leaves it alone, so
      // (approvedAt, active) still distinguishes a rejected applicant from a
      // revoked editor.
      approvedAt: approved ? (existing.approvedAt ?? now) : undefined,
      active: approved,
      reviewedAt: now,
      reviewedByUserId: input.actorUserId,
      reviewNote: input.note?.trim() || null,
    },
    select: { id: true, status: true },
  });

  // AFTER the decision is committed, and it can never undo it. See below.
  if (approved) await notifyApprovedEditor(input.targetUserId, existing.user);

  return {
    ok: true,
    editorProfileId: profile.id,
    status: profile.status as EditorProfileStatus,
    platformSeatId,
  };
}

/**
 * TELL THE APPLICANT THEY GOT IN.
 *
 * `/become-editor` promises "we email you when your application is approved",
 * and until this existed the promise was empty: approve and decline both sent
 * NOTHING — no email, no notification — so an applicant had to keep re-opening
 * the page to find out. `buildEditorApplicationApprovedEmail` had been written
 * for exactly this and had ZERO callers.
 *
 * ⚠️ BEST-EFFORT, AND STRICTLY AFTER THE WRITE. The seat and the APPROVED row
 * are the durable facts; this is only how the person finds out. It is awaited
 * (never floated — a rejected floating promise is an unhandled rejection that
 * fails a test run at teardown) and it swallows its own failure, so a mail
 * outage can never 500 the admin, and can never tempt anyone into rolling an
 * approval back — an editor who is approved in the database and un-emailed is
 * recoverable; one whose approval was reverted because the mailer blipped is a
 * seat that silently vanished.
 *
 * ⚠️ IT DOES NOT SAY "YOU CAN CLAIM JOBS NOW" — the template's own docblock
 * explains why (approval is not the last gate; the onboarding roadmap is).
 *
 * ⛔ THERE IS NO DECLINE EMAIL, because there is no decline TEMPLATE, so the
 * form copy promises a reply only on approval. If one is ever written, send it
 * from here — not from a route — so both provisioning paths get it.
 */
async function notifyApprovedEditor(
  userId: string,
  user: { email: string | null; name: string | null } | null | undefined,
): Promise<void> {
  if (!user?.email) return;
  try {
    const { subject, html } = buildEditorApplicationApprovedEmail({
      name: user.name,
      marketplacePath: "/editor/marketplace",
      onboardingPath: "/editor/onboarding",
    });
    await enqueueEmail({
      // Keyed on the USER, not the review: re-approving is idempotent
      // (`reviewedAt` just moves), so a second approval must not send a
      // second "you're approved".
      messageKey: `editor-application-approved:${userId}`,
      to: user.email,
      subject,
      html,
    });
  } catch (err) {
    console.error(
      `[editor/provisioning] approval email enqueue failed for ${userId}:`,
      err instanceof Error ? err.message : String(err),
    );
  }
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

/**
 * PUT THE ONBOARDING PAGE AWAY, OR BRING IT BACK. Display only.
 *
 * Owner, 2026-08-29: *"After the editor completes the onboarding they should be
 * able to dismiss the page and it should disappear"*.
 *
 * ⛔ IT WRITES `onboardingDismissedAt` AND NOTHING ELSE, DELIBERATELY. This is
 * not a general-purpose profile updater and must never grow into one: this
 * module is the SINGLE WRITER of `EditorProfile` precisely so "can this make
 * somebody an editor?" is answerable by reading one file, and that invariant is
 * pinned by `editor-profile-single-writer.test.ts` and
 * `admin-only-provisioning.test.ts`. A narrow, purpose-named function is how a
 * display preference gets persisted without opening that boundary.
 *
 * ⚠️ NOT A COMPLETION FLAG. `onboardingCompletedAt` (directly above) stays the
 * truth for the acknowledged brief, and the roadmap's Discord / PayPal / tax
 * steps stay live predicates. Setting this changes NOTHING an editor may do.
 *
 * ⚠️ THE COUNT IS READ. An editor seated the old way has no `EditorProfile`
 * row at all, so 0 matched rows is a legitimate answer and is reported as
 * `false` rather than thrown — the caller answers 200 either way, because there
 * is nothing to hide for somebody with no profile. What is NOT acceptable is
 * ignoring the count entirely, which is how this repo has twice shipped a write
 * that silently did nothing.
 *
 * @returns true when a row was actually stamped.
 */
export async function setEditorOnboardingDismissed(
  userId: string,
  dismissed: boolean,
): Promise<boolean> {
  const { count } = await prisma.editorProfile.updateMany({
    where: { userId },
    data: { onboardingDismissedAt: dismissed ? new Date() : null },
  });
  return count > 0;
}

/**
 * EVERY editor reaches the whole Ripple pool. Owner, verbatim: *"All the editors
 * on the platform should be already included in general for Ripple"* and *"Don't
 * limit them."*
 *
 * ⚠️ THE ASYMMETRY WITH THE COLUMN DEFAULT IS GONE. This constant used to be
 * true while `EditorProfile.globalScope` defaulted false, and the schema prose
 * argued at length for that gap. The column now defaults TRUE as well, so the
 * two agree — the constant survives only as the named, greppable expression of
 * the ruling for the code paths that pass the value explicitly.
 */
export const EDITOR_SIGNUP_DEFAULT_GLOBAL_SCOPE = true;

export type EditorProvisionSource =
  /** Admin picked an existing user and made them a marketplace editor. */
  | "ADMIN_DIRECT"
  /** Admin approved someone who arrived through the editor-signup path. */
  | "EDITOR_SIGNUP_APPROVAL";

export type ProvisionEditorResult =
  | {
      ok: true;
      editorProfileId: string;
      globalScope: boolean;
      /** True when the profile was created by this call (vs updated). */
      created: boolean;
      /** The platform-org seat id, when one had to be minted for a global editor. */
      platformSeatId: string | null;
    }
  | {
      ok: false;
      status: 403 | 404;
      reason: "NOT_ADMIN" | "USER_NOT_FOUND";
      message: string;
    };

/** What {@link registerSelfServeEditor} did. */
export type SelfServeEditorResult =
  | {
      ok: true;
      editorProfileId: string;
      /** "pending" ⇒ awaiting the owner. "approved" ⇒ already an editor. */
      state: "pending" | "approved" | "revoked";
      /** True when this call created the application (vs found an existing one). */
      created: boolean;
      /**
       * TRUE when the answers in this call were STORED. False means a decision
       * has already been taken on this account and the submitted answers were
       * DISCARDED — the route turns that into a 409 with a message, because the
       * one thing a form must never do is throw away what somebody just typed
       * without saying so.
       */
      answersUpdated: boolean;
    }
  | {
      ok: false;
      status: 404;
      reason: "USER_NOT_FOUND";
      message: string;
    };

/**
 * SELF-SERVE EDITOR SIGNUP — the owner's *"just make them the editor accounts so
 * they can sign up and then I manually approve them"*.
 *
 * Writes a PENDING profile: `approvedAt` null, `active` true, `globalScope`
 * true. Deliberately grants nothing on its own —
 *
 *   · NO workspace seat is minted here. That is what keeps a pending applicant
 *     OUT of the /editor confinement in middleware.ts (which triggers on holding
 *     an EDITOR `BrandTeamMember` seat, not on this row) — so applying does not
 *     cost them their creator surface while they wait. The seat is minted at
 *     APPROVAL, by `provisionMarketplaceEditor`.
 *   · `editRequestScopeWhere` returns null and `editorsInScopeForRequest` skips
 *     them, so a pending applicant can claim nothing and is not emailed about
 *     jobs they cannot take.
 *
 * IDEMPOTENT. A second submit returns the existing row and its state rather than
 * resetting anything: re-applying must never un-approve an approved editor, and
 * must never silently resurrect a REVOKED one (`active: false` is preserved and
 * reported, so the UI can say "contact us" instead of "we got your
 * application"). That is the whole reason revoked and pending are different
 * columns.
 *
 * ═══ WHAT A SECOND SUBMIT DOES WITH THE ANSWERS (owner, 2026-08-15) ════════
 * Idempotent is not the same as INERT, and the two states get different rules:
 *
 *   PENDING  → the answers are UPDATED IN PLACE. People fix a portfolio link
 *              that 404s, or notice they typed their Discord handle wrong. The
 *              row is the same row (`created: false`), so no second application
 *              is ever created; only its contents move.
 *   APPROVED
 *   REVOKED  → the answers are REFUSED (`answersUpdated: false`). A decision has
 *              been taken against a specific set of claims about somebody's
 *              work; letting them be edited afterwards would rewrite the
 *              evidence the decision was made on. The caller is TOLD (409), it
 *              is never a silent no-op.
 *
 * `applicationAnswers`, `portfolioUrl` and `weeklyVideoCapacity` are written by
 * THIS FUNCTION AND NOWHERE ELSE, in one statement — the two scalars are a cache
 * of the blob, and a second writer is how a cache starts lying.
 *
 * `isCreatorEnabled` is set at the same time, and this is the moment to do it:
 * once approval mints the editor seat, middleware.ts confines the account to
 * /editor unless this flag is set — so without it, an ordinary Ripple creator who
 * applies to edit would be locked out of their own dashboard the instant they
 * were approved. The flag only ADDS surfaces; it removes nothing.
 */
export async function registerSelfServeEditor(input: {
  userId: string;
  /**
   * REQUIRED. An application with no answers is the exact thing the owner
   * complained about, so it is not expressible here — not optional with a
   * default, not nullable. `app/api/become-editor/route.ts` parses the body
   * with `editorApplicationSchema` before this is ever called.
   */
  answers: EditorApplicationAnswers;
}): Promise<SelfServeEditorResult> {
  const user = await prisma.user.findUnique({
    where: { id: input.userId },
    select: { id: true, isCreatorEnabled: true, editorLocale: true },
  });
  if (!user) {
    return {
      ok: false,
      status: 404,
      reason: "USER_NOT_FOUND",
      message: "No such user.",
    };
  }

  const existing = await prisma.editorProfile.findUnique({
    where: { userId: input.userId },
    select: { id: true, approvedAt: true, active: true },
  });

  // The blob and its two promoted scalars, built ONCE so they cannot disagree.
  const answerColumns = {
    applicationAnswers: input.answers as unknown as Prisma.InputJsonValue,
    portfolioUrl: input.answers.portfolioUrls[0] ?? null,
    weeklyVideoCapacity: input.answers.weeklyVideoCapacity,
  };

  // ⚠️ PENDING ONLY. `existing.approvedAt` set, or `active` false, means a
  // decision has been taken — the answers it was taken on are not editable.
  const mayUpdateAnswers = !existing || (!existing.approvedAt && existing.active);

  const profile = existing
    ? mayUpdateAnswers
      ? await prisma.editorProfile.update({
          where: { userId: input.userId },
          data: answerColumns,
          select: { id: true, approvedAt: true, active: true },
        })
      : existing
    : await prisma.editorProfile.create({
        data: {
          userId: input.userId,
          globalScope: EDITOR_SIGNUP_DEFAULT_GLOBAL_SCOPE,
          active: true,
          // approvedAt intentionally omitted → NULL → pending.
          ...answerColumns,
        },
        select: { id: true, approvedAt: true, active: true },
      });

  /**
   * ⚠️ THE SAME COUNTRY/LANGUAGE WRITE AS `applyToBecomeEditor` ABOVE, AND
   * THAT DUPLICATION IS NOT AN ACCIDENT. The 2026-08-26 catch-up merge left
   * TWO writers of an editor application in this module — that one, which
   * app/api/become-editor/route.ts actually calls, and this one, which the
   * tests cover and no route reaches. Consolidating them is a real piece of
   * work (they write different column sets: `answers`/`status` vs
   * `applicationAnswers`/`approvedAt`) and doing it inside a translation
   * feature would be the wrong place. So both writers persist the country,
   * because the alternative is that whoever wires this one up later loses
   * every applicant's language and nothing fails.
   *
   * Seeded ONCE, never re-seeded: see the twin's docblock for why.
   */
  const localeSeed = user.editorLocale
    ? {}
    : { editorLocale: localeForCountry(input.answers.country) };

  if (!user.isCreatorEnabled) {
    await prisma.user.update({
      where: { id: input.userId },
      data: {
        isCreatorEnabled: true,
        ...(mayUpdateAnswers
          ? { editorCountry: input.answers.country, ...localeSeed }
          : {}),
      },
    });
  } else if (mayUpdateAnswers) {
    await prisma.user.update({
      where: { id: input.userId },
      data: { editorCountry: input.answers.country, ...localeSeed },
    });
  }

  return {
    ok: true,
    editorProfileId: profile.id,
    state: !profile.active
      ? "revoked"
      : profile.approvedAt
        ? "approved"
        : "pending",
    created: !existing,
    answersUpdated: mayUpdateAnswers,
  };
}

/**
 * Grant, or APPROVE, marketplace editor status. Admin only.
 *
 * This is the approval action for a self-serve applicant AND the direct grant
 * for a user an admin picks — one write, because they produce the same state and
 * two implementations would eventually disagree about what "approved" means.
 * `approvedAt` is stamped on both paths and is what actually unlocks claiming.
 *
 * ⚠️ RE-APPROVING AN ALREADY-APPROVED EDITOR DOES NOT MOVE `approvedAt`. The
 * original approval instant is the audit fact; an admin flipping someone's scope
 * months later must not rewrite when they were let in.
 *
 * @param actorUserId  the ADMIN performing this. Re-verified against the DB.
 * @param targetUserId the user becoming a marketplace editor.
 * @param globalScope  omit for the general Ripple pool (the owner's default).
 */
export async function provisionMarketplaceEditor(input: {
  actorUserId: string;
  targetUserId: string;
  source: EditorProvisionSource;
  globalScope?: boolean;
}): Promise<ProvisionEditorResult> {
  // ── ADMIN RE-VERIFICATION, FROM THE DATABASE. ───────────────────────────
  const admin = await assertActorIsAdmin(input.actorUserId);
  if (!admin) {
    return {
      ok: false,
      status: 403,
      reason: "NOT_ADMIN",
      message:
        "Only an admin may add an editor. Editor status is never granted by a self-serve path.",
    };
  }

  const target = await prisma.user.findUnique({
    where: { id: input.targetUserId },
    select: { id: true },
  });
  if (!target) {
    return {
      ok: false,
      status: 404,
      reason: "USER_NOT_FOUND",
      message: "No such user.",
    };
  }

  // Owner, 2026-08-11: *"All the editors on the platform should be already
  // included in general for Ripple… Don't limit them."* So BOTH sources default
  // to the general pool now — the old `ADMIN_DIRECT ? false` branch encoded the
  // superseded "conservative" default and would have kept minting brand-only
  // editors from the admin panel. An admin can still pass `false` explicitly;
  // that is now a deliberate downgrade rather than a default.
  const globalScope = input.globalScope ?? EDITOR_SIGNUP_DEFAULT_GLOBAL_SCOPE;

  // A GLOBAL editor needs a seat so `requireEditor()` can resolve an acting org
  // — and it must be the PLATFORM org, so they still hold exactly ONE confined
  // staff seat. A user who already holds an editor seat somewhere keeps it: they
  // become "both" (brand + global), which Q15 explicitly allows.
  let platformSeatId: string | null = null;
  if (globalScope) {
    platformSeatId = await ensurePlatformEditorSeat(input.targetUserId);
  }

  const existing = await prisma.editorProfile.findUnique({
    where: { userId: input.targetUserId },
    select: { id: true, approvedAt: true },
  });

  const now = new Date();
  const profile = await prisma.editorProfile.upsert({
    where: { userId: input.targetUserId },
    create: {
      userId: input.targetUserId,
      globalScope,
      active: true,
      approvedAt: now,
      // ⚠️ BOTH MODELS, ONE WRITE. `approvedAt` is what the editor GATES read
      // (lib/editor/scope.ts, course-access.ts, the roadmap page); `status` is
      // what the APPLICANT's own /become-editor screen reads and what
      // `completeEditorOnboarding` requires. Stamping only one produced an
      // editor who was let into the pool and still told "under review" — or
      // approved and locked out of the onboarding the approval email links to.
      status: EDITOR_PROFILE_STATUS.APPROVED,
      grantedByUserId: input.actorUserId,
    },
    update: {
      globalScope,
      active: true,
      status: EDITOR_PROFILE_STATUS.APPROVED,
      // The FIRST approval is the audit fact and is never overwritten; a
      // re-grant of someone already approved leaves it where it is. A REVOKED
      // editor being re-admitted keeps their original date too — `active` is
      // what changed, not when they were let in.
      approvedAt: existing?.approvedAt ?? now,
      // Provenance is refreshed on a re-grant: the LAST admin to act owns it.
      grantedByUserId: input.actorUserId,
      grantedAt: now,
    },
    select: { id: true, globalScope: true },
  });

  return {
    ok: true,
    editorProfileId: profile.id,
    globalScope: profile.globalScope,
    created: !existing,
    platformSeatId,
  };
}

/**
 * Turn a marketplace editor OFF (admin only).
 *
 * SOFT: `active = false` rather than a delete, so `grantedByUserId` provenance
 * survives and a re-grant is auditable. An inactive profile reaches nothing —
 * `editRequestScopeWhere` returns null for it.
 *
 * Their CLAIMED requests are deliberately NOT touched here: yanking work an
 * editor may be mid-way through belongs to the Q14 sweep, which will return the
 * request to the pool on the delivery deadline. Silently reassigning it now would
 * duplicate effort.
 */
export async function revokeMarketplaceEditor(input: {
  actorUserId: string;
  targetUserId: string;
}): Promise<ProvisionEditorResult> {
  const admin = await assertActorIsAdmin(input.actorUserId);
  if (!admin) {
    return {
      ok: false,
      status: 403,
      reason: "NOT_ADMIN",
      message: "Only an admin may change editor status.",
    };
  }

  const existing = await prisma.editorProfile.findUnique({
    where: { userId: input.targetUserId },
    select: { id: true, approvedAt: true },
  });
  if (!existing) {
    return {
      ok: false,
      status: 404,
      reason: "USER_NOT_FOUND",
      message: "This user is not a marketplace editor.",
    };
  }

  const profile = await prisma.editorProfile.update({
    where: { userId: input.targetUserId },
    data: {
      active: false,
      // ⚠️ REVOKED AND REJECTED ARE NOT THE SAME SENTENCE, and `approvedAt`
      // already tells them apart — the schema's own table: (set, false) =
      // revoked, (null, false) = rejected. Turning off `active` without moving
      // `status` left a revoked editor reading "approved" on /become-editor,
      // which is the exact lie the two-column design exists to prevent.
      status: existing.approvedAt
        ? EDITOR_PROFILE_STATUS.REVOKED
        : EDITOR_PROFILE_STATUS.REJECTED,
      grantedByUserId: input.actorUserId,
    },
    select: { id: true, globalScope: true },
  });

  return {
    ok: true,
    editorProfileId: profile.id,
    globalScope: profile.globalScope,
    created: false,
    platformSeatId: null,
  };
}

/**
 * Flip an existing editor between brand-scoped and global (admin only). Q15
 * calls scope "an option for them", so it is settable after the fact rather than
 * fixed at creation.
 */
export async function setMarketplaceEditorScope(input: {
  actorUserId: string;
  targetUserId: string;
  globalScope: boolean;
}): Promise<ProvisionEditorResult> {
  return provisionMarketplaceEditor({
    actorUserId: input.actorUserId,
    targetUserId: input.targetUserId,
    source: "ADMIN_DIRECT",
    globalScope: input.globalScope,
  });
}

/**
 * Verify the actor is an admin FROM THE DATABASE.
 *
 * Fail-closed on a DB error (mirrors `requireEditor`'s `.catch(() => null)`
 * posture): an unreadable actor is not an admin.
 */
async function assertActorIsAdmin(actorUserId: string): Promise<boolean> {
  const actor = await prisma.user
    .findUnique({
      where: { id: actorUserId },
      select: { adminRole: true },
    })
    .catch(() => null);
  return actor?.adminRole === "ADMIN";
}


/**
 * Flip the job-digest email for one editor.
 *
 * ═══ WHY THIS LIVES HERE AND NOT NEXT TO THE FEATURE ══════════════════════
 * It is a preference, not an access grant — but it is a WRITE against
 * `editorProfile`, and `__tests__/admin-only-provisioning.test.ts` enforces a
 * deliberately CRUDE rule: no file outside this module writes that table at
 * all. Its docblock says so, and says the fix for a violation is to route the
 * write through here rather than widen the allowlist. That crudeness is the
 * point — a guard that tried to distinguish "access field" from "preference
 * field" is a guard somebody could out-clever later by adding `active` to the
 * "preferences" list. So the preference write comes to the audited module.
 *
 * Returns FALSE when there is no `EditorProfile` to write. It must never
 * CREATE one: that would hand marketplace participation to somebody an admin
 * never granted it to, which is exactly the Q15 rule this file exists to hold.
 */
export async function setEditorJobEmails(
  editorUserId: string,
  enabled: boolean,
): Promise<boolean> {
  const existing = await prisma.editorProfile.findUnique({
    where: { userId: editorUserId },
    select: { emailOnNewJobs: true },
  });
  if (!existing) return false;
  await prisma.editorProfile.update({
    where: { userId: editorUserId },
    data: { emailOnNewJobs: enabled },
  });
  return true;
}

/**
 * ═══ OWNER-CREATED EDITOR ACCOUNTS ═════════════════════════════════════════
 * Owner, 2026-08-31: *"Become Editor is a way to apply to become an editor for
 * Ripple but allow an admin like me to basically make editor accounts and then
 * set passwords And set emails"*.
 *
 * `/become-editor` is the PUBLIC application path and is untouched. This is the
 * path for an editor Ripple has already hired, who should not have to apply to
 * a company that has hired them.
 *
 * ⚠️ IT IS NOT A SECOND WAY TO MINT AN EDITOR. It creates the `User` row and
 * then calls `provisionMarketplaceEditor` — the exact function an admin's
 * Approve button runs — so an owner-created editor and an approved applicant
 * are the same state by construction, not by two implementations agreeing. Any
 * future gate added to approval reaches this path for free.
 *
 * ⛔ THE PLAINTEXT PASSWORD LIVES ONLY IN THIS SCOPE. It flows into bcrypt and
 * nowhere else — never logged, never returned, never stored. The owner typed
 * it and already knows it; echoing it back only creates copies of a credential.
 */
export type CreateEditorAccountResult =
  | {
      ok: true;
      userId: string;
      editorProfileId: string;
      globalScope: boolean;
      platformSeatId: string | null;
    }
  | {
      ok: false;
      status: 403 | 409 | 500;
      reason: "NOT_ADMIN" | "EMAIL_TAKEN" | "PROVISION_FAILED";
      message: string;
    };

export async function createEditorAccount(input: {
  actorUserId: string;
  email: string;
  /** Plaintext, min length enforced by the caller's schema. Hashed here. */
  password: string;
  name?: string | null;
  globalScope?: boolean;
}): Promise<CreateEditorAccountResult> {
  // Same DB re-verification as every other write in this module, for the same
  // reason: the rule has to hold for a caller that forgets the route guard.
  if (!(await assertActorIsAdmin(input.actorUserId))) {
    return {
      ok: false,
      status: 403,
      reason: "NOT_ADMIN",
      message: "Only an admin may create an editor account.",
    };
  }

  const email = normaliseEmail(input.email);
  const existing = await prisma.user.findUnique({
    where: { email },
    select: { id: true },
  });
  // A clear 409, never a unique-violation 500, and never a silent password
  // reset of somebody's existing account from an admin form.
  if (existing) {
    return {
      ok: false,
      status: 409,
      reason: "EMAIL_TAKEN",
      message:
        "That email already has an account. Leave the password blank to grant it editor access instead.",
    };
  }

  const created = await prisma.user.create({
    data: {
      email,
      name: input.name?.trim() || email.split("@")[0],
      passwordHash: await bcrypt.hash(input.password, BCRYPT_COST),
      // The owner hands these credentials over directly, so there is no address
      // to verify — and `emailVerified` is a hard gate in the credentials
      // provider (lib/auth/credentials.ts), so without it the account the owner
      // just made cannot sign in. That is the exact failure this path exists to
      // avoid.
      emailVerified: true,
      // Staff, not a creator signing up: the onboarding tour is not theirs.
      onboardingCompleted: true,
    },
    select: { id: true },
  });

  const granted = await provisionMarketplaceEditor({
    actorUserId: input.actorUserId,
    targetUserId: created.id,
    source: "ADMIN_DIRECT",
    globalScope: input.globalScope,
  });
  if (!granted.ok) {
    // The account exists and holds no editor status. Say so plainly rather
    // than deleting a credential-bearing row out from under a retry.
    return {
      ok: false,
      status: 500,
      reason: "PROVISION_FAILED",
      message: `Account created, but granting editor status failed: ${granted.message}`,
    };
  }

  return {
    ok: true,
    userId: created.id,
    editorProfileId: granted.editorProfileId,
    globalScope: granted.globalScope,
    platformSeatId: granted.platformSeatId,
  };
}
