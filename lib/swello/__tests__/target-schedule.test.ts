import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
import { canonicalSwelloRequest } from "../operation-journal";
const find = vi.hoisted(() => vi.fn());
vi.mock("@/lib/prisma", () => ({ prisma: { swelloOperation: { findMany: find } } }));
import { loadSwelloTargetTimes, loadSwelloTargetDetails, providerTimesForPost } from "../target-schedule";
const scope = { id: "post", userId: "owner", campaignId: "campaign", publishTransport: "SWELLO", visibleAccountIds: ["account"] };
const hash = (value: unknown) => createHash("sha256").update(canonicalSwelloRequest(value)).digest("hex");
function receipt(account = "account", time = new Date("2026-09-08T12:17:00Z")) {
  const source = { kind: "ripple-swello-source-v2", userId: "owner", campaignId: "campaign", scheduledPostId: "post", video: { id: "video" }, targets: [{ targetId: "target", connectedAccountId: account, accountMappingId: "mapping", remoteAccountId: 287, platform: "INSTAGRAM" }] };
  return { id: "operation", state: "RECEIPT_CONFIRMED", revision: 1, requestHash: hash({}), remoteAccountId: 287, remotePostId: "instagram_123", scheduledPostId: "post", remoteScheduledFor: time,
    remoteStatus: "posted", remoteUrl: "https://www.instagram.com/reel/abc123/?token=private#fragment", remotePostedAt: time, remoteObservedAt: new Date(+time + 60_000),
    authorizationSnapshot: { kind: "ripple-swello-authorized-v1", groupId: "625a5a9e-3905-4a94-9e6b-fcabcfaa3ea1", revision: 1, source, sourceHash: hash(source), expectedOperationCount: 1, operationIds: ["operation"], operationHashes: { operation: hash({}) }, media: { issuedAt: "2026-09-07T12:00:00.000Z", expiresAt: "2026-09-07T13:00:00.000Z", sourceHash: hash(source.video) }, credit: { accountId: "credit", required: 0.5, charged: 0.5, refunded: 0 } },
    accountMapping: { id: "mapping", platform: "INSTAGRAM", remoteAccountId: 287, connectedAccountId: account, connectedAccount: { platform: "INSTAGRAM", provider: "PARTNER", providerAccountId: "287", platformUserId: "partner:swello:287", scheduledPosts: [{ id: "target", scheduledPostId: "post", status: "PUBLISHED", publishedAt: time, providerPostId: "instagram_123" }] } } };
}
beforeEach(() => { find.mockReset().mockResolvedValue([]); });
afterEach(() => vi.unstubAllEnvs());
it.each(["eligible", "disabled", "consumed", "foreign", "unspecified", "stale"])("only exposes owner action for %s evidence", async mode => {
  vi.stubEnv("SWELLO_API_KEY", "synthetic"); vi.stubEnv("SWELLO_SCHEDULE_DISPATCH_ENABLED", mode === "disabled" ? "false" : "true");
  const row = receipt();
  Object.assign(row, { state: "CONFIRMATION_REQUIRED", attemptToken: "private-attempt", version: 2, remotePostId: null, confirmationAttempt: mode === "consumed" ? { id: "private-attempt-row" } : null, confirmationWarningEvidence: { codes: ["duplicate_video"], attemptToken: "private-attempt", version: mode === "stale" ? 1 : 2, requestHash: row.requestHash } });
  Object.assign(row.accountMapping.connectedAccount.scheduledPosts[0], { status: "SCHEDULED", publishedAt: null, providerPostId: null }); find.mockResolvedValue([row]);
  const detail = (await loadSwelloTargetDetails([scope], mode === "foreign" ? "other" : mode === "unspecified" ? undefined : "owner")).get("post")?.get("account");
  expect(detail?.confirmationAction).toEqual(mode === "eligible" ? { operationId: "operation", expectedVersion: 2 } : null);
  expect(JSON.stringify(detail)).not.toMatch(/private-attempt|requestHash|attemptToken/);
});
it("exposes only bound confirmation warning codes", async () => {
  const row = receipt();
  Object.assign(row, { state: "CONFIRMATION_REQUIRED", attemptToken: "private-attempt", version: 2, remotePostId: null, confirmationWarningEvidence: { codes: ["duplicate_video"], attemptToken: "private-attempt", version: 2, requestHash: row.requestHash } });
  Object.assign(row.accountMapping.connectedAccount.scheduledPosts[0], { status: "SCHEDULED", publishedAt: null, providerPostId: null });
  find.mockResolvedValue([row]);
  expect((await loadSwelloTargetDetails([scope])).get("post")?.get("account")).toMatchObject({ confirmationWarningCodes: ["duplicate_video"] });
});
it.each([null, { attemptToken: "stale" }, { version: 1 }, { requestHash: "stale" }, { codes: ["unknown-private-code"] }, { message: "private-provider-message" }, { codes: [] }])("keeps malformed or stale warning evidence generic: %j", async change => {
  const row = receipt();
  Object.assign(row, { state: "CONFIRMATION_REQUIRED", attemptToken: "private-attempt", version: 2, remotePostId: null, confirmationWarningEvidence: change === null ? null : { codes: ["duplicate_video"], attemptToken: "private-attempt", version: 2, requestHash: row.requestHash, ...change } });
  Object.assign(row.accountMapping.connectedAccount.scheduledPosts[0], { status: "SCHEDULED", publishedAt: null, providerPostId: null });
  find.mockResolvedValue([row]);
  const detail = (await loadSwelloTargetDetails([scope])).get("post")?.get("account");
  expect(detail).toMatchObject({ submissionStatus: "CONFIRMATION_REQUIRED", confirmationWarningCodes: null });
  expect(JSON.stringify(detail)).not.toMatch(/private|attemptToken|requestHash|version/);
});
it.each([
  ["INTENT", "PENDING"], ["ATTEMPTING", "PENDING"], ["UNKNOWN", "UNCONFIRMED"],
  ["CONFIRMATION_REQUIRED", "CONFIRMATION_REQUIRED"], ["REFUSED", "REFUSED"],
  ["RECEIPT_PENDING", "PENDING_CONFIRMATION"], ["RECEIPT_CONFIRMED", "ACCEPTED"],
])("exposes safe durable %s submission state after reload", async (state, expected) => {
  const row = receipt(); row.state = state;
  Object.assign(row, { remoteScheduledFor: null, remotePostId: null, remoteStatus: null, remoteUrl: null, remoteObservedAt: null });
  Object.assign(row.accountMapping.connectedAccount.scheduledPosts[0], { status: "SCHEDULED", publishedAt: null, providerPostId: null });
  find.mockImplementation(async ({ where }) => where.action === "SCHEDULE" && where.state.in.includes(state) ? [row] : []);
  const detail = (await loadSwelloTargetDetails([scope])).get("post")?.get("account");
  expect(detail).toMatchObject({ submissionStatus: expected, remoteScheduledFor: null, providerStatus: null, providerPermalink: null });
  expect(JSON.stringify(detail)).not.toMatch(/operation|mapping|credit|private|authorization/);
});

it("an unresolved latest revision cannot fall back to an earlier accepted time", async () => {
  const latest = receipt(); latest.state = "UNKNOWN"; latest.revision = 2;
  latest.authorizationSnapshot.revision = 2;
  Object.assign(latest.accountMapping.connectedAccount.scheduledPosts[0], { status: "SCHEDULED", publishedAt: null, providerPostId: null });
  find.mockImplementation(async ({ where }) => where.action === "SCHEDULE" ? [latest, receipt()].filter(row => where.state.in.includes(row.state)) : []);
  const detail = (await loadSwelloTargetDetails([scope])).get("post")?.get("account");
  expect(detail).toMatchObject({ submissionStatus: "UNCONFIRMED", remoteScheduledFor: null, providerStatus: null });
  expect(await loadSwelloTargetTimes([scope])).toEqual(new Map());
});

it.each(["CANCELLED", "FAILED", "PUBLISHED"])("does not expose stale submission success for a %s target", async status => {
  const row = receipt(); row.accountMapping.connectedAccount.scheduledPosts[0].status = status;
  find.mockResolvedValue([row]);
  expect((await loadSwelloTargetDetails([scope])).get("post")?.get("account")).toMatchObject({ submissionStatus: null });
});
it("legacy and empty scopes do not query", async () => {
  expect(await loadSwelloTargetTimes([{ ...scope, publishTransport: null }])).toEqual(new Map());
  await loadSwelloTargetTimes([]); expect(find).not.toHaveBeenCalled();
});
it.each([false, true])("uses only exact-ID confirmed PATCH time (contradiction=%s)", async contradiction => {
  const row = { ...receipt(), remoteContentId: 11 };
  const body = { scheduleOperationId: row.id, patch: { scheduled_for: "2026-09-09T12:00:00Z" } };
  find.mockImplementation(async ({ where }) => where.action === "SCHEDULE" ? [row] : [{ action: "PATCH", scheduledPostId: "post", accountMappingId: "mapping", remoteAccountId: 287, remoteContentId: contradiction ? 12 : 11, remotePostId: row.remotePostId, requestBody: body, requestHash: hash(body), remoteScheduledFor: new Date("2026-09-09T12:20:00Z"), revision: 1 }]);
  expect((await loadSwelloTargetDetails([scope])).get("post")?.get("account")?.remoteScheduledFor).toBe(contradiction ? row.remoteScheduledFor.toISOString() : "2026-09-09T12:20:00.000Z");
});
it("exposes only verified status and a sanitized permalink, never the provider ID", async () => {
  find.mockResolvedValue([receipt()]);
  const detail = (await loadSwelloTargetDetails([scope])).get("post")?.get("account");
  expect(detail).toMatchObject({ providerStatus: "posted", providerPermalink: "https://www.instagram.com/reel/abc123/" });
  expect(JSON.stringify(detail)).not.toMatch(/instagram_123|private|fragment|authorization/);
});
it("a legacy receipt without chosen time can expose a verified post link without inventing a time", async () => {
  find.mockResolvedValue([{ ...receipt(), remoteScheduledFor: null }]);
  expect((await loadSwelloTargetDetails([scope])).get("post")?.get("account")).toMatchObject({ remoteScheduledFor: null, providerStatus: "posted" });
  expect(await loadSwelloTargetTimes([scope])).toEqual(new Map());
});
it.each(["failed", "queued", "assigned", "in progress"])("suppresses %s observation after a foreign provider ID appears", async status => {
  const row = receipt(); row.remoteStatus = status;
  row.accountMapping.connectedAccount.scheduledPosts[0].status = status === "failed" ? "FAILED" : "SCHEDULED";
  row.accountMapping.connectedAccount.scheduledPosts[0].providerPostId = "foreign";
  find.mockResolvedValue([row]);
  expect((await loadSwelloTargetDetails([scope])).get("post")?.get("account")).toMatchObject({ submissionStatus: null, providerStatus: null, providerPermalink: null, providerObservedAt: null, remoteScheduledFor: row.remoteScheduledFor.toISOString() });
});
it.each(["cancelled", "stale-date", "foreign-id", "unsafe-url", "unconfirmed"])("does not link %s publication proof", async drift => {
  const row = receipt();
  const target = row.accountMapping.connectedAccount.scheduledPosts[0];
  if (drift === "cancelled") target.status = "CANCELLED";
  if (drift === "stale-date") target.publishedAt = new Date(0);
  if (drift === "foreign-id") target.providerPostId = "foreign-native-id";
  if (drift === "unsafe-url") row.remoteUrl = "https://evil.example.invalid/post";
  if (drift === "unconfirmed") row.state = "RECEIPT_PENDING";
  find.mockResolvedValue([row]);
  const detail = (await loadSwelloTargetDetails([scope])).get("post")?.get("account");
  expect(detail?.providerPermalink).toBeNull();
  if (drift !== "unsafe-url") expect(detail?.providerStatus).toBeNull();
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
