/**
 * publishing-12 — a finished video that missed its slot by more than 7 days is
 * never published, never cancelled, and the creator is never told.
 *
 * `recoverOverdueScheduledPosts` refuses to auto-publish anything older than
 * `MAX_OVERDUE_MS` (7 days) — deliberately: "stale is better surfaced for a
 * human decision than silently published days or weeks late"
 * (lib/posts/recover-scheduled.ts:87-95). The rows it refuses are counted as
 * `skippedAncientPublishable` — "a finished, ready video the creator scheduled
 * that is now stranded (a genuine, private content loss)" — and that count
 * raises an ADMIN alert, `SCHEDULED_POSTS_STRANDED`.
 *
 * The creator gets nothing. `lib/posts/recover-scheduled.ts` files SystemAlerts
 * and writes PostLogs on the paths it recovers, but the ancient-publishable
 * branch reaches neither `createNotification` nor the outbox, and it writes no
 * PostLog on the stranded row.
 *
 * MEASURED (lane `publishing`; a PUBLISHED post moved back to SCHEDULED with
 * `scheduledAt = now - 8d`, then one sweep tick at the real clock):
 *   {"which":"overdue","result":{"scanned":0,"reEnqueued":0,
 *     "skippedAncientPublishable":1, …}}
 *   SystemAlert  ERROR  SCHEDULED_POSTS_STRANDED
 *     "1 publishable SCHEDULED post(s) (finished video + targets) overdue by
 *      more than 7d were NOT auto-published — each needs a human decision"
 *   Notification count for the creator: unchanged (16 before, 16 after).
 *
 * WHAT THE CREATOR SEES (screenshots, scratchpad/qa-hunt/publishing/shots2 and
 * shots3, 390 px and 1440 px):
 *   - Post detail: a pill reading **SCHEDULED**, and "Scheduled: Aug 28, 2026 ·
 *     4:37 PM" — eight days in the past — with no warning anywhere on the page.
 *     The only affordance is "Change Time".
 *   - Planner: the row sits under the **"UP NEXT"** heading with a "Not started"
 *     chip and the same past date. It is presented as still coming.
 *
 * Severity SERIOUS by the rubric's "a user stuck with no way forward and
 * nothing telling them" — the way forward exists (Change Time) but nothing on
 * any creator surface says it is needed.
 *
 * The assertion is the one this file already makes for the operator: the branch
 * that files the admin alert must also tell the person whose video it is.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";

const src = readFileSync(
  path.join(process.cwd(), "lib/posts/recover-scheduled.ts"),
  "utf8",
);

describe("publishing-12 — the stranded-post branch tells the operator, not the creator", () => {
  it("really does raise the admin alert (control)", () => {
    expect(src).toContain("SCHEDULED_POSTS_STRANDED");
    expect(src).toContain("skippedAncientPublishable");
  });

  it("must also notify the creator whose finished video is stranded", () => {
    const notifiesACreator =
      /createNotification|notifyCreator|sendEmail|enqueueOutbox/.test(src);
    expect(
      notifiesACreator,
      "lib/posts/recover-scheduled.ts raises SCHEDULED_POSTS_STRANDED for the operator " +
        "and writes nothing to the creator: their post detail still reads SCHEDULED with " +
        "a date eight days in the past, and the planner still files it under UP NEXT",
    ).toBe(true);
  });
});
