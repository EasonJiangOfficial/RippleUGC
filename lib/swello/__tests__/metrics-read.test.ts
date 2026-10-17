import { expect, it, vi } from "vitest";
import { readSwelloMetrics } from "../metrics-read";
const identity = { clientReference: "ref", remotePostId: "instagram_1", remoteAccountId: 1, remoteContentId: 2, platform: "INSTAGRAM" };
const row = { id: "instagram_1", platform: "instagram", account: "fixture", account_id: 1, content_id: 2, status: "posted", url: "https://instagram.com/p/abc/", posted_at: "2026-09-08T00:00:00Z", stats: { views: 0, likes: null, comments: 1 } };
const page = (posts: unknown[], more = false, cursor: string | null = null) => ({ data: { object: "list", total: posts.length, has_more: more, next_cursor: cursor, metrics_as_of: "2026-09-08T01:00:00Z", posts } });
const setup = () => {
  const posts = vi.fn().mockResolvedValue(page([row]));
  return { posts, input: { client: { posts }, identity, deadline: Date.now() + 10000, maxRequests: 2, shouldContinue: () => true } };
};
it("returns the exact measured post and its own page timestamp", async () => {
  const { posts, input } = setup();
  expect(await readSwelloMetrics(input)).toEqual({ requests: 1, observation: row, metricsAsOf: "2026-09-08T01:00:00Z", complete: true });
  expect(posts).toHaveBeenCalledWith({ platform: ["instagram"], status: "posted", limit: 500 });
});
it("finds a documented post without account_id among unrelated published history", async () => {
  const { posts, input } = setup();
  const { account_id: _unused, ...documented } = row;
  posts.mockResolvedValue(page([{ ...row, id: "instagram_other", content_id: 99 }, documented]));
  expect(await readSwelloMetrics(input)).toMatchObject({ observation: documented, complete: true });
});
it("finds a later-page match and retains that response observation time", async () => {
  const { posts, input } = setup();
  const { account_id: _unused, ...documented } = row;
  posts.mockResolvedValueOnce(page([{ ...row, id: "instagram_other" }], true, "next"))
    .mockResolvedValueOnce(page([documented]));
  expect(await readSwelloMetrics(input)).toMatchObject({ requests: 2, observation: documented, complete: true });
  expect(posts).toHaveBeenLastCalledWith({ platform: ["instagram"], status: "posted", limit: 500, cursor: "next" });
});
it("requires the documented content identity even when account_id is absent", async () => {
  const { posts, input } = setup();
  const { account_id: _account, content_id: _content, ...incomplete } = row;
  posts.mockResolvedValue(page([incomplete]));
  expect((await readSwelloMetrics(input)).observation).toBeNull();
});
it.each(["account_id", "content_id", "id", "platform", "client_reference"])("refuses foreign %s evidence", async field => {
  const { posts, input } = setup(); posts.mockResolvedValue(page([{ ...row, [field]: "foreign" }]));
  expect((await readSwelloMetrics(input)).observation).toBeNull();
});
it.each([null, "REF"])("K19: an echoed client_reference of %j is no contradiction", async echo => {
  const { posts, input } = setup(); posts.mockResolvedValue(page([{ ...row, client_reference: echo }]));
  expect((await readSwelloMetrics(input)).observation).toMatchObject({ id: "instagram_1" });
});
it("accepts an exact globally unique match without scanning over 3000 history rows", async () => {
  const { posts, input } = setup(); posts.mockResolvedValue({ data: { ...page([row], true, "next").data, total: 4000 } }); input.maxRequests = 1;
  expect(await readSwelloMetrics(input)).toMatchObject({ observation: row, complete: true, requests: 1 });
  expect(posts).toHaveBeenCalledTimes(1);
});
it("rejects duplicate identity within the observed page", async () => {
  const { posts, input } = setup(); posts.mockResolvedValue(page([row, row], true, "next"));
  expect((await readSwelloMetrics(input)).observation).toBeNull();
});
it("does not accept a missing match when the history budget is exhausted", async () => {
  const { posts, input } = setup(); input.maxRequests = 1;
  posts.mockResolvedValue(page([{ ...row, id: "instagram_other" }], true, "next"));
  expect(await readSwelloMetrics(input)).toMatchObject({ observation: null, complete: false, requests: 1 });
});
it("stops without HTTP after shutdown or expired deadline", async () => {
  const { posts, input } = setup(); input.shouldContinue = () => false;
  await readSwelloMetrics(input); input.shouldContinue = () => true; input.deadline = Date.now() - 1;
  await readSwelloMetrics(input); expect(posts).not.toHaveBeenCalled();
});
it("preserves provider errors for the caller's shared cooldown", async () => {
  const { posts, input } = setup(); const error = new Error("synthetic rate limit"); posts.mockRejectedValue(error);
  await expect(readSwelloMetrics(input)).rejects.toBe(error);
});
it("counts failed HTTP against the caller's shared budget", async () => {
  const { posts, input } = setup(); const onRequest = vi.fn(); posts.mockRejectedValue(new Error("synthetic"));
  await expect(readSwelloMetrics({ ...input, onRequest })).rejects.toThrow("synthetic");
  expect(onRequest).toHaveBeenCalledTimes(1);
});
it("does not return a writable observation after shutdown during HTTP", async () => {
  const { posts, input } = setup();
  posts.mockImplementation(async () => { input.shouldContinue = () => false; return page([row]); });
  expect((await readSwelloMetrics(input)).observation).toBeNull();
});
it("stops a repeated cursor without accepting partial evidence", async () => {
  const { posts, input } = setup(); input.maxRequests = 6; posts.mockResolvedValue(page([], true, "same"));
  expect(await readSwelloMetrics(input)).toMatchObject({ requests: 2, observation: null, complete: false });
});
it("keeps the matched page timestamp when later pages are empty", async () => {
  const { posts, input } = setup();
  posts.mockResolvedValueOnce(page([row], true, "next")).mockResolvedValueOnce({ data: { ...page([]).data, metrics_as_of: "2026-09-08T02:00:00Z" } });
  expect(await readSwelloMetrics(input)).toMatchObject({ observation: row, metricsAsOf: "2026-09-08T01:00:00Z", complete: true });
});
