import { beforeEach, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
import { canonicalSwelloRequest } from "../operation-journal";
const find = vi.hoisted(() => vi.fn());
vi.mock("@/lib/prisma", () => ({ prisma: { swelloOperation: { findMany: find } } }));
import { loadSwelloTargetTimes, providerTimesForPost } from "../target-schedule";
const scope = { id: "post", userId: "owner", campaignId: "campaign", publishTransport: "SWELLO", visibleAccountIds: ["account"] };
const hash = (value: unknown) => createHash("sha256").update(canonicalSwelloRequest(value)).digest("hex");
function receipt(account = "account", time = new Date("2026-09-08T12:17:00Z")) {
  const source = { kind: "ripple-swello-source-v2", userId: "owner", campaignId: "campaign", scheduledPostId: "post", video: { id: "video" }, targets: [{ targetId: "target", connectedAccountId: account, accountMappingId: "mapping", remoteAccountId: 287 }] };
  return { id: "operation", revision: 1, requestHash: hash({}), remoteAccountId: 287, scheduledPostId: "post", remoteScheduledFor: time,
    authorizationSnapshot: { kind: "ripple-swello-authorized-v1", groupId: "625a5a9e-3905-4a94-9e6b-fcabcfaa3ea1", revision: 1, source, sourceHash: hash(source), expectedOperationCount: 1, operationIds: ["operation"], operationHashes: { operation: hash({}) }, media: { issuedAt: "2026-09-07T12:00:00.000Z", expiresAt: "2026-09-07T13:00:00.000Z", sourceHash: hash(source.video) }, credit: { accountId: "credit", required: 0.5, charged: 0.5, refunded: 0 } },
    accountMapping: { id: "mapping", remoteAccountId: 287, connectedAccountId: account, connectedAccount: { scheduledPosts: [{ id: "target", scheduledPostId: "post" }] } } };
}
beforeEach(() => find.mockReset().mockResolvedValue([]));
it("legacy and empty scopes do not query", async () => {
  expect(await loadSwelloTargetTimes([{ ...scope, publishTransport: null }])).toEqual(new Map());
  await loadSwelloTargetTimes([]); expect(find).not.toHaveBeenCalled();
});
it("queries only scoped current owner, campaign and visible accounts; selects no secrets", async () => {
  await loadSwelloTargetTimes([scope]);
  const query = find.mock.calls[0][0];
  expect(query.where.OR[0]).toMatchObject({ scheduledPostId: "post", scheduledPost: { userId: "owner", campaignId: "campaign", publishTransport: "SWELLO" }, accountMapping: { connectedAccountId: { in: ["account"] }, creatorMapping: { creatorUserId: "owner", campaignId: "campaign" }, connectedAccount: { userId: "owner", campaignId: "campaign", scheduledPosts: { some: { scheduledPostId: "post" } } } } });
  expect(JSON.stringify(query.select)).not.toMatch(/requestBody|token|username/);
});
it("projects latest non-null sibling times and dedupes the restricted time-only list", async () => {
  const time = new Date("2026-09-08T12:17:00Z");
  find.mockResolvedValue([
    receipt(), receipt("second"), receipt("account", new Date("2026-09-08T12:00:00Z")),
  ]);
  const result = await loadSwelloTargetTimes([{ ...scope, visibleAccountIds: ["account", "second"] }]);
  expect(result.get("post")?.get("account")).toBe(time.toISOString());
  expect(providerTimesForPost(result, "post")).toEqual([time.toISOString()]);
  expect(JSON.stringify([...result.get("post")!])).not.toMatch(/authorization|credit|mapping|operation/);
});
it.each(["remote", "target", "unstamped"])("omits %s identity drift", async drift => {
  const row = receipt();
  if (drift === "remote") row.accountMapping.remoteAccountId = 999;
  if (drift === "target") row.accountMapping.connectedAccount.scheduledPosts[0].id = "replacement";
  find.mockResolvedValue([drift === "unstamped" ? { ...row, authorizationSnapshot: null } : row]);
  expect(await loadSwelloTargetTimes([scope])).toEqual(new Map());
});
