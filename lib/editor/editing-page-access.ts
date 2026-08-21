/**
 * WHO SEES `/editing`.
 *
 * ═══ THE RULE, 2026-08-21 ══════════════════════════════════════════════════
 * An ASSIGNED EDITOR, or an editing job already in flight. Nothing else.
 *
 * Owner, 2026-08-21, verbatim: *"make sure if theres no editors assigned to
 * creators htey dont see a place to submit clips for videos to be edited
 * across all surfaces and also dont see the editing page"*.
 *
 * ⚠️ THIS SUPERSEDES THE RULING THIS FILE WAS WRITTEN FOR. It was built to
 * WIDEN the page from "assigned an editor" to "in an org that employs one"
 * (owner, 2026-08-19: *"right now only for people assigned an editor does it
 * show up undo that"*), so an unassigned creator could open it and ASK for an
 * editor. That is now explicitly reversed: they do not see the page at all.
 * Do not re-widen `visible` to `orgHasEditors` without a newer instruction.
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
 * ⚠️ ULTRA / POOL IS NOT INVOLVED. Owner, 2026-08-19: *"pool editing shouldnt
 * be on production right now"*, and production carries 0 EditTask rows and 0
 * Ultra users. This file reads team seats and assignments only.
 */
import { prisma } from "@/lib/prisma";
import {
  EDITOR_HOLD_PHASE,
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
  const [campaigns, assignment, holdCandidates] = await Promise.all([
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
          { creativePhase: EDITOR_HOLD_PHASE },
          { editedVideoId: { not: null } },
        ],
      },
      take: 200,
      select: { creativePhase: true, videoId: true, editedVideoId: true },
    }),
  ]);

  const hasAssignedEditor = assignment !== null;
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
      hasInFlightEditing,
      editorName,
      visible: hasAssignedEditor || hasInFlightEditing,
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
    // ⚠️ `orgHasEditors` is NOT an arm of this OR any more (owner 2026-08-21 —
    // see the module docblock). Being in an org that employs editors is not
    // being assigned one, and only the assignment opens this page now.
    visible: hasAssignedEditor || hasInFlightEditing,
    hasInFlightEditing,
    orgHasEditors,
    hasAssignedEditor,
    editorName,
    orgs,
  };
}
