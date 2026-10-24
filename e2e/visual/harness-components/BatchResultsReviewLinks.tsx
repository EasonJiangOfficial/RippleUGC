"use client";

/**
 * Level 3 (real import): the batch "Scheduled" screen with the review-link map
 * `BatchPostPanel` builds (owner 2026-10-23, "do A"):
 *   clip-1  approval on, the server handed the URL over -> link card;
 *   clip-2  approval on, the fetch was rate-limited     -> "Review link" + copy;
 *   clip-3  a brand deal with approval off (409)        -> nothing at all.
 */
import { BatchResultsScreen } from "@/components/posts/composer/BatchResultsScreen";

const items = [
  { ref: "r1", filename: "clip-1.mp4" },
  { ref: "r2", filename: "clip-2.mp4" },
  { ref: "r3", filename: "clip-3.mp4" },
];
const outcomes = items.map((i, n) => ({ ref: i.ref, status: "planned" as const, postId: `post-${n + 1}` }));

export function BatchResultsReviewLinks() {
  return (
    <div className="max-w-xl">
      <BatchResultsScreen
        items={items}
        outcomes={outcomes}
        progress={{}}
        running={false}
        runningTitle="Scheduling your batch…"
        doneTitle="Batch scheduled"
        summaryLine="3 videos scheduled."
        retryable={0}
        onRetry={() => {}}
        onStop={() => {}}
        onDone={() => {}}
        reviewLinks={{
          r1: {
            state: "ACTIVE",
            url: "https://rippleugc.com/review/0123456789abcdef0123456789abcdef",
            expiresAt: new Date(Date.now() + 7 * 864e5).toISOString(),
          },
          r2: { state: "NONE", url: null, expiresAt: null },
        }}
      />
    </div>
  );
}
