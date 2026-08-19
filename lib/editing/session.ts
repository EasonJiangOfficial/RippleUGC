/**
 * lib/editing/session.ts - ONE session-to-access resolution for every
 * creator-facing editing route.
 *
 * ROUTE-ONLY. It imports `next-auth` through `lib/session`, so nothing the
 * worker touches may import it. That is exactly why `lib/editing/requests.ts`
 * takes an already-resolved `hasAssignedEditor` as an argument instead of
 * reading the assignment itself.
 *
 * ==== IT REPLACES V2's `requireCreatorWithPlan` =============================
 * V2 resolved the EFFECTIVE PLAN here (PRO/MAX/ULTRA eligible, LITE excluded,
 * `creditMetered` for the balance gate). All three of those concepts are cut on
 * main. What replaces them is the predicate main already owns:
 *
 *   resolveSendClipsAccess(creatorUserId, brandId)  - lib/editor/editing-access.ts
 *   canSeeAutoEditingUi(hasAssignedEditor, autoEditingEnabled)
 *                                                   - lib/editor/send-clips-copy.ts
 *
 * The gate is an ASSIGNED EDITOR, not a plan tier. Both functions are called
 * here rather than re-derived, so this unit can never disagree with
 * `PATCH /api/posts/[id]` HAND_OFF about who may send work to an editor.
 */
import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireSession } from "@/lib/session";
import { resolveActingUserId } from "@/lib/community/acting-user";
import { resolveSendClipsAccess } from "@/lib/editor/editing-access";
import { canSeeAutoEditingUi } from "@/lib/editor/send-clips-copy";

export interface EditingAccess {
  /** May this creator send work to an editor at all? */
  allowed: boolean;
  hasAssignedEditor: boolean;
  /** `User.autoEditingEnabled` - the creator's own opt-out. */
  autoEditingEnabled: boolean;
  editorName: string | null;
  /** The assigned editor's user id, for notifications. Null with no editor. */
  editorUserId: string | null;
  label: string;
}

export type EditingSession =
  | { userId: string; error: null }
  | { userId: null; error: NextResponse };

/**
 * Resolve the ACTING creator, or an error response.
 *
 * ⚠️ IT MUST BE THE ACTING USER, NOT THE SESSION USER. `/editing`'s server
 * guard (app/editing/require-assigned-editor.ts) resolves the impersonated
 * creator through `resolveActingUserId`, so a leader using read-only "View as"
 * is admitted to the creator's page. This function used to return the SESSION
 * user, so the page rendered THE LEADER'S OWN editing requests inside somebody
 * else's account. The guard and the data now answer with the same id.
 *
 * Widening is read-only by construction: the middleware refuses every non-GET
 * while a view-as cookie is present, so the mutation handlers that call this
 * can never be reached under impersonation.
 */
export async function requireEditingCreator(): Promise<EditingSession> {
  const { userId, error } = await requireSession();
  if (error) return { userId: null, error };

  const acting = await resolveActingUserId(userId!);
  if (acting.error) return { userId: null, error: acting.error };
  return { userId: acting.actingUserId, error: null };
}

/**
 * Resolve what this creator may do, optionally scoped to one org.
 *
 * `brandId` is the ORG the access is being resolved FOR, and passing it is not
 * optional politeness: `resolveSendClipsAccess` documents that without it the
 * OLDEST assignment in ANY org wins, so a creator with an editor assigned by
 * Community B could hand off Brand A footage and Community B's editor would be
 * notified about it. Every caller here passes the chosen campaign's `brandId`.
 */
export async function resolveEditingAccess(
  creatorUserId: string,
  brandId?: string | null,
): Promise<EditingAccess> {
  const [access, user, assignment] = await Promise.all([
    resolveSendClipsAccess(creatorUserId, brandId),
    prisma.user.findUnique({
      where: { id: creatorUserId },
      select: { autoEditingEnabled: true },
    }),
    // ponytail: the SAME where/orderBy `resolveSendClipsAccess` runs, purely to
    // recover the editor's id for the notification. That function returns only
    // the editor's NAME. Delete this query and read `access.editorUserId` the
    // day lib/editor/editing-access.ts is free to touch - two queries with one
    // predicate is one predicate too many.
    prisma.editorAssignment.findFirst({
      where: { creatorUserId, ...(brandId ? { brandId } : {}) },
      orderBy: { createdAt: "asc" },
      select: { editorUserId: true },
    }),
  ]);

  const autoEditingEnabled = user?.autoEditingEnabled ?? true;
  return {
    // The AND of main's two rules. `canSeeAutoEditingUi` strictly implies
    // `access.allowed` (an assigned editor is that function's first branch), so
    // this can only ever be NARROWER than the hand-off gate, never wider.
    allowed:
      access.allowed &&
      canSeeAutoEditingUi(access.hasAssignedEditor, autoEditingEnabled),
    hasAssignedEditor: access.hasAssignedEditor,
    autoEditingEnabled,
    editorName: access.editorName,
    editorUserId: assignment?.editorUserId ?? null,
    label: access.label,
  };
}

/**
 * Prove a campaign belongs to this creator and return its org.
 *
 * The org is what scopes `resolveEditingAccess`, so it can never be read from
 * the payload: a client that named another org's brand id would resolve access
 * against an assignment it has no right to. `userId` in the `where` is the
 * ownership term, and an archived campaign is excluded because an archived
 * campaign is read-only everywhere else on main.
 */
export async function resolveOwnedCampaign(
  creatorUserId: string,
  campaignId: string | null | undefined,
): Promise<{ id: string; brandId: string | null } | null> {
  const id = (campaignId ?? "").trim();
  if (!id) return null;
  return prisma.campaign.findFirst({
    where: { id, userId: creatorUserId, archivedAt: null },
    select: { id: true, brandId: true },
  });
}
