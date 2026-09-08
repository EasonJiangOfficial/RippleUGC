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
  expect(posts).toHaveBeenCalledWith({ client_reference: "ref", status: "all", limit: 500 });
});
it.each(["account_id", "content_id", "id", "platform", "client_reference"])("refuses foreign %s evidence", async field => {
  const { posts, input } = setup(); posts.mockResolvedValue(page([{ ...row, [field]: "foreign" }]));
  expect((await readSwelloMetrics(input)).observation).toBeNull();
});
it("never accepts a match from an incomplete request budget", async () => {
  const { posts, input } = setup(); posts.mockResolvedValue(page([row], true, "next")); input.maxRequests = 1;
  expect(await readSwelloMetrics(input)).toMatchObject({ observation: null, complete: false, requests: 1 });
});
it("rejects duplicate posts across pages", async () => {
  const { posts, input } = setup(); posts.mockResolvedValueOnce(page([row], true, "next")).mockResolvedValueOnce(page([row]));
  expect((await readSwelloMetrics(input)).observation).toBeNull();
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
