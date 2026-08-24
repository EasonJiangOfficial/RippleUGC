/**
 * WHO SEES `/editing`.
 *
 * ⚠️ REWRITTEN 2026-08-21. This file used to pin the OPPOSITE rule: *"opens the
 * page for a creator in an org that employs an editor, unassigned"*. That was
 * the 2026-08-19 widening. The owner superseded it: *"make sure if theres no
 * editors assigned to creators htey dont see a place to submit clips for videos
 * to be edited across all surfaces and also dont see the editing page"*.
 *
 * So: an ASSIGNED editor opens the page. Belonging to an org that employs one
 * no longer does. The one exception is an editing job already IN FLIGHT, which
 * keeps the page open after the assignment is taken away so a post held by
 * `lib/posts/editor-hold.ts` is never stranded with no way to finish it.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const campaignFindMany = vi.hoisted(() => vi.fn());
const assignmentFindFirst = vi.hoisted(() => vi.fn());
const teamFindMany = vi.hoisted(() => vi.fn());
const postFindMany = vi.hoisted(() => vi.fn());
vi.mock("@/lib/prisma", () => ({
  prisma: {
    campaign: { findMany: (...a: unknown[]) => campaignFindMany(...a) },
    editorAssignment: { findFirst: (...a: unknown[]) => assignmentFindFirst(...a) },
    brandTeamMember: { findMany: (...a: unknown[]) => teamFindMany(...a) },
    scheduledPost: { findMany: (...a: unknown[]) => postFindMany(...a) },
  },
}));

import { resolveEditingPageAccess } from "@/lib/editor/editing-page-access";

beforeEach(() => {
  vi.clearAllMocks();
  campaignFindMany.mockResolvedValue([]);
  assignmentFindFirst.mockResolvedValue(null);
  teamFindMany.mockResolvedValue([]);
  postFindMany.mockResolvedValue([]);
});

/** An org that employs an editor, with this creator in it. */
function inAStaffedOrg() {
  campaignFindMany.mockResolvedValue([{ brandId: "b1" }]);
  teamFindMany.mockResolvedValue([{ brand: { id: "b1", name: "Acme" } }]);
}

describe("resolveEditingPageAccess — an assignment is required", () => {
  // ⚠️ THE BEHAVIOUR CHANGE. This exact case used to expect `visible: true`.
  it("CLOSES the page for an unassigned creator, even in an org that employs editors (2026-08-21)", async () => {
    inAStaffedOrg();
    const access = await resolveEditingPageAccess("c1");
    expect(access).toMatchObject({
      visible: false,
      orgHasEditors: true,
      hasAssignedEditor: false,
      hasInFlightEditing: false,
      // Still REPORTED, so the ask card can name who would assign. It just no
      // longer decides `visible` on its own.
      orgs: [{ id: "b1", name: "Acme" }],
    });
  });

  it("opens the page for an assigned creator", async () => {
    assignmentFindFirst.mockResolvedValue({ editor: { name: " Sam " } });
    const access = await resolveEditingPageAccess("c1");
    expect(access.visible).toBe(true);
    expect(access.hasAssignedEditor).toBe(true);
    expect(access.editorName).toBe("Sam");
  });

  it("an assigned editor keeps the page even if the seat list reads empty", async () => {
    assignmentFindFirst.mockResolvedValue({ editor: { name: "Sam" } });
    expect((await resolveEditingPageAccess("c1")).visible).toBe(true);
  });

  it("closes the page for a creator in no org", async () => {
    expect((await resolveEditingPageAccess("c1")).visible).toBe(false);
  });

  it("closes the page for an org with no editors at all", async () => {
    campaignFindMany.mockResolvedValue([{ brandId: "b1" }]);
    teamFindMany.mockResolvedValue([]);
    expect((await resolveEditingPageAccess("c1")).visible).toBe(false);
  });

  it("only counts EDITOR and HEAD_EDITOR seats", async () => {
    campaignFindMany.mockResolvedValue([{ brandId: "b1" }]);
    await resolveEditingPageAccess("c1");
    expect(teamFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          role: { in: ["EDITOR", "HEAD_EDITOR"] },
        }),
      }),
    );
  });

  it("never treats a dual-account org's OWN program campaign as an org it belongs to", async () => {
    // `userId === brandId` is the org-root row (lib/campaigns/creator-scope.ts).
    campaignFindMany.mockResolvedValue([{ brandId: "c1" }]);
    expect((await resolveEditingPageAccess("c1")).visible).toBe(false);
    expect(teamFindMany).not.toHaveBeenCalled();
  });
});

/**
 * ── HIDING THE ENTRY POINT MUST NEVER STRAND AN IN-FLIGHT HAND-OFF ────────
 *
 * The two states below are exactly `lib/posts/editor-hold.ts`'s two hold
 * reasons. A post in either one is held from publishing, and the ways out are
 * reached from this page. Losing the page would leave it held forever.
 */
describe("resolveEditingPageAccess — the in-flight exception", () => {
  it("keeps the page open when a post is still AT the editor and the assignment is gone", async () => {
    postFindMany.mockResolvedValue([
      { creativePhase: "EDITING", videoId: "v1", editedVideoId: null },
    ]);
    const access = await resolveEditingPageAccess("c1");
    expect(access.hasAssignedEditor).toBe(false);
    expect(access.hasInFlightEditing).toBe(true);
    expect(access.visible).toBe(true);
  });

  it("keeps the page open for a DELIVERED cut the creator has not accepted", async () => {
    postFindMany.mockResolvedValue([
      { creativePhase: "FEEDBACK", videoId: "raw", editedVideoId: "cut" },
    ]);
    const access = await resolveEditingPageAccess("c1");
    expect(access.hasInFlightEditing).toBe(true);
    expect(access.visible).toBe(true);
  });

  it("an ACCEPTED delivery is finished work, not in flight — the page closes", async () => {
    // `videoId === editedVideoId` is acceptance, and nothing else
    // (lib/posts/editor-hold.ts). A creator does not keep the page forever
    // because they once used an editor.
    postFindMany.mockResolvedValue([
      { creativePhase: "DONE", videoId: "cut", editedVideoId: "cut" },
    ]);
    const access = await resolveEditingPageAccess("c1");
    expect(access.hasInFlightEditing).toBe(false);
    expect(access.visible).toBe(false);
  });

  it("staged clips that were never sent are NOT in flight", async () => {
    // The prefilter deliberately omits the `editAssets` arm the queue route
    // carries: material dropped in a drop zone has not reached an editor.
    postFindMany.mockResolvedValue([]);
    expect((await resolveEditingPageAccess("c1")).visible).toBe(false);
  });

  it("prefilters on the hold columns only, and caps the read", async () => {
    await resolveEditingPageAccess("c1");
    const arg = postFindMany.mock.calls[0][0];
    expect(arg.where.userId).toBe("c1");
    expect(arg.where.OR).toEqual([
      { creativePhase: "EDITING" },
      { editedVideoId: { not: null } },
    ]);
    expect(arg.take).toBe(200);
  });
});
