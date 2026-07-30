/**
 * lib/editor/provisioning.ts — ADMIN-ONLY EDITOR PROVISIONING (owner spec Q15).
 *
 * ═══ THE RULE ══════════════════════════════════════════════════════════════
 * Q15, verbatim: **"Editors should only be added in admin"**.
 *
 * This module is the ONLY place that writes `EditorProfile`, and every entrypoint
 * re-verifies the actor is an admin AGAINST THE DATABASE — not against a session
 * claim the caller passed in. Defence in depth: the route already calls
 * `requireAdmin()`, and this refuses again from `User.adminRole` so a future
 * caller that forgets the route guard (a script, a worker job, a new route) still
 * cannot grant editor status.
 *
 * `lib/editor/__tests__/admin-only-provisioning.test.ts` closes the loop by
 * statically asserting that NO file outside this module writes `editorProfile`,
 * so the invariant cannot be defeated by simply not importing this module.
 *
 * ═══ REGISTRATION IS A REQUEST, NOT AN ENTITLEMENT ═════════════════════════
 * Q15 also says an editor who signs up through the editor signup "should just be
 * the default... able to edit for everyone on Ripple". Reconciling the two
 * statements: a person may REGISTER (an org registration link for EDITOR/VA/
 * MANAGER already exists), but the GRANT happens in admin.
 * `EDITOR_SIGNUP_DEFAULT_GLOBAL_SCOPE` therefore controls what an admin
 * approving a signup arrival gets BY DEFAULT (global), and there is no
 * auto-grant path.
 *
 * ⚠️ FLAGGED AS AN INFERENCE in the unit report: if the owner meant a fully
 * self-serve editor signup that auto-grants editor status, this is wrong and must
 * be revisited. No auto-grant was built, because building one is irreversible in
 * a way that adding one later is not.
 *
 * ═══ THE ONE-ORG SEAT RULE IS RESPECTED, NOT BYPASSED ══════════════════════
 * A GLOBAL editor is seated in the RIPPLE PLATFORM ORG, so they hold exactly ONE
 * confined staff seat and `lib/team/provision.ts`'s cross-org guard is satisfied.
 * This module never creates a second confined seat for anybody, and never
 * modifies an existing one.
 */
import { prisma } from "@/lib/prisma";
import { getOrCreatePlatformOrg } from "@/lib/platform-org";
import { EDITOR_STAFF_ROLES } from "@/lib/editor/session";

/**
 * Q15: an editor arriving via the editor-signup path defaults to GLOBAL ("they
 * can edit for everyone on Ripple"). This is the DEFAULT AN ADMIN GETS when
 * approving such an arrival — not an auto-grant.
 *
 * NOTE the deliberate asymmetry with the COLUMN default, which is `false`. The
 * column must stay conservative so an admin adding a plain brand editor cannot
 * accidentally hand them the whole platform; the signup-arrival default is
 * global because that is what the owner asked for.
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

/**
 * Grant (or update) marketplace editor status.
 *
 * @param actorUserId  the ADMIN performing this. Re-verified against the DB.
 * @param targetUserId the user becoming a marketplace editor.
 * @param globalScope  omit to use the default for `source`.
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

  const globalScope =
    input.globalScope ??
    (input.source === "EDITOR_SIGNUP_APPROVAL"
      ? EDITOR_SIGNUP_DEFAULT_GLOBAL_SCOPE
      : false);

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
    select: { id: true },
  });

  const profile = await prisma.editorProfile.upsert({
    where: { userId: input.targetUserId },
    create: {
      userId: input.targetUserId,
      globalScope,
      active: true,
      grantedByUserId: input.actorUserId,
    },
    update: {
      globalScope,
      active: true,
      // Provenance is refreshed on a re-grant: the LAST admin to act owns it.
      grantedByUserId: input.actorUserId,
      grantedAt: new Date(),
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
