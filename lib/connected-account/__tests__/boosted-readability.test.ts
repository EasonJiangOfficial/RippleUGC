import { afterEach, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ resolve: vi.fn(), posts: vi.fn() }));
vi.mock("@/lib/scrape/boosted-public-feed", () => ({ createBoostedFeedScraper: () => mocks }));
vi.mock("@/lib/scrape/facebook-scraper3", () => ({ createFacebookResourceScraper: () => ({ resolveAccount: mocks.resolve, posts: mocks.posts }) }));
import { probeBoostedReadability } from "../boosted-readability";
afterEach(() => { vi.resetAllMocks(); vi.useRealTimers(); });
it("confirms only observed public posts, not merely a resolved identity", async () => {
  mocks.resolve.mockResolvedValue("id"); mocks.posts.mockResolvedValue({ posts: [{ id: "post" }] });
  expect(await probeBoostedReadability("INSTAGRAM", "handle")).toMatchObject({ status: "readable" });
});
it.each(["empty", "config", "rate-limit", "transient", "payload"])("keeps %s unknown, never private or zero earnings", async kind => {
  mocks.resolve.mockResolvedValue("id");
  if (kind === "empty") mocks.posts.mockResolvedValue({ posts: [] });
  else mocks.posts.mockRejectedValue(new Error(kind));
  expect(await probeBoostedReadability("TIKTOK", "handle")).toMatchObject({ status: "unknown" });
});
it("bounds a stalled probe and does not launch its next request", async () => {
  vi.useFakeTimers(); mocks.resolve.mockReturnValue(new Promise(() => {}));
  const pending = probeBoostedReadability("YOUTUBE", "handle");
  await vi.advanceTimersByTimeAsync(4000);
  expect(await pending).toMatchObject({ status: "unknown" });
  expect(mocks.posts).not.toHaveBeenCalled();
});
it("never probes a Snapchat handle (no public feed; the scraper would fall through to YouTube)", async () => {
  expect(await probeBoostedReadability("SNAPCHAT", "handle")).toMatchObject({ status: "unknown" });
  expect(mocks.resolve).not.toHaveBeenCalled();
  expect(mocks.posts).not.toHaveBeenCalled();
});
