/**
 * lib/swello/__tests__/post-mutation-readback.test.ts
 *
 * The two wire-level pieces the PATCH/replacement protocol needs from the
 * client: a PATCH that can be re-sent under ONE immutable key, and the SUPPORTED
 * readback — a lookup of a KNOWN remote post id through the documented posts
 * feed, which is the only evidence this integration accepts that a mutation or a
 * cancellation landed.
 *
 * ⚠️ `findPostById` reports ABSENCE AS NULL, never as a cancellation and never
 * as a failure. The verdict is made by `post-mutation-policy.ts`; this file only
 * proves the read is bounded, identity-checked and honest about not finding
 * anything.
 */
import { describe, expect, it, vi } from "vitest";
import { SwelloClient } from "../client";
import { SwelloError } from "../errors";

const post = (over: Record<string, unknown> = {}) => ({
  object: "post", id: "tiktok_7033", platform: "tiktok", account: "sample",
  account_id: 287, content_id: 9442, url: null, posted_at: null,
  status: "scheduled", stats: null, ...over,
});
const page = (posts: unknown[], over: Record<string, unknown> = {}) => ({
  data: { object: "list", total: posts.length, has_more: false, next_cursor: null, metrics_as_of: null, posts, ...over },
});
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
function setup(...responses: Response[]) {
  const fetcher = vi.fn();
  for (const response of responses) fetcher.mockResolvedValueOnce(response);
  const client = new SwelloClient({ apiKey: "sw_live_test", timeoutMs: 20, maxPages: 3 }, { fetch: fetcher as typeof fetch });
  return { fetcher, client };
}

describe("a PATCH that is safe to re-send", () => {
  it("carries the caller's immutable key and only the documented fields", async () => {
    const { client, fetcher } = setup(json({ opaque: true }));
    expect(await client.patch(9442, { caption: "new" }, "key-abc")).toEqual({ opaque: true });
    const [url, init] = fetcher.mock.calls[0];
    expect(url).toBe("https://api.swello.ai/v1/schedule/9442");
    expect(init.method).toBe("PATCH");
    expect(init.headers["Idempotency-Key"]).toBe("key-abc");
    expect(JSON.parse(init.body)).toEqual({ caption: "new" });
  });
  it("refuses a header-splitting or empty key BEFORE any request", async () => {
    for (const key of ["", "  ", "key\r\nX-Injected: 1"]) {
      const { client, fetcher } = setup(json({ opaque: true }));
      expect(() => client.patch(9442, { caption: "new" }, key)).toThrow(SwelloError);
      expect(fetcher).not.toHaveBeenCalled();
    }
  });
  it("still accepts the pre-existing two-argument call and sends no key", async () => {
    const { client, fetcher } = setup(json({ opaque: true }));
    await client.patch(9442, { caption: "new" });
    expect(fetcher.mock.calls[0][1].headers["Idempotency-Key"]).toBeUndefined();
  });
  it("keeps a PATCH failure UNKNOWN_COMMIT — a failed send is not a failed change", async () => {
    const { client } = setup(json({ error: { code: "boom" } }, 500));
    await expect(client.patch(9442, { caption: "new" }, "key-abc")).rejects.toMatchObject({ outcome: "UNKNOWN_COMMIT" });
  });
});

describe("supported readback of a known remote post id", () => {
  it("finds the post through the documented all-status feed", async () => {
    const { client, fetcher } = setup(json(page([post()])));
    expect((await client.findPostById("tiktok_7033"))?.id).toBe("tiktok_7033");
    expect(fetcher.mock.calls[0][0]).toBe("https://api.swello.ai/v1/posts?status=all");
    expect(fetcher.mock.calls[0][1].method).toBe("GET");
  });
  it("follows pages until it finds the id", async () => {
    const { client, fetcher } = setup(
      json(page([post({ id: "tiktok_1" })], { has_more: true, next_cursor: "c2" })),
      json(page([post()])),
    );
    expect((await client.findPostById("tiktok_7033"))?.status).toBe("scheduled");
    expect(fetcher).toHaveBeenCalledTimes(2);
  });
  it("REPORTS ABSENCE AS NULL, not as a cancellation and not as an error", async () => {
    const { client } = setup(json(page([post({ id: "tiktok_other" })])));
    expect(await client.findPostById("tiktok_7033")).toBeNull();
  });
  it("refuses a row whose identity contradicts the caller's known binding", async () => {
    const { client } = setup(json(page([post({ account_id: 999 })])));
    await expect(client.findPostById("tiktok_7033", { remoteAccountId: 287 })).rejects.toMatchObject({ kind: "INVALID_RESPONSE", outcome: "READ_FAILED" });
    const other = setup(json(page([post()])));
    await expect(other.client.findPostById("tiktok_7033", { platform: "instagram" })).rejects.toMatchObject({ outcome: "READ_FAILED" });
  });
  it("refuses a page that returns the same id twice rather than picking one", async () => {
    const { client } = setup(json(page([post(), post({ status: "cancelled" })], { total: 2 })));
    await expect(client.findPostById("tiktok_7033")).rejects.toMatchObject({ kind: "INVALID_RESPONSE" });
  });
  it("refuses an empty id before any request", async () => {
    const { client, fetcher } = setup(json(page([post()])));
    await expect(client.findPostById("  ")).rejects.toMatchObject({ kind: "INVALID_INPUT", outcome: "REFUSED" });
    expect(fetcher).not.toHaveBeenCalled();
  });
  it("stays a READ failure when the feed itself fails — never an UNKNOWN_COMMIT", async () => {
    const { client } = setup(json({ error: { code: "unauthorized" } }, 401));
    await expect(client.findPostById("tiktok_7033")).rejects.toMatchObject({ outcome: "READ_FAILED" });
  });
});
