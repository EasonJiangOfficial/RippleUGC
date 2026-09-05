/**
 * publishing-09 — a target settled by the stuck-PUBLISHING recovery cron never
 * mints its PlatformPost, so its pay-rate snapshot is taken at FEED-SYNC time
 * instead of publish time.
 *
 * Five code paths write `PostTarget.status = "PUBLISHED"`. Four of them mint the
 * PlatformPost in the same breath, because `trackPublishedPost` is what puts the
 * post into views / earnings / matching from the moment it is live, AND because
 * `lib/sync/track-published-post.ts` writes the campaign pay-rate snapshot on
 * CREATE ONLY ("the rate is locked to the campaign's value at publish time"):
 *
 *   worker/index.ts:1454                    trackPublishedPost(…)  ✅
 *   lib/posts/retry-publish.ts:634          trackPublishedPost(…)  ✅
 *   lib/posting/batch-publish.ts:532        trackPublishedPost(…)  ✅
 *   lib/sheets/handoff-writeback.ts:815     trackPublishedPost(…)  ✅
 *   lib/posting/publish-recovery.ts:247-281  ← NOTHING
 *
 * The recovery branch writes status / platformPostId / publishedAt and clears
 * needsReauth, then returns. `grep -n trackPublishedPost lib/posting/
 * publish-recovery.ts` returns zero lines.
 *
 * WHO REACHES IT: any target whose 5-minute PFM poll times out — the ordinary
 * "PFM accepted it, the result was slow" case (worker/index.ts leaves it
 * PUBLISHING deliberately, F8 on the checklist). The creator sees "posting…",
 * then "Recovered stuck INSTAGRAM @x — post is live on platform (…)" and the
 * post goes PUBLISHED with no PlatformPost behind it. Views, earnings and the
 * community feed stay empty for that post until the next feed sync discovers
 * it, and the rate that sync locks is the campaign's rate THEN — so a
 * `paymentPerVideo` edited between the publish and the sync is silently applied
 * to a post that was already live.
 *
 * Black-box, lane `publishing` (b3.log, F8b): a PUBLISHED target was reverted to
 * PUBLISHING with its providerPostId kept and its PlatformPost rows deleted,
 * then `recoverStuckPublishingTarget` was run with an injected now of +4 min.
 * The target went back to PUBLISHED — and the PlatformPost count stayed 0.
 *
 * This test reads the module source, the way __tests__/worker/
 * publish-limbo-guards.test.ts reads worker/index.ts: the recovery sweep is a
 * cron body with module-level side effects around it, and the invariant being
 * asserted is a WIRING invariant — "the PUBLISHED writer mints the row" — not a
 * branch outcome.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";

const root = process.cwd();
const read = (p: string) => readFileSync(path.join(root, p), "utf8");

const PUBLISHED_WRITERS = [
  "worker/index.ts",
  "lib/posts/retry-publish.ts",
  "lib/posting/batch-publish.ts",
  "lib/sheets/handoff-writeback.ts",
  "lib/posting/publish-recovery.ts",
] as const;

describe("publishing-09 — every PUBLISHED writer mints the PlatformPost", () => {
  it("the four other writers call trackPublishedPost (control)", () => {
    for (const file of PUBLISHED_WRITERS.slice(0, 4)) {
      expect(read(file), `${file} should call trackPublishedPost`).toContain(
        "trackPublishedPost(",
      );
    }
  });

  it("publish-recovery writes PUBLISHED, so it must mint the PlatformPost too", () => {
    const src = read("lib/posting/publish-recovery.ts");

    // It really does settle targets PUBLISHED — this is not a file that never
    // reaches the state.
    expect(src).toContain('status: "PUBLISHED"');

    expect(
      src,
      "lib/posting/publish-recovery.ts settles targets PUBLISHED but never calls " +
        "trackPublishedPost, so a poll-timeout post has no PlatformPost until the " +
        "next feed sync — and the pay-rate snapshot is then taken at sync time",
    ).toContain("trackPublishedPost(");
  });
});
