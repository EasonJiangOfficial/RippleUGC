/**
 * lib/scheduling/__tests__/enqueue.test.ts
 *
 * Pins the exact contract of `enqueueScheduledPublish` — the function that
 * replaced three hand-rolled copies of the "this post will publish" sequence.
 *
 * Every assertion here is a property the pre-refactor inline code had, and
 * getting any of them wrong is a silent production failure rather than an
 * error:
 *   • the jobId FORMAT (`post-<id>-<epochMs>`) is what makes a stale delayed
 *     job harmless — the worker aborts when `job.id !== post.publishJobId`;
 *   • the publishJobId write must land BEFORE `postQueue.add`, or a zero-delay
 *     job can be picked up before the row knows its own job id and abort;
 *   • the delay must CLAMP at 0 rather than go negative;
 *   • `enqueuePostReminder` must NOT be wrapped in `.catch` (all three call
 *     sites let a Redis blip propagate to their own outer try/catch, AFTER the
 *     publish job is already queued — that is what the drive-slot-fill
 *     "publish job goes stale" test depends on).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const order = vi.hoisted(() => ({ calls: [] as string[] }));

const db = vi.hoisted(() => ({
  scheduledPost: { updateMany: vi.fn(), findUnique: vi.fn() },
}));
vi.mock("@/lib/prisma", () => ({ prisma: db }));

const queue = vi.hoisted(() => ({
  add: vi.fn(),
  enqueuePostReminder: vi.fn(),
}));
vi.mock("@/lib/queue", () => ({
  postQueue: { add: queue.add },
  enqueuePostReminder: queue.enqueuePostReminder,
}));

// The destination resolver reads the user's plan from Prisma; it is mocked here
// so THIS file can drive either branch directly without seeding a user. Its
// real behaviour — the Q4 tier table, the lapsed-trial trap, and the
// only-what-would-publish rule — is pinned separately in ./destination.test.ts
// against the unmocked module.
const dest = vi.hoisted(() => ({
  resolve: vi.fn<() => "PUBLISH_QUEUE" | "EXTERNAL_SHEET">(() => "PUBLISH_QUEUE"),
}));
vi.mock("../destination", async (importOriginal) => ({
  // PARTIAL mock. Only the RESOLVER is replaced — `SHEET_HANDOFF_CLAIM_DATA` is
  // the REAL frozen fragment, so the marker assertions below are checked against
  // the constant production writes, not a copy that can drift from it.
  ...(await importOriginal<typeof import("../destination")>()),
  resolvePublishDestination: async () => dest.resolve(),
}));

// The Sheet writer is mocked so NO Google call is ever made from a test. The
// real writer's config/failure behaviour is pinned separately in
// lib/sheets/__tests__/handoff-writer.test.ts.
const sheet = vi.hoisted(() => ({
  write: vi.fn<() => Promise<unknown>>(async () => {
    order.calls.push("sheet.write");
    return { ok: true, updatedRange: "Scheduled!A7:J7" };
  }),
}));
vi.mock("@/lib/sheets/handoff-writer", () => ({
  writeScheduledPostToHandoffSheet: () => sheet.write(),
}));

import { enqueueScheduledPublish, ExternalSheetHandoffError } from "../enqueue";
import { SHEET_HANDOFF_CLAIM_DATA } from "../destination";
import type { ScheduleIntent } from "../types";

const NOW = new Date("2026-08-01T12:00:00.000Z").getTime();
const SCHEDULED = new Date("2026-08-01T14:00:00.000Z"); // NOW + 2h

/**
 * `plan: "LITE"` is load-bearing FOR THIS FILE ONLY, and is not a claim about
 * the production callers.
 *
 * `enqueueScheduledPublish` now opens with the promotion charge
 * (`recordScheduledPostPublishable`, see hooks.ts extension point 3). LITE is
 * outside the credit system entirely (owner spec Q8), so the seam returns
 * before it reads or writes anything — which keeps every assertion below about
 * the ENQUEUE MECHANICS this file exists to pin (jobId format, write-before-add
 * ordering, delay clamping, un-caught reminder) instead of about credits.
 *
 * The charge's own behaviour at this seam — that it runs before both rails,
 * that a refusal leaves nothing minted, and that a post already charged at
 * creation is not charged twice — is pinned in ./publish-charge.test.ts against
 * the real credit engine.
 */
const INTENT: ScheduleIntent = {
  origin: "CREATOR_API",
  userId: "user-1",
  campaignId: "camp-1",
  hasVideo: true,
  hasTargets: true,
  willPublish: true,
  plan: "LITE",
};

beforeEach(() => {
  vi.clearAllMocks();
  order.calls.length = 0;
  db.scheduledPost.findUnique.mockResolvedValue({ publishTransport: null });
  dest.resolve.mockReturnValue("PUBLISH_QUEUE");
  sheet.write.mockImplementation(async () => {
    order.calls.push("sheet.write");
    return { ok: true, updatedRange: "Scheduled!A7:J7" };
  });
  vi.spyOn(Date, "now").mockReturnValue(NOW);
  db.scheduledPost.updateMany.mockImplementation(async () => {
    order.calls.push("update");
    return { count: 1 };
  });
  queue.add.mockImplementation(async () => {
    order.calls.push("queue.add");
    return {};
  });
  queue.enqueuePostReminder.mockImplementation(async () => {
    order.calls.push("reminder");
  });
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("enqueueScheduledPublish — the collapsed enqueue sequence", () => {
  it("mints post-<id>-<epochMs>, persists it, then enqueues with that jobId", async () => {
    const result = await enqueueScheduledPublish({
      postId: "post-1",
      scheduledAt: SCHEDULED,
      intent: INTENT,
    });

    const expectedJobId = `post-post-1-${NOW}`;
    expect(result.jobId).toBe(expectedJobId);

    expect(db.scheduledPost.updateMany).toHaveBeenCalledTimes(1);
    expect(db.scheduledPost.updateMany.mock.calls[0][0]).toEqual({
      where: { id: "post-1", publishTransport: null, targets: { none: { OR: [{ swelloUseAccountDefaults: true }, { igFacebookCrosspost: { not: null } }] } } },
      data: { publishJobId: expectedJobId },
    });

    expect(queue.add).toHaveBeenCalledTimes(1);
    expect(queue.add.mock.calls[0]).toEqual([
      "publish-post",
      { scheduledPostId: "post-1" },
      { delay: 2 * 60 * 60 * 1000, jobId: expectedJobId },
    ]);
  });

  it("writes publishJobId BEFORE adding the queue job, and reminds last", async () => {
    await enqueueScheduledPublish({
      postId: "post-1",
      scheduledAt: SCHEDULED,
      intent: INTENT,
    });
    expect(order.calls).toEqual(["update", "queue.add", "reminder"]);
  });

  it("clamps the delay to 0 for an already-past scheduledAt (never negative)", async () => {
    const past = new Date(NOW - 60_000);
    const result = await enqueueScheduledPublish({
      postId: "post-1",
      scheduledAt: past,
      intent: INTENT,
    });
    expect(result.delayMs).toBe(0);
    expect(queue.add.mock.calls[0][2]).toEqual({
      delay: 0,
      jobId: `post-post-1-${NOW}`,
    });
  });

  it("passes (postId, scheduledAt) to enqueuePostReminder", async () => {
    await enqueueScheduledPublish({
      postId: "post-1",
      scheduledAt: SCHEDULED,
      intent: INTENT,
    });
    expect(queue.enqueuePostReminder).toHaveBeenCalledTimes(1);
    expect(queue.enqueuePostReminder.mock.calls[0]).toEqual([
      "post-1",
      SCHEDULED,
    ]);
  });

  it("does NOT swallow a reminder failure — it propagates AFTER the job is queued", async () => {
    queue.enqueuePostReminder.mockRejectedValueOnce(new Error("redis blip"));

    await expect(
      enqueueScheduledPublish({
        postId: "post-1",
        scheduledAt: SCHEDULED,
        intent: INTENT,
      }),
    ).rejects.toThrow("redis blip");

    // The publish job WAS enqueued and the row WAS stamped — the caller's
    // rollback (nulling publishJobId) is what makes that job go stale.
    expect(db.scheduledPost.updateMany).toHaveBeenCalledTimes(1);
    expect(queue.add).toHaveBeenCalledTimes(1);
  });

  it("runs afterEnqueue LAST, with the enqueued job, and propagates its failure", async () => {
    const after = vi.fn(async () => {
      order.calls.push("after");
    });
    const result = await enqueueScheduledPublish({
      postId: "post-1",
      scheduledAt: SCHEDULED,
      intent: INTENT,
      afterEnqueue: after,
    });

    expect(order.calls).toEqual(["update", "queue.add", "reminder", "after"]);
    expect(after).toHaveBeenCalledWith(result);
    expect(result).toEqual({
      postId: "post-1",
      jobId: `post-post-1-${NOW}`,
      scheduledAt: SCHEDULED,
      delayMs: 2 * 60 * 60 * 1000,
      destination: "PUBLISH_QUEUE",
    });
  });

  it("propagates an afterEnqueue rejection (matches the pre-refactor inline await)", async () => {
    await expect(
      enqueueScheduledPublish({
        postId: "post-1",
        scheduledAt: SCHEDULED,
        intent: INTENT,
        afterEnqueue: async () => {
          throw new Error("warmup mint failed");
        },
      }),
    ).rejects.toThrow("warmup mint failed");
    expect(queue.add).toHaveBeenCalledTimes(1);
  });

  it("omitting afterEnqueue enqueues nothing extra", async () => {
    await enqueueScheduledPublish({
      postId: "post-1",
      scheduledAt: SCHEDULED,
      intent: INTENT,
    });
    expect(order.calls).toEqual(["update", "queue.add", "reminder"]);
  });
});

/**
 * ═══ THE EXTERNAL_SHEET BRANCH (owner spec Q4) ════════════════════════════
 * Everything here is about ONE property: a handed-off post must never acquire
 * a publish job, and must acquire its durable sweep-exclusion marker BEFORE
 * anything that can fail. The ordering is the entire safety argument — see the
 * docblock on `handOffToExternalSheet`.
 */
describe("enqueueScheduledPublish — EXTERNAL_SHEET handoff", () => {
  beforeEach(() => {
    dest.resolve.mockReturnValue("EXTERNAL_SHEET");
  });

  it("marks the row handed off and enqueues NOTHING", async () => {
    const result = await enqueueScheduledPublish({
      postId: "post-1",
      scheduledAt: SCHEDULED,
      intent: INTENT,
    });

    expect(db.scheduledPost.updateMany).toHaveBeenCalledTimes(1);
    expect(db.scheduledPost.updateMany.mock.calls[0][0]).toEqual({
      where: { id: "post-1", publishTransport: null, targets: { none: { OR: [{ swelloUseAccountDefaults: true }, { igFacebookCrosspost: { not: null } }] } } },
      // `publishJobId: null` joined the marker when the four other job-minting
      // paths (brand approve / release / reschedule / managed dispatch) started
      // sharing this fragment: two of them can be acting on a row that ALREADY
      // carries a job id, and leaving it set would leave a live delayed BullMQ
      // job pointed at a post staff are about to publish by hand. Asserted
      // against the real exported constant so the two cannot drift.
      data: { ...SHEET_HANDOFF_CLAIM_DATA },
    });
    expect(SHEET_HANDOFF_CLAIM_DATA).toEqual({
      publishHandoff: "SHEET_PENDING",
      publishHandoffAt: null,
      publishJobId: null,
      premiumRail: true,
    });

    // THE decisive assertion. A publish job is what makes a post publishable;
    // a handed-off post must never have one.
    expect(queue.add).not.toHaveBeenCalled();
    expect(queue.enqueuePostReminder).not.toHaveBeenCalled();

    expect(result).toEqual({
      postId: "post-1",
      jobId: null,
      scheduledAt: SCHEDULED,
      delayMs: null,
      destination: "EXTERNAL_SHEET",
    });
  });

  it("persists the marker BEFORE calling the Sheet — never the other way round", async () => {
    // Reversing these is the bug: a row written to the Sheet but not yet marked
    // is on the publish queue's radar, so a human posts it AND the worker does.
    // Marking first can only strand a post (recoverable); the reverse
    // double-posts (not).
    await enqueueScheduledPublish({
      postId: "post-1",
      scheduledAt: SCHEDULED,
      intent: INTENT,
    });
    expect(order.calls).toEqual(["update", "sheet.write"]);
  });

  it("throws ExternalSheetHandoffError when the Sheet is not configured — and LEAVES THE MARKER FOR THE RECOVERY SWEEP", async () => {
    // ═══ THIS ASSERTION WAS INVERTED (defect D1), AND THE INVERSION IS THE
    // POINT — READ IT BEFORE CHANGING IT AGAIN ════════════════════════════════
    //
    // The ASSERTIONS below are unchanged: the marker stays, no job is minted,
    // the error is loud. What was WRONG was the claim the old comment made
    // ABOUT them — that leaving the marker set was the whole and finished
    // answer, "deliberate and SAFE".
    //
    // It was half an answer. A row left SHEET_PENDING is excluded from
    // `recoverOverdueScheduledPosts`, from `recoverDriveTargetlessShells` and
    // from the worker's publish claim (all filter `NOT_HANDED_OFF_WHERE`), and
    // it is ALSO absent from the Sheet. Nothing anywhere looked for that
    // intersection, and spec Q10 forbids telling the creator a human is
    // involved — so the post silently never published and nobody was told. Safe
    // from double-posting, yes; but not owned, and therefore lost.
    //
    // The fix is NOT to clear the marker (see `ExternalSheetHandoffError`'s
    // docblock: a failed append is not proof nothing was appended, so clearing
    // it risks a human AND the worker both publishing). It is that
    // `recoverPendingSheetHandoffs` (lib/sheets/handoff-recovery.ts) now OWNS
    // this exact state — it re-appends idempotently and alerts on what it
    // cannot place — and that the API boundary tells the creator their schedule
    // is unconfirmed instead of reporting plain success.
    //
    // So this test now pins "leave it EXACTLY here, for the sweep", and the
    // companion pins in ../../sheets/__tests__/handoff-recovery.test.ts are what
    // make that a promise rather than a hope.
    sheet.write.mockResolvedValueOnce({
      ok: false,
      kind: "NOT_CONFIGURED",
      error: "GOOGLE_CLIENT_ID, HANDOFF_SHEET_ID are missing or blank",
      missing: ["GOOGLE_CLIENT_ID", "HANDOFF_SHEET_ID"],
    });

    const err = await enqueueScheduledPublish({
      postId: "post-1",
      scheduledAt: SCHEDULED,
      intent: INTENT,
    }).catch((e: unknown) => e);

    expect(err).toBeInstanceOf(ExternalSheetHandoffError);
    const typed = err as ExternalSheetHandoffError;
    expect(typed.kind).toBe("NOT_CONFIGURED");
    expect(typed.postId).toBe("post-1");
    expect(typed.missing).toEqual(["GOOGLE_CLIENT_ID", "HANDOFF_SHEET_ID"]);

    // The marker is left EXACTLY as written — the recovery sweep's entire
    // selection predicate is `publishHandoff = SHEET_PENDING`, so a "helpful"
    // rollback here would delete the only handle anything has on this row.
    expect(db.scheduledPost.updateMany).toHaveBeenCalledTimes(1);
    expect(db.scheduledPost.updateMany.mock.calls[0][0].data).toEqual({
      ...SHEET_HANDOFF_CLAIM_DATA,
    });
    expect(queue.add).not.toHaveBeenCalled();
  });

  it("NEVER clears the marker or mints a job to 'unstick' a failed handoff", async () => {
    // The mutation sentinel for the inversion above. Any future "fix" that
    // reacts to a Sheet failure by clearing `publishHandoff` or minting a
    // `publishJobId` — the two ways to make the post go out after all — fails
    // here. Both are unsound for the SAME reason: a failed `values:append` is
    // not evidence that nothing was appended, so either move can put the post
    // on the publish queue while its row is already in front of staff.
    sheet.write.mockResolvedValueOnce({
      ok: false,
      kind: "TRANSIENT",
      error: "Sheets append request failed: TypeError: fetch failed",
    });

    await expect(
      enqueueScheduledPublish({
        postId: "post-1",
        scheduledAt: SCHEDULED,
        intent: INTENT,
      }),
    ).rejects.toBeInstanceOf(ExternalSheetHandoffError);

    // ONE write, and it is the marker. No compensating second write.
    expect(db.scheduledPost.updateMany).toHaveBeenCalledTimes(1);
    const writes = db.scheduledPost.updateMany.mock.calls.map(
      (c) => c[0].data as Record<string, unknown>,
    );
    expect(writes.some((d) => d.publishHandoff === null)).toBe(false);
    expect(writes.some((d) => typeof d.publishJobId === "string")).toBe(false);
    expect(queue.add).not.toHaveBeenCalled();
    expect(queue.enqueuePostReminder).not.toHaveBeenCalled();
  });

  it("throws — never silently falls back to the publish queue — on a Google outage", async () => {
    sheet.write.mockResolvedValueOnce({
      ok: false,
      kind: "TRANSIENT",
      error: "Sheets append request failed: TypeError: fetch failed",
    });

    await expect(
      enqueueScheduledPublish({
        postId: "post-1",
        scheduledAt: SCHEDULED,
        intent: INTENT,
      }),
    ).rejects.toBeInstanceOf(ExternalSheetHandoffError);

    expect(queue.add).not.toHaveBeenCalled();
  });

  it("still runs afterEnqueue on a successful handoff", async () => {
    // The production body is the VA-warmup tail: a creator should still be
    // reminded to warm up their account before a post goes live, whether the
    // worker or a human presses publish.
    const after = vi.fn(async () => {
      order.calls.push("after");
    });
    const result = await enqueueScheduledPublish({
      postId: "post-1",
      scheduledAt: SCHEDULED,
      intent: INTENT,
      afterEnqueue: after,
    });
    expect(order.calls).toEqual(["update", "sheet.write", "after"]);
    expect(after).toHaveBeenCalledWith(result);
  });

  it("does NOT run afterEnqueue when the handoff failed", async () => {
    sheet.write.mockResolvedValueOnce({
      ok: false,
      kind: "AUTH",
      error: "Google token refresh failed: invalid_grant",
    });
    const after = vi.fn(async () => {});
    await expect(
      enqueueScheduledPublish({
        postId: "post-1",
        scheduledAt: SCHEDULED,
        intent: INTENT,
        afterEnqueue: after,
      }),
    ).rejects.toBeInstanceOf(ExternalSheetHandoffError);
    expect(after).not.toHaveBeenCalled();
  });
});
