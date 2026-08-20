/**
 * WHO SEES `/editing`. Wider than who may hand a post off, and deliberately so.
 *
 * ═══ THE CORRECTION THIS FILE EXISTS FOR ═══════════════════════════════════
 * Owner, 2026-08-19: *"editing should be it's own page for creator side and
 * right now only for people assigned an editor does it show up undo that"*, on
 * top of the earlier *"for creators in a org with editors at the creator's
 * disposal"*. "An org that HAS editors available" and "an editor has been
 * ASSIGNED to me" are different populations, and the page was built against
 * the narrow one. This is the wide one.
 *
 * ⚠️ IT IS A SEPARATE PREDICATE ON PURPOSE. `canSeeAutoEditingUi`
 * (lib/editor/send-clips-copy.ts) still gates the SEND controls, and must stay
 * narrow: its docblock records the exact defect widening it re-creates — *"a
 * Pro creator with NO assigned editor passed `canUseEditing` and got an ENABLED
 * 'Upload clips to your editor' button with no editor to send to"*. The page
 * widens; the hand-off button does not. What an unassigned creator gets on the
 * page instead is the ask (see `POST /api/creator/editing-queue/request-editor`),
 * which is a control the server really does accept for them — never a hand-off
 * that would 403 and never a button pointing at nobody.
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

/** The seats that make an org "an org with editors". */
export const ORG_EDITOR_ROLES = ["EDITOR", "HEAD_EDITOR"] as const;

export interface EditingPageAccess {
  /** May this creator open `/editing` and see its nav row? */
  readonly visible: boolean;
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
  const [campaigns, assignment] = await Promise.all([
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
  ]);

  const hasAssignedEditor = assignment !== null;
  const editorName = assignment?.editor.name?.trim() || null;

  // `brandId !== creatorUserId` is `isOrgRootBrandCampaign` inlined at the
  // query boundary: a dual-account org's own program row must never make the
  // org "an org the creator belongs to".
  const brandIds = campaigns
    .map((c) => c.brandId)
    .filter((id): id is string => Boolean(id) && id !== creatorUserId);

  if (brandIds.length === 0) {
    return { ...NO_EDITING_ACCESS, hasAssignedEditor, editorName,
      visible: hasAssignedEditor };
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
    // An ASSIGNED editor always opens the page even if their org's seat list
    // reads empty — the assignment is the stronger fact, and losing the page
    // over a seat bookkeeping gap would strand a creator mid round trip.
    visible: orgHasEditors || hasAssignedEditor,
    orgHasEditors,
    hasAssignedEditor,
    editorName,
    orgs,
  };
}
