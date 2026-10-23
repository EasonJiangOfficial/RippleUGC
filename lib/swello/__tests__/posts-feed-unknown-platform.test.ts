import { describe, expect, it, vi } from "vitest";
import { swelloPostsPageSchema } from "../types";
import { SwelloClient } from "../client";
import live from "./fixtures/swello-live-2026-10-19.json";

// Production, 2026-10-16: GET /v1/posts returned six posts on a platform Ripple
// did not support (then `snapchat`). The strict platform enum rejected the
// WHOLE page ("invalid_response (read_failed)"), so a creator's Change Time
// showed "Last change request was not confirmed" although Swello had already
// moved the post, and receipt and status pages could not be read either. Same
// class as the 2026-10-06 /v1/creators fix (creators-unknown-platform.test.ts).
// Snapchat is supported since 2026-10-18, so the unknown fixture is invented.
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
    const parsed = swelloPostsPageSchema.parse(page([row("instagram_3924", "instagram"), row("threads_61", "threads"), row("tiktok_17175", "tiktok")]));
    expect(parsed.data.posts.map((p) => p.id)).toEqual(["instagram_3924", "tiktok_17175"]);
  });

  it("still rejects a malformed post on a SUPPORTED platform", () => {
    expect(swelloPostsPageSchema.safeParse(page([row("instagram_3924", "instagram", { url: "not a url" })])).success).toBe(false);
  });

  it("is idempotent: re-parsing an already filtered page changes nothing", () => {
    const once = swelloPostsPageSchema.parse(page([row("youtube_2128", "youtube"), row("threads_62", "threads")]));
    expect(swelloPostsPageSchema.parse(once)).toEqual(once);
  });
});

describe("the six live snapchat posts (2026-10-19)", () => {
  const ids = live.snapchatPostsPage.posts.map((p) => p.id);
  const client = () => {
    const fetcher = vi.fn().mockResolvedValue(new Response(JSON.stringify({ data: live.snapchatPostsPage }), { status: 200 }));
    return new SwelloClient({ apiKey: "sw_test" }, { fetch: fetcher as typeof fetch });
  };

  it("all parse through the strict posts() page", async () => {
    const posts = (await client().posts({ status: "all" })).data.posts;
    expect(posts.map((p) => p.id)).toEqual(ids);
    expect(ids).toHaveLength(6);
    // Date-only posted_at with scheduled provenance is not a posted time.
    expect(posts.every((p) => p.platform === "snapchat" && p.posted_at === null && p.late === true)).toBe(true);
  });

  it("all parse through the lenient postsPage(), none unparsed", async () => {
    const result = await client().postsPage({ status: "all" });
    expect(result.rows.map((p) => p.id)).toEqual(ids);
    expect(result.skipped).toBe(0);
    expect(result.unparsed).toEqual([]);
  });
});
