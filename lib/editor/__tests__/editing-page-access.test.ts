import { OUT_AT_EDITOR_WHERE } from "@/lib/posts/editor-hold";
/**
 * WHO SEES `/editing`.
 *
 * ⚠️ REWRITTEN 2026-08-21. This file used to pin the OPPOSITE rule: *"opens the
 * page for a creator in an org that employs an editor, unassigned"*. That was
 * the 2026-08-19 widening. The owner superseded it: *"make sure if theres no
 * editors assigned to creators htey dont see a place to submit clips for videos
 * to be edited across all surfaces and also dont see the editing page"*.
 *
 * ⚠️ AMENDED AGAIN 2026-08-27. Owner: *"on v2 though it doesnt matter if you
 * have an assigned editor vs not, you as the creator should be able to submit
 * videos to either your assigned editor or to Ripple editors"*. A THIRD arm
 * was added — a POOL-ELIGIBLE PLAN — because a creator who can send work to
 * Ripple's editors needs the page that tracks it.
 *
 * ⚠️ THE 2026-08-19 RULING STAYS DEAD. `orgHasEditors` is STILL not an arm.
 * Being near an editor is not having one, and the cases below still prove it.
 *
 * So: an ASSIGNED editor, a POOL-ELIGIBLE PLAN, or an editing job already IN
 * FLIGHT. That last one keeps the page open after the assignment is taken away
 * so a post held by `lib/posts/editor-hold.ts` is never stranded with no way to
 * finish it.
 *
 * ⚠️ EVERY CASE IN THIS FILE RUNS ON A **FREE** CREATOR unless it says
 * otherwise (see the `userFindUnique` default below). That is what keeps the
 * pre-2026-08-27 expectations honest rather than merely passing: they still
 * assert exactly what they always asserted, about a creator the new arm does
 * not reach.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const campaignFindMany = vi.hoisted(() => vi.fn());
const assignmentFindFirst = vi.hoisted(() => vi.fn());
const teamFindMany = vi.hoisted(() => vi.fn());
const postFindMany = vi.hoisted(() => vi.fn());
const userFindUnique = vi.hoisted(() => vi.fn());
vi.mock("@/lib/prisma", () => ({
  prisma: {
    campaign: { findMany: (...a: unknown[]) => campaignFindMany(...a) },
    editorAssignment: { findFirst: (...a: unknown[]) => assignmentFindFirst(...a) },
    brandTeamMember: { findMany: (...a: unknown[]) => teamFindMany(...a) },
    scheduledPost: { findMany: (...a: unknown[]) => postFindMany(...a) },
    user: { findUnique: (...a: unknown[]) => userFindUnique(...a) },
  },
}));

import { resolveEditingPageAccess } from "@/lib/editor/editing-page-access";

beforeEach(() => {
  vi.clearAllMocks();
  campaignFindMany.mockResolvedValue([]);
  assignmentFindFirst.mockResolvedValue(null);
  teamFindMany.mockResolvedValue([]);
  postFindMany.mockResolvedValue([]);
  // FREE by default — not pool-eligible, so the 2026-08-27 arm is OFF for
  // every case that does not deliberately switch it on.
  userFindUnique.mockResolvedValue({
    plan: "FREE",
    trialEndsAt: null,
    stripeSubscriptionId: null,
    trialDecisionMade: true,
  });
});

/** A PRO creator — pool-eligible, so Ripple's editors are a destination. */
function poolEligible() {
  userFindUnique.mockResolvedValue({
    plan: "PRO",
    trialEndsAt: null,
    stripeSubscriptionId: "sub_1",
    trialDecisionMade: true,
  });
}

/** An org that employs an editor, with this creator in it. */
function inAStaffedOrg() {
  campaignFindMany.mockResolvedValue([{ brandId: "b1" }]);
  teamFindMany.mockResolvedValue([{ brand: { id: "b1", name: "Acme" } }]);
}

describe("resolveEditingPageAccess — a destination is required", () => {
  // ⚠️ THIS CASE HAS SURVIVED BOTH REVERSALS UNCHANGED, and that is why it is
  // the load-bearing one. 2026-08-19 made it `visible: true` (org membership);
  // 2026-08-21 made it `visible: false`; 2026-08-27 widened the rule AGAIN and
  // it is STILL false, because the creator is FREE and `orgHasEditors` was
  // never restored as an arm. It is the guard that stops the pool arm being
  // mistaken for a re-widening to org membership.
  it("CLOSES the page for an unassigned FREE creator, even in an org that employs editors (2026-08-21, still true 2026-08-27)", async () => {
    inAStaffedOrg();
    const access = await resolveEditingPageAccess("c1");
    expect(access).toMatchObject({
      visible: false,
      orgHasEditors: true,
      hasAssignedEditor: false,
      poolEligible: false,
      hasInFlightEditing: false,
      // Still REPORTED, so the ask card can name who would assign. It just no
      // longer decides `visible` on its own.
      orgs: [{ id: "b1", name: "Acme" }],
    });
  });

  // THE NEW ARM (2026-08-27). Its counterpart is the case directly above:
  // same org, same absent assignment, only the PLAN differs.
  it("OPENS the page for an unassigned POOL-ELIGIBLE creator — Ripple editors are their destination (2026-08-27)", async () => {
    inAStaffedOrg();
    poolEligible();
    const access = await resolveEditingPageAccess("c1");
    expect(access).toMatchObject({
      visible: true,
      poolEligible: true,
      hasAssignedEditor: false,
      hasInFlightEditing: false,
    });
  });

  // FAILS CLOSED. No User row at all cannot resolve to a plan, and must not
  // open the pool.
  it("closes the page when the plan cannot be read at all", async () => {
    inAStaffedOrg();
    userFindUnique.mockResolvedValue(null);
    const access = await resolveEditingPageAccess("c1");
    expect(access.poolEligible).toBe(false);
    expect(access.visible).toBe(false);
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
      // At the editor = the named job's clock (2026-10-13), not the column.
      { creativePhase: "EDITING", editClaimDueAt: new Date("2099-01-01T00:00:00Z"), videoId: "v1", editedVideoId: null },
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
      OUT_AT_EDITOR_WHERE,
      { editedVideoId: { not: null } },
    ]);
    expect(arg.take).toBe(200);
  });
});
