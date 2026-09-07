/**
 * publishing-14 — the post detail page shows the creator the raw database enum.
 *
 * `app/posts/[id]/page.tsx:937-939` renders the parent status badge as
 * `<Badge variant={getStatusBadgeVariant(post.status)}>{post.status}</Badge>`,
 * and :1599 does the same for each target. `post.status` is `PostStatus`
 * straight out of Prisma, so the badge reads `PARTIALLY_PUBLISHED`,
 * `PENDING_APPROVAL`, `PUBLISHING`.
 *
 * MEASURED (screenshot scratchpad/qa-hunt/publishing/shots4/detail-1440.png,
 * the 3-target post that published to Instagram and YouTube and failed on
 * TikTok): the pill at the top right of the page reads, verbatim,
 *
 *     PARTIALLY_PUBLISHED
 *
 * This is the page the failure e-mail sends the creator to — "Post partially
 * published … Open it to retry" — so it is the first thing they read after
 * being told something went wrong. Everywhere else the product spells the same
 * state out in words: the bell says "Post partially published", the e-mail says
 * "your post had an issue on 1 platform".
 *
 * MINOR: nothing is wrong, it is only spelled in SCREAMING_SNAKE_CASE. It is on
 * the list because it is the one creator-facing surface in this stream that
 * leaks a schema identifier, and because it is one lookup table away from fixed.
 *
 * Repro: publish a post to two accounts with one of them failing (arm the lane
 * stub with `{"pfm":{"publishThenFail":true}}` for one platform), then open
 * `/posts/<id>`.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";

const src = readFileSync(
  path.join(process.cwd(), "app/posts/[id]/page.tsx"),
  "utf8",
);

describe("publishing-14 — the status badge must render a label, not the enum", () => {
  it("the parent badge does not print post.status verbatim", () => {
    expect(
      src,
      "app/posts/[id]/page.tsx:938 renders `{post.status}` inside the Badge, so the " +
        "creator reads PARTIALLY_PUBLISHED / PENDING_APPROVAL on the page the failure " +
        "e-mail links them to",
    ).not.toMatch(/<Badge variant=\{getStatusBadgeVariant\(post\.status\)\}>\s*\{post\.status\}/);
  });

  it("the per-target badge does not print target.status verbatim", () => {
    expect(
      src,
      "app/posts/[id]/page.tsx:1599 does the same for every per-target badge",
    ).not.toMatch(
      /<Badge variant=\{getStatusBadgeVariant\(target\.status\)\}[^>]*>\s*\{target\.status\}/,
    );
  });
});
