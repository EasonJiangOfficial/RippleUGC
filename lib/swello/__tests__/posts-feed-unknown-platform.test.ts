import { describe, expect, it } from "vitest";
import { swelloPostsPageSchema } from "../types";

// Production, 2026-10-16: GET /v1/posts returned six `snapchat` posts. The
// strict platform enum rejected the WHOLE page ("invalid_response
// (read_failed)"), so a creator's Change Time showed "Last change request was
// not confirmed" although Swello had already moved the post, and receipt and
// status pages could not be read either. Same class as the 2026-10-06
// /v1/creators fix (creators-unknown-platform.test.ts).
const row = (id: string, platform: string, extra: Record<string, unknown> = {}) => ({
  object: "post", id, platform, account: "eson.creates", account_id: 799, content_id: 20069,
  status: "assigned", url: null, posted_at: null, scheduled_for: "2026-10-16T23:34:00Z",
  stats: null, failure_reason: null, ...extra,
});
const page = (posts: unknown[]) => ({
  data: { object: "list", total: posts.length, has_more: false, next_cursor: null, metrics_as_of: null, posts },
});

describe("swelloPostsPageSchema: unsupported platforms", () => {
  it("skips a post on a platform Ripple does not post to, and keeps the rest", () => {
    const parsed = swelloPostsPageSchema.parse(page([row("instagram_3924", "instagram"), row("snapchat_61", "snapchat"), row("tiktok_17175", "tiktok")]));
    expect(parsed.data.posts.map((p) => p.id)).toEqual(["instagram_3924", "tiktok_17175"]);
  });

  it("still rejects a malformed post on a SUPPORTED platform", () => {
    expect(swelloPostsPageSchema.safeParse(page([row("instagram_3924", "instagram", { url: "not a url" })])).success).toBe(false);
  });

  it("is idempotent: re-parsing an already filtered page changes nothing", () => {
    const once = swelloPostsPageSchema.parse(page([row("youtube_2128", "youtube"), row("snapchat_62", "snapchat")]));
    expect(swelloPostsPageSchema.parse(once)).toEqual(once);
  });
});
