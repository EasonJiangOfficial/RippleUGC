/**
 * lib/editor/provisioning.ts — EDITOR PROVISIONING: SELF-SERVE SIGNUP, MANUAL
 * APPROVAL.
 *
 * ═══ THE RULE, AS THE OWNER RESTATED IT (2026-08-11) ═══════════════════════
 * Verbatim: *"they should be able to just sign up to Ripple and then start
 * editing… Right now just make them the editor accounts so they can sign up and
 * then I manually approve them."*
 *
 * ⚠️ THIS SUPERSEDES Q15's "Editors should only be added in admin", and the
 * inference this file used to carry ("if the owner meant a fully self-serve
 * editor signup that auto-grants editor status, this is wrong and must be
 * revisited") is now RESOLVED: he did mean self-serve signup, and he did NOT
 * mean auto-grant.
 *
 * THE ADMIN GATE MOVED FROM CREATION TO APPROVAL. It was not removed:
 *
 *   {@link registerSelfServeEditor}  — anyone signed in. Writes a PENDING row
 *       (`approvedAt: null`). Grants NOTHING: no /editor seat, no pool
 *       visibility, no job digest. It is a REQUEST that is now durable and
 *       visible instead of an email to the owner.
 *   {@link provisionMarketplaceEditor} — admin only, DB-re-verified. Stamps
 *       `approvedAt` and mints the workspace seat. This is both "admin adds an
 *       editor directly" and "admin approves an applicant"; they were always the
 *       same write, and keeping them one function is what stops the two paths
 *       from drifting into two different notions of "approved".
 *
 * This module is STILL the ONLY place that writes `EditorProfile`, which is what
 * keeps the whole audit surface one file wide. Every ADMIN entrypoint
 * re-verifies the actor against `User.adminRole` IN THE DATABASE — not against a
 * session claim — so a future caller that forgets a route guard still cannot
 * approve anybody. `lib/editor/__tests__/admin-only-provisioning.test.ts` closes
 * the loop by statically asserting no other file writes `editorProfile`.
 *
 * ✅ NO LONGER DEFERRED (owner, 2026-08-15): *"for the application there should
 * be questions right now I just click the button and it just sends it"*. The
 * portfolio submission the 08-11 ruling put off is now REQUIRED, and
 * `registerSelfServeEditor` will not record an application without it. The
 * questions and their validation live in `lib/editor/application.ts`; this
 * module remains the only writer of the columns they land in.
 *
 * ═══ THE ONE-ORG SEAT RULE IS RESPECTED, NOT BYPASSED ══════════════════════
 * A GLOBAL editor is seated in the RIPPLE PLATFORM ORG, so they hold exactly ONE
 * confined staff seat and `lib/team/provision.ts`'s cross-org guard is satisfied.
 * This module never creates a second confined seat for anybody, and never
 * modifies an existing one. Joining a brand or community LATER is additive and
 * handled by the ordinary staff-invite door — see the platform-org carve-out in
 * lib/team/seat-conflict.ts and the seat preference in lib/editor/auth.ts.
 */
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { getOrCreatePlatformOrg } from "@/lib/platform-org";
import { EDITOR_STAFF_ROLES } from "@/lib/editor/session";
import type { EditorApplicationAnswers } from "@/lib/editor/application";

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
    select: { id: true, isCreatorEnabled: true },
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

  if (!user.isCreatorEnabled) {
    await prisma.user.update({
      where: { id: input.userId },
      data: { isCreatorEnabled: true },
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
      grantedByUserId: input.actorUserId,
    },
    update: {
      globalScope,
      active: true,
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
    select: { id: true },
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
    data: { active: false, grantedByUserId: input.actorUserId },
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
 * Ensure a global editor holds an EDITOR seat in the RIPPLE PLATFORM ORG.
 *
 * This is what keeps global scope compatible with the one-org rule: the editor
 * gets ONE seat, in Ripple's own org, and `requireEditor()` resolves it as their
 * acting org exactly as it would any other seat. If they already hold an editor
 * seat (in this org or a brand org) nothing is created — they become "both".
 *
 * Returns the seat id when one was minted, else null.
 */
async function ensurePlatformEditorSeat(
  targetUserId: string,
): Promise<string | null> {
  const existingEditorSeat = await prisma.brandTeamMember.findFirst({
    where: { userId: targetUserId, role: { in: [...EDITOR_STAFF_ROLES] } },
    select: { id: true },
  });
  // Already an editor somewhere — do NOT mint a second confined seat. That is
  // precisely the thing lib/team/provision.ts refuses, and global scope does not
  // need it: reach comes from EditorProfile, not from seats.
  if (existingEditorSeat) return null;

  const platformOrg = await getOrCreatePlatformOrg(prisma);
  const seat = await prisma.brandTeamMember.upsert({
    where: {
      brandId_userId: { brandId: platformOrg.id, userId: targetUserId },
    },
    create: {
      brandId: platformOrg.id,
      userId: targetUserId,
      role: "EDITOR",
    },
    update: { role: "EDITOR" },
    select: { id: true },
  });
  return seat.id;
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
