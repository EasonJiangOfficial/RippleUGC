import { describe, it, expect, vi, beforeEach } from "vitest";
import { canUseEditing } from "@/lib/editor/editing-access";
import { isLiteEditingLocked } from "@/lib/editor/lite-editing-lock";

const mockFindUnique = vi.hoisted(() => vi.fn());
const mockFindMany = vi.hoisted(() => vi.fn());
const mockAssignmentFindUnique = vi.hoisted(() => vi.fn());

vi.mock("@/lib/prisma", () => ({
  prisma: {
    user: { findUnique: (...args: unknown[]) => mockFindUnique(...args) },
    editorAssignment: {
      findMany: (...args: unknown[]) => mockFindMany(...args),
      findUnique: (...args: unknown[]) => mockAssignmentFindUnique(...args),
    },
  },
}));

import {
  isEditorAssignedToCreator,
  resolveSendClipsAccess,
} from "@/lib/editor/editing-access";

/** One EditorAssignment row, as the resolver selects it. */
function row(editorUserId: string, name: string | null, brandId: string) {
  return { editorUserId, brandId, editor: { name } };
}

/**
 * ⚠️ THREE RULINGS HAVE PASSED THROUGH THIS DESCRIBE. ALL THREE RECORDED.
 *
 * 1. ORIGINAL: *"Owner: Pro/Max OR org-assigned editor"* — a PRO creator with
 *    no assignment was ALLOWED.
 * 2. 2026-08-21: *"make sure if theres no editors assigned to creators htey
 *    dont see a place to submit clips for videos to be edited across all
 *    surfaces and also dont see the editing page"*. The plan arm was deleted;
 *    these cases were rewritten to pin "an assignment and NOTHING else".
 * 3. ⚠️ 2026-08-27, CURRENT: *"on v2 though it doesnt matter if you have an
 *    assigned editor vs not, you as the creator should be able to submit
 *    videos to either your assigned editor or to Ripple editors"*. The plan
 *    arm is back, as POOL eligibility (`EDIT_REQUEST_ELIGIBLE_PLANS`).
 *
 * 4. 2026-09-04: a Pro/Max plan FLOOR under both arms.
 * 5. ⚠️ 2026-10-21, CURRENT: *"only availbe on max and pro plan unless assigned
 *    an editor"*. The floor is gone; an assignment admits any plan.
 *
 * The (2) cases below are RE-EXPRESSED onto (3), not deleted: each one that
 * asserted "a plan never opens this" now asserts WHICH plans open it and, just
 * as importantly, which still do not. Nothing is weakened — the FREE/LITE
 * refusals and the fail-closed null case are all still here, and they are the
 * half of (2) that survives (3) unchanged.
 */
describe("canUseEditing", () => {
  // INVERTED from "REFUSES a PRO or MAX creator with no assigned editor (the
  // 2026-08-21 change)". Ruling (3) is precisely the reversal of that
  // sentence, so the case is kept as its mirror rather than deleted — the
  // property is still under test, with the opposite expectation and the
  // instruction that flipped it named.
  it("ADMITS a PRO, MAX or ADMIN creator with no assigned editor — the pool is their destination (2026-08-27)", () => {
    expect(canUseEditing("PRO", false)).toBe(true);
    expect(canUseEditing("MAX", false)).toBe(true);
    expect(canUseEditing("ADMIN", false)).toBe(true);
  });

  // UNCHANGED BY (3), AND THAT IS THE POINT. FREE is not in
  // EDIT_REQUEST_ELIGIBLE_PLANS, so widening the rule did not open it.
  it("blocks FREE with no assigned editor", () => {
    expect(canUseEditing("FREE", false)).toBe(false);
  });

  /**
   * ⚠️ RULING (5), 2026-10-21, AND THE THIRD LIFE OF THIS CASE. Owner,
   * verbatim: *"keep everythign about editors the same only availbe on max and
   * pro plan unless assigned an editor"*. It supersedes the 2026-09-04 plan
   * floor (which made this case expect `false`): an assigned editor now
   * admits ANY plan. The /editing page lock takes the same assignment fact,
   * so editing-intake-01's "one rule, two answers" stays closed.
   */
  it("ADMITS FREE and LITE with an org-assigned editor (owner, 2026-10-21)", () => {
    expect(canUseEditing("FREE", true)).toBe(true);
    expect(canUseEditing("LITE", true)).toBe(true);
  });

  it("is an OR: an assignment, or a pool-eligible plan", () => {
    for (const plan of ["FREE", "LITE", "PRO", "MAX", "ADMIN"] as const) {
      expect(canUseEditing(plan, true)).toBe(true);
    }
    // The plan arm alone opens it for exactly the pool-eligible list.
    expect(canUseEditing("PRO", false)).toBe(true);
    expect(canUseEditing("MAX", false)).toBe(true);
    expect(canUseEditing("ADMIN", false)).toBe(true);
    // ...and for nobody else. LITE stays out of the pool.
    expect(canUseEditing("FREE", false)).toBe(false);
    expect(canUseEditing("LITE", false)).toBe(false);
  });

  /** The page lock and this gate give one answer for every plan and fact. */
  it("agrees with the /editing page lock for every plan, with and without an editor", () => {
    for (const plan of ["FREE", "LITE", "PRO", "MAX", "ADMIN"] as const) {
      for (const assigned of [true, false]) {
        expect(canUseEditing(plan, assigned)).toBe(!isLiteEditingLocked(plan, assigned));
      }
    }
  });

  // FAILS CLOSED. An absent or unresolved plan must never open the pool.
  it("fails closed on an unknown or absent plan", () => {
    expect(canUseEditing(null, false)).toBe(false);
    expect(canUseEditing(undefined, false)).toBe(false);
    // The assignment arm is unaffected by an unreadable plan.
    expect(canUseEditing(null, true)).toBe(true);
  });
});

describe("resolveSendClipsAccess", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockFindUnique.mockResolvedValue({
      plan: "FREE",
      trialEndsAt: null,
      stripeSubscriptionId: null,
      trialDecisionMade: true,
    });
    mockFindMany.mockResolvedValue([]);
  });

  it("locks FREE with no assignment", async () => {
    const access = await resolveSendClipsAccess("c1");
    expect(access.allowed).toBe(false);
    expect(access.hasAssignedEditor).toBe(false);
    expect(access.label).toBe("Upload clips to your editor");
  });

  // Back to `allowed: true` on the 2026-10-21 ruling: an assigned editor
  // admits any plan. The pool stays closed to FREE (`poolEligible: false`).
  it("unlocks FREE with a named assigned editor (owner, 2026-10-21)", async () => {
    mockFindMany.mockResolvedValue([row("ed-sam", "Sam", "brand-a")]);
    const access = await resolveSendClipsAccess("c1");
    expect(access.allowed).toBe(true);
    expect(access.poolEligible).toBe(false);
    expect(access.hasAssignedEditor).toBe(true);
    expect(access.label).toBe("Send clips to Sam");
  });

  // ⚠️ THE THIRD TITLE THIS CASE HAS HAD, AND THE SECOND REVERSAL.
  // It began as "unlocks Pro and uses the fallback when no editor name is
  // known"; 2026-08-21 made it "REFUSES Pro with no assignment"; 2026-08-27
  // restores the unlock, this time on POOL eligibility rather than on a bare
  // tier. The FALLBACK LABEL half has been true throughout all three and is
  // still asserted here.
  it("unlocks Pro with no assignment via the POOL, and still uses the fallback label", async () => {
    mockFindUnique.mockResolvedValue({
      plan: "PRO",
      trialEndsAt: null,
      stripeSubscriptionId: "sub_1",
      trialDecisionMade: true,
    });
    const access = await resolveSendClipsAccess("c1");
    expect(access.allowed).toBe(true);
    expect(access.poolEligible).toBe(true);
    // ⚠️ STILL FALSE. The pool is not an assignment, and every surface that
    // needs to tell them apart (the picker, the "ask your org" card) reads
    // this field, not `allowed`.
    expect(access.hasAssignedEditor).toBe(false);
    expect(access.label).toBe("Upload clips to your editor");
  });

  it("reports poolEligible: false for FREE, so the pool option never appears", async () => {
    const access = await resolveSendClipsAccess("c1");
    expect(access.allowed).toBe(false);
    expect(access.poolEligible).toBe(false);
  });

  it("unlocks a PRO creator the moment an editor is assigned", async () => {
    mockFindUnique.mockResolvedValue({
      plan: "PRO",
      trialEndsAt: null,
      stripeSubscriptionId: "sub_1",
      trialDecisionMade: true,
    });
    mockFindMany.mockResolvedValue([row("ed-sam", "Sam", "brand-a")]);
    const access = await resolveSendClipsAccess("c1");
    expect(access.allowed).toBe(true);
  });
});

/**
 * ── A creator with editors in SEVERAL orgs ────────────────────────────────
 *
 * Owner, 2026-08-19: every assigned editor shows up on every send surface and
 * the creator picks. `brandId` therefore stopped NARROWING who counts; it only
 * chooses the DEFAULT. That is a deliberate widening, and it is only safe
 * because the server HAND_OFF widened on the same fact — see
 * `isEditorAssignedToCreator` below and app/api/posts/[id]/route.ts.
 */
describe("resolveSendClipsAccess — several orgs at once", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockFindUnique.mockResolvedValue({
      plan: "FREE",
      trialEndsAt: null,
      stripeSubscriptionId: null,
      trialDecisionMade: true,
    });
    // Newest first, which is the order the resolver asks for.
    mockFindMany.mockResolvedValue([
      row("ed-riley", "Riley", "brand-b"),
      row("ed-sam", "Sam", "brand-a"),
    ]);
  });

  it("returns EVERY assigned editor, in any org", async () => {
    const access = await resolveSendClipsAccess("c1", "brand-a");
    expect(access.editors.map((e) => e.userId)).toEqual(["ed-riley", "ed-sam"]);
  });

  it("never narrows the query to one org — that is what would hide an editor", async () => {
    await resolveSendClipsAccess("c1", "brand-a");
    const where = mockFindMany.mock.calls[0][0].where;
    expect(where).toEqual({ creatorUserId: "c1" });
  });

  it("defaults to the editor assigned by the POST's own org", async () => {
    const access = await resolveSendClipsAccess("c1", "brand-a");
    expect(access.defaultEditorUserId).toBe("ed-sam");
    expect(access.label).toBe("Send clips to Sam");
  });

  it("falls back to the MOST RECENT assignment when the org has none", async () => {
    const access = await resolveSendClipsAccess("c1", "brand-zzz");
    expect(access.defaultEditorUserId).toBe("ed-riley");
    expect(access.label).toBe("Send clips to Riley");
  });

  it("a campaign-less post gets the most recent assignment too", async () => {
    const access = await resolveSendClipsAccess("c1");
    expect(access.defaultEditorUserId).toBe("ed-riley");
    // FREE with an assignment is admitted again (owner, 2026-10-21).
    expect(access.allowed).toBe(true);
  });
});

describe("isEditorAssignedToCreator — the server fence", () => {
  beforeEach(() => vi.clearAllMocks());

  it("reads the ASSIGNMENT ROW, not a seat or team-role flag", async () => {
    mockAssignmentFindUnique.mockResolvedValue({ id: "a1" });
    expect(await isEditorAssignedToCreator("c1", "ed-sam")).toBe(true);
    expect(mockAssignmentFindUnique.mock.calls[0][0].where).toEqual({
      editorUserId_creatorUserId: { editorUserId: "ed-sam", creatorUserId: "c1" },
    });
  });

  it("refuses an editor this creator is not assigned to", async () => {
    mockAssignmentFindUnique.mockResolvedValue(null);
    expect(await isEditorAssignedToCreator("c1", "ed-stranger")).toBe(false);
  });
});
