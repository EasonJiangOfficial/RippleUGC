import { afterEach, expect, it, vi } from "vitest";
const transaction = vi.hoisted(() => vi.fn());
vi.mock("@/lib/prisma", () => ({ prisma: { $transaction: transaction } }));
import { cancelRemoteSwelloPost } from "../remote-cancellation";
afterEach(() => { vi.unstubAllEnvs(); vi.clearAllMocks(); });
it("default-off cancellation has no database or HTTP effects", async () => {
  vi.stubEnv("SWELLO_SCHEDULE_DISPATCH_ENABLED", "false");
  const fetcher = vi.fn();
  expect(await cancelRemoteSwelloPost({ userId: "fixture", scheduledPostId: "fixture" }, { fetch: fetcher })).toEqual({ status: "DISABLED", results: [] });
  expect(transaction).not.toHaveBeenCalled(); expect(fetcher).not.toHaveBeenCalled();
});
