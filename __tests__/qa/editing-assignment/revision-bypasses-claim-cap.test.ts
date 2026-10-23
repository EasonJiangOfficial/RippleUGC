/**
 * editing-assignment-04 — "Ask for changes" re-arms a CLAIMED row around the
 * 6-job cap.
 *
 * Observed on the lane (b2-cap.mts): E4 at 6 CLAIMED, two rows delivered, two
 * more claimed (6 again), the creator asks for changes on the two delivered
 * rows → 8 CLAIMED; GET /api/editor/requests answers
 * {"activeClaims":8,"maxActiveClaims":6} and the next claim is refused with
 * "You're already working on 8 jobs … the limit is 6."
 *
 * ═══ THE RULING THIS FILE USED TO PIN WAS THE WRONG ONE (2026-09-06) ════════
 * It asserted `countActiveClaims <= EDITOR_MAX_ACTIVE_CLAIMS` after the two
 * revisions — i.e. that a revision must never take an editor over the cap. Held
 * to, that has only three possible implementations, and the codebase already
 * rejects all three IN WRITING:
 *
 *   · REFUSE THE REVISION — blocks a creator from asking for changes because
 *     of their editor's workload. Owner's standing priority is the creator's
 *     experience; and `requestEditRevision`'s own docblock records *"revisions
 *     dont cost money for editors so yes unlimited free revisions"* (owner,
 *     2026-08-14). There is deliberately no counter to exhaust.
 *   · RETURN IT TO THE POOL — rejected by that same docblock, with reasons:
 *     it *"would hand round two to someone who never saw round one, and would
 *     let a second editor claim a job the first was already (unpaid) on the
 *     hook for."*
 *   · CAP IT SILENTLY — a creator's request disappearing is the worst of the
 *     three.
 *
 * And over-cap is ALREADY a state this system accepts on purpose:
 * `toCapacity` uses `>=` rather than `===` precisely so an editor who is over
 * the cap cannot claim a seventh, with its own comment saying an editor "can
 * legitimately be OVER the cap".
 *
 * ⛳ SO THE INVARIANT IS NOT "activeClaims <= 6". It is:
 *     a revision ALWAYS succeeds, it COUNTS, and while the editor is at or over
 *     the cap they cannot CLAIM NEW WORK.
 * That is what this file pins now. The owner can overturn it in one sentence,
 * and the three rejected options above are what such a sentence has to pick
 * between.
 *
 * ═══ AND THERE WAS A REAL DEFECT UNDERNEATH, NOW FIXED ═════════════════════
 * `requestEditRevision` took NO claim lock. `claimEditRequest` counts inside
 * its transaction under `pg_advisory_xact_lock(editor)`; the revision path did
 * neither, so a claim and a revision for one editor could interleave, both read
 * 5, and both commit — landing on 7 past a gate meant to stop at 6. It now
 * takes the SAME advisory lock, which is what makes the last assertion below
 * meaningful rather than merely true on a quiet box.
 *
 * `lib/editor/capacity.ts` pre-registered this exact function: *"⚠️ If a
 * creator-rejection or redo path is ever added, THIS paragraph is what has to
 * be revisited — a DELIVERED job that can bounce back to the same editor is
 * occupied capacity and would have to count."*
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createFakeMarketplacePrisma } from "@/lib/editor/__tests__/fake-marketplace-prisma";

const fake = createFakeMarketplacePrisma();
vi.mock("@/lib/prisma", () => ({
  get prisma() {
    return fake.client;
  },
}));
vi.mock("@/lib/notification-service", () => ({
  createNotification: vi.fn(async () => ({ ok: true, notificationId: "n1" })),
}));
// The Discord membership check is a boundary this file does not assert about; the
// sealed QA shell exports DISCORD_* so the real gate would refuse an unlinked fake editor.
vi.mock("@/lib/discord/payout-gate", () => ({
  assertEditorPayoutAllowed: vi.fn(async () => ({ allowed: true, reason: "member", message: "", joinUrl: "", actionLabel: "", userActionable: false })),
}));
vi.mock("@/lib/editor/request-emails", () => ({
  sendEditorClaimConfirmedEmail: vi.fn(async () => ({ sent: true, deduped: false })),
  sendEditorClaimReturnedEmail: vi.fn(async () => ({ sent: true, deduped: false })),
  sendCreatorRequestClaimedEmail: vi.fn(async () => ({ sent: true, deduped: false })),
  sendCreatorRequestDeliveredEmail: vi.fn(async () => ({ sent: true, deduped: false })),
  sendCreatorRequestReturnedEmail: vi.fn(async () => ({ sent: true, deduped: false })),
  sendCreatorRequestCancelledEmail: vi.fn(async () => ({ sent: true, deduped: false })),
  sendCreatorPostHeldEmail: vi.fn(async () => ({ sent: true, deduped: false })),
  sendCreatorPostRescheduleEmail: vi.fn(async () => ({ sent: true, deduped: false })),
  resolveMailableUser: vi.fn(async () => null),
}));

import { EDITOR_MAX_ACTIVE_CLAIMS, countActiveClaims } from "@/lib/editor/capacity";
import { claimEditRequest, createEditRequest, deliverEditRequest, editDeliveryPrefix, requestEditRevision } from "@/lib/editor/requests";

const CREATOR = "u_creator";
const EDITOR = "ed_1";

beforeEach(async () => {
  fake.reset();
  fake.seedUser({ id: CREATOR, plan: "MAX", brandId: "org_a", name: "Nova" });
  await fake.seedCredits(CREATOR, 1000);
  fake.seedEditor(EDITOR, { globalScope: true });
});

async function submit(n: number) {
  const created = await createEditRequest({ creatorUserId: CREATOR, plan: "MAX", referenceVideoId: "https://www.tiktok.com/@ref/video/1", brandId: "org_a", title: `job ${n}` });
  if (!created.ok) throw new Error(created.reason);
  return created.editRequestId;
}

describe("editing-assignment-04: the cap governs CLAIMING, and a revision is not a claim", () => {
  it("the cap holds on the front door: a 7th claim is refused", async () => {
    const ids: string[] = [];
    for (let i = 0; i < EDITOR_MAX_ACTIVE_CLAIMS + 2; i += 1) ids.push(await submit(i));
    for (let i = 0; i < EDITOR_MAX_ACTIVE_CLAIMS; i += 1)
      expect((await claimEditRequest(ids[i], EDITOR, null)).ok).toBe(true);
    expect((await claimEditRequest(ids[EDITOR_MAX_ACTIVE_CLAIMS], EDITOR, null)).ok).toBe(
      false,
    );
    expect(await countActiveClaims(EDITOR)).toBe(EDITOR_MAX_ACTIVE_CLAIMS);
  });

  it("a creator can ALWAYS ask for changes, even with their editor at the cap", async () => {
    // The half that matters most to a creator, and the reason the cap is not
    // enforced here. Blocking this would make one person's queue length into
    // another person's inability to get the video they paid for.
    const ids: string[] = [];
    for (let i = 0; i < EDITOR_MAX_ACTIVE_CLAIMS + 2; i += 1) ids.push(await submit(i));
    for (let i = 0; i < EDITOR_MAX_ACTIVE_CLAIMS; i += 1)
      expect((await claimEditRequest(ids[i], EDITOR, null)).ok).toBe(true);
    for (const id of ids.slice(0, 2)) {
      expect(
        (await deliverEditRequest(id, EDITOR, null, {
          assetPath: `${editDeliveryPrefix(id)}x/cut.mp4`,
        })).ok,
      ).toBe(true);
    }
    // Back at the cap through the front door.
    for (const id of ids.slice(EDITOR_MAX_ACTIVE_CLAIMS))
      expect((await claimEditRequest(id, EDITOR, null)).ok).toBe(true);
    expect(await countActiveClaims(EDITOR)).toBe(EDITOR_MAX_ACTIVE_CLAIMS);

    for (const id of ids.slice(0, 2)) {
      const revised = await requestEditRevision(id, CREATOR, "redo the hook");
      expect(revised.ok, "a revision must never be refused for editor capacity").toBe(
        true,
      );
    }

    // It COUNTS — the capacity module's own pre-registered requirement for a
    // job that bounces back to the same editor.
    expect(await countActiveClaims(EDITOR)).toBe(EDITOR_MAX_ACTIVE_CLAIMS + 2);
  });

  it("and being over the cap closes the front door until they come back under", async () => {
    // The consequence that makes over-cap safe rather than a hole: a revision
    // adds work an editor already owns, and it must not buy them headroom for
    // work they do not.
    const ids: string[] = [];
    for (let i = 0; i < EDITOR_MAX_ACTIVE_CLAIMS + 3; i += 1) ids.push(await submit(i));
    for (let i = 0; i < EDITOR_MAX_ACTIVE_CLAIMS; i += 1)
      expect((await claimEditRequest(ids[i], EDITOR, null)).ok).toBe(true);
    expect(
      (await deliverEditRequest(ids[0], EDITOR, null, {
        assetPath: `${editDeliveryPrefix(ids[0])}x/cut.mp4`,
      })).ok,
    ).toBe(true);
    // 5 active: one slot of headroom, and the editor takes it.
    expect(await countActiveClaims(EDITOR)).toBe(EDITOR_MAX_ACTIVE_CLAIMS - 1);
    expect((await claimEditRequest(ids[EDITOR_MAX_ACTIVE_CLAIMS], EDITOR, null)).ok).toBe(
      true,
    );
    // The creator asks for changes on the delivered one: 7, over the cap.
    expect((await requestEditRevision(ids[0], CREATOR, "redo the hook")).ok).toBe(true);
    expect(await countActiveClaims(EDITOR)).toBe(EDITOR_MAX_ACTIVE_CLAIMS + 1);

    // ⛳ THE ASSERTION THE WHOLE RULING RESTS ON.
    const overCapClaim = await claimEditRequest(
      ids[EDITOR_MAX_ACTIVE_CLAIMS + 1],
      EDITOR,
      null,
    );
    expect(
      overCapClaim.ok,
      "an editor over the cap must not be able to claim new work — this is what " +
        "makes 'a revision may exceed the cap' safe instead of a hole",
    ).toBe(false);
  });
});

describe("the lock that makes the count trustworthy under concurrency", () => {
  /**
   * ⚠️ A SOURCE CONTRACT, AND I AM SAYING SO RATHER THAN DRESSING IT UP.
   *
   * The real defect `requestEditRevision` had was a RACE, not an arithmetic
   * error: it consulted no capacity and took no lock, so a claim and a revision
   * for one editor could interleave, both read 5, and both commit. The three
   * behavioural tests above cannot demonstrate that — `createFakeMarketplacePrisma`
   * implements `$executeRaw` as a stub, so `acquireEditorClaimLock` is called
   * but serialises nothing, and a `Promise.all` here would pass identically
   * with the lock removed. A test that cannot fail is worse than none.
   *
   * So the invariant is pinned where it can actually be checked: the call must
   * be present, inside the transaction, keyed on the row's editor. Proving it
   * behaviourally needs the integration lane and a real Postgres advisory lock
   * (`integration/`), which is where it belongs if anyone adds it later.
   */
  it("requestEditRevision takes the SAME advisory lock claimEditRequest does", () => {
    const src = readFileSync(
      join(process.cwd(), "lib/editor/requests.ts"),
      "utf8",
    );
    const fn = src.slice(src.indexOf("export async function requestEditRevision"));
    const body = fn.slice(0, fn.indexOf("\nexport ", 1));
    expect(
      body,
      "requestEditRevision must call acquireEditorClaimLock inside its " +
        "transaction. Without it a concurrent claim and revision both read the " +
        "same count and both commit, putting the editor past a gate meant to " +
        "stop at EDITOR_MAX_ACTIVE_CLAIMS. See lib/editor/capacity.ts.",
    ).toContain("acquireEditorClaimLock(tx,");
  });

  it("and it is taken on the ROW's editor, not the caller", () => {
    // The caller here is the CREATOR. Locking on them would serialise the wrong
    // person entirely and leave the editor's capacity exactly as racy.
    const src = readFileSync(
      join(process.cwd(), "lib/editor/requests.ts"),
      "utf8",
    );
    const fn = src.slice(src.indexOf("export async function requestEditRevision"));
    const body = fn.slice(0, fn.indexOf("\nexport ", 1));
    expect(body).toContain("acquireEditorClaimLock(tx, row.editorUserId)");
    expect(body).not.toContain("acquireEditorClaimLock(tx, creatorUserId)");
  });
});
