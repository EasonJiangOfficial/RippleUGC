/**
 * WHO SEES `/editing`.
 *
 * ═══ THE RULE, 2026-08-27 ══════════════════════════════════════════════════
 * An ASSIGNED EDITOR, a POOL-ELIGIBLE PLAN, or an editing job already in
 * flight. Nothing else.
 *
 * ── Ruling 1, owner 2026-08-19 (SUPERSEDED) ───────────────────────────────
 * *"right now only for people assigned an editor does it show up undo that"* —
 * the page was widened from "assigned an editor" to "in an org that employs
 * one", so an unassigned creator could open it and ASK for an editor.
 *
 * ── Ruling 2, owner 2026-08-21 (SUPERSEDED IN PART) ───────────────────────
 * *"make sure if theres no editors assigned to creators htey dont see a place
 * to submit clips for videos to be edited across all surfaces and also dont
 * see the editing page"*. That reversed ruling 1: belonging to an org that
 * employs editors stopped being enough on its own, and `visible` became
 * `hasAssignedEditor || hasInFlightEditing`.
 *
 * ── Ruling 3, owner 2026-08-27 (CURRENT) ──────────────────────────────────
 * *"on v2 though it doesnt matter if you have an assigned editor vs not, you
 * as the creator should be able to submit videos to either your assigned
 * editor or to Ripple editors"*.
 *
 * ⚠️ WHAT RULING 3 CHANGES, AND WHAT IT DOES NOT. It adds ONE arm —
 * `poolEligible`, `isPoolEligiblePlan(effectivePlan)` — because a creator who
 * can send work to Ripple's editors needs the page that tracks it. It does
 * NOT restore ruling 1: `orgHasEditors` is still not an arm, because being
 * near an editor is still not having one. A FREE or LITE creator with no
 * assignment still does not see this page.
 *
 * `poolEligible` is the SAME predicate `canUseEditing`
 * (lib/editor/editing-access.ts) and the `EditRequest` plan gate use — one
 * list, `EDIT_REQUEST_ELIGIBLE_PLANS`, owned by lib/editor/requests.ts.
 *
 * ⚠️ AN EMPTY QUEUE IS A LEGITIMATE STATE, NOT A REASON TO BOUNCE. A
 * pool-eligible creator who has sent nothing yet opens the page and gets the
 * empty copy plus the submit panel. Redirecting them would be the "hidden
 * entry point strands the creator" defect in a new costume.
 *
 * `orgHasEditors` and `orgs` are still COMPUTED and still returned — the queue
 * route reports them, and `POST /api/creator/editing-queue/request-editor`
 * still validates against `orgs` for the creator whose editor was unassigned
 * mid job (see below). They simply no longer decide `visible` on their own.
 *
 * ═══ THE IN-FLIGHT EXCEPTION, AND WHY IT IS NOT A LOOPHOLE ════════════════
 * A creator can have clips sitting AT an editor, or a delivered cut they have
 * not accepted, and then lose the assignment. Hiding the page would strand
 * that job: `lib/posts/editor-hold.ts` HOLDS the post from publishing, and the
 * only ways out of that hold ("Use this video", "Keep my original", request a
 * revision, pull it back) are reached from this page and the post itself.
 * Hiding the entry point must never strand an in-flight hand-off, so an
 * in-flight job keeps the page open on its own.
 *
 * It cannot be used to SUBMIT: `EditingQueueView` gates its submit panel on
 * `hasAssignedEditor`, `SendClipsToEditorButton` renders nothing without one,
 * and `PATCH /api/posts/[id]` HAND_OFF refuses server-side. The page becomes
 * read-and-finish-what-is-open, plus the ask for a new editor.
 *
 * "In flight" is `lib/posts/editor-hold.ts`'s own two reasons, imported and
 * never restated: `isOutAtEditor` and `hasUnacceptedEdit`. That file is the
 * single authority on whether a post is held and is not modified here.
 *
 * ═══ HOW A CREATOR BELONGS TO AN ORG ══════════════════════════════════════
 * Through a REPLICA campaign: `Campaign.userId === creator`, `brandId` set, and
 * `brandId !== userId` (that last conjunct is `isOrgRootBrandCampaign`, which
 * excludes a dual-account org's OWN program row — see lib/campaigns/creator-scope.ts).
 * An org "has editors" when it carries at least one `BrandTeamMember` with the
 * EDITOR or HEAD_EDITOR seat, the same role set every other editor query on
 * main uses (lib/editor/pool-mint.ts, lib/editor/exclusivity.ts).
 *
 * ⚠️ THE OLD "POOL IS NOT INVOLVED" NOTE IS GONE, DELIBERATELY. It read:
 * *"Owner, 2026-08-19: 'pool editing shouldnt be on production right now', and
 * production carries 0 EditTask rows and 0 Ultra users. This file reads team
 * seats and assignments only."* Ruling 3 above reverses it for the plan arm.
 * The `EditTask` / ULTRA planner pool it was actually about is still not
 * involved — the rail is `EditRequest`.
 */
import { EFFECTIVE_PLAN_SELECT, effectivePlan } from "@/lib/plan";
import { isPoolEligiblePlan } from "@/lib/editor/pool-eligibility";
import { prisma } from "@/lib/prisma";
import {
  OUT_AT_EDITOR_WHERE,
  hasUnacceptedEdit,
  isOutAtEditor,
} from "@/lib/posts/editor-hold";

/** The seats that make an org "an org with editors". */
export const ORG_EDITOR_ROLES = ["EDITOR", "HEAD_EDITOR"] as const;

export interface EditingPageAccess {
  /** May this creator open `/editing` and see its nav row? */
  readonly visible: boolean;
  /**
   * A post is AT an editor, or carries a delivered cut the creator has not
   * accepted. Keeps the page open after the assignment is taken away, so a
   * held post is never stranded with no way to finish it.
   */
  readonly hasInFlightEditing: boolean;
  /** At least one org they are in employs an editor. */
  readonly orgHasEditors: boolean;
  /** An editor is assigned to them, so they may actually hand posts off. */
  readonly hasAssignedEditor: boolean;
  /**
   * Their plan reaches Ripple's editor pool (owner, 2026-08-27) — the SECOND
   * destination, and the second arm of `visible`. `isPoolEligiblePlan` of the
   * EFFECTIVE plan, so a lapsed trial that still stores MAX reads as FREE.
   */
  readonly poolEligible: boolean;
  /** That editor's display name, when there is one. */
  readonly editorName: string | null;
  /** The orgs with editors, so the page can name who the ask goes to. */
  readonly orgs: ReadonlyArray<{ readonly id: string; readonly name: string }>;
}

export const NO_EDITING_ACCESS: EditingPageAccess = {
  visible: false,
  hasInFlightEditing: false,
  orgHasEditors: false,
  hasAssignedEditor: false,
  poolEligible: false,
  editorName: null,
  orgs: [],
};

/**
 * The orgs this creator belongs to that employ at least one editor.
 *
 * Two queries, never a query per org: the campaigns give the brand ids, one
 * `groupBy` over BrandTeamMember says which of them staff an editor.
 */
export async function resolveEditingPageAccess(
  creatorUserId: string,
): Promise<EditingPageAccess> {
  const [campaigns, assignment, holdCandidates, user] = await Promise.all([
    prisma.campaign.findMany({
      where: { userId: creatorUserId, brandId: { not: null } },
      select: { brandId: true },
      distinct: ["brandId"],
    }),
    prisma.editorAssignment.findFirst({
      where: { creatorUserId },
      orderBy: { createdAt: "asc" },
      select: { editor: { select: { name: true } } },
    }),
    // A STRICT SUPERSET of the two hold reasons, narrowed in JS by the real
    // predicates — the same shape `GET /api/creator/editing-queue` uses, and
    // for the same reason: `hasUnacceptedEdit` compares two columns to each
    // other, which is not a `where` this schema can express cleanly. Staged
    // clips are deliberately NOT an arm here: material a creator dropped but
    // never sent is not in flight, and counting it would keep the page open
    // forever for someone who once opened a drop zone.
    //
    // ponytail: capped read. Every row from the first arm is already a hit, so
    // only an account with 200+ ACCEPTED deliveries and one unaccepted one
    // could miss, and it would only lose a page it can still reach from the
    // post. Swap for a column-reference `where` if Prisma makes that clean.
    prisma.scheduledPost.findMany({
      where: {
        userId: creatorUserId,
        OR: [
          OUT_AT_EDITOR_WHERE,
          { editedVideoId: { not: null } },
        ],
      },
      take: 200,
      select: { creativePhase: true, editClaimDueAt: true, editDeliveryDueAt: true, videoId: true, editedVideoId: true, plannedEditRequests: { select: { status: true } } },
    }),
    // The EFFECTIVE plan, never `User.plan`: 135 of production's 140 MAX rows
    // are trial-created and a lapsed trial still STORES MAX. A missing row
    // resolves to null, which `isPoolEligiblePlan` fails CLOSED on.
    prisma.user.findUnique({
      where: { id: creatorUserId },
      select: EFFECTIVE_PLAN_SELECT,
    }),
  ]);

  const hasAssignedEditor = assignment !== null;
  const poolEligible = isPoolEligiblePlan(user ? effectivePlan(user) : null);
  const editorName = assignment?.editor.name?.trim() || null;
  const hasInFlightEditing = holdCandidates.some(
    (row) => isOutAtEditor(row) || hasUnacceptedEdit(row),
  );

  // `brandId !== creatorUserId` is `isOrgRootBrandCampaign` inlined at the
  // query boundary: a dual-account org's own program row must never make the
  // org "an org the creator belongs to".
  const brandIds = campaigns
    .map((c) => c.brandId)
    .filter((id): id is string => Boolean(id) && id !== creatorUserId);

  if (brandIds.length === 0) {
    return {
      ...NO_EDITING_ACCESS,
      hasAssignedEditor,
      poolEligible,
      hasInFlightEditing,
      editorName,
      visible: hasAssignedEditor || poolEligible || hasInFlightEditing,
    };
  }

  const staffed = await prisma.brandTeamMember.findMany({
    where: { brandId: { in: brandIds }, role: { in: [...ORG_EDITOR_ROLES] } },
    select: { brand: { select: { id: true, name: true } } },
    distinct: ["brandId"],
  });

  const orgs = staffed.map((m) => ({
    id: m.brand.id,
    name: m.brand.name?.trim() || "your org",
  }));

  const orgHasEditors = orgs.length > 0;
  return {
    // ⚠️ `orgHasEditors` is STILL NOT an arm of this OR (owner 2026-08-21;
    // unchanged by 2026-08-27 — see the module docblock). Being in an org that
    // employs editors is not being assigned one. The arms are: an assignment,
    // a pool-eligible plan, or a job already in flight.
    visible: hasAssignedEditor || poolEligible || hasInFlightEditing,
    hasInFlightEditing,
    orgHasEditors,
    hasAssignedEditor,
    poolEligible,
    editorName,
    orgs,
  };
}
