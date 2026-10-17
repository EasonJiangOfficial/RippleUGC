import { createHash } from "node:crypto";
import { beforeEach, expect, it, vi } from "vitest";
import { canonicalSwelloRequest } from "../operation-journal";

// The linker itself, not only its shared gate: an edited post must link once
// its edit settles (3 of 3 edited posts were unlinked on production, 2026-10-17).
// Every other guard sees a valid fixture; only the PATCH row varies.
const stamp = vi.hoisted(() => ({ value: null as unknown }));
vi.mock("../authorization", () => ({ parseSwelloScheduleAuthorization: () => stamp.value }));
import { linkSwelloPlatformPostInTx } from "../platform-post-link";

const hash = (body: unknown) => createHash("sha256").update(canonicalSwelloRequest(body)).digest("hex");
const url = "https://www.instagram.com/reel/ABC_123/";
const scheduleBody = { platform: "instagram", caption: "x" };
const op = {
  id: "s1", version: 3, scheduledPostId: "p", accountMappingId: "m", action: "SCHEDULE", state: "RECEIPT_CONFIRMED",
  remoteStatus: "posted", remotePostedAt: new Date("2026-10-10T16:00:00Z"), remotePostId: "instagram_1", remoteUrl: url,
  remoteAccountId: 1, requestBody: scheduleBody, requestHash: hash(scheduleBody), authorizationSnapshot: {},
};
const post = { id: "p", userId: "u", campaignId: "c", publishTransport: "SWELLO", premiumRail: true, publishHandoff: null, publishJobId: null, status: "PUBLISHED" };
const target = { id: "t", scheduledPostId: "p", connectedAccountId: "a", status: "PUBLISHED", providerPostId: "instagram_1", publishedAt: op.remotePostedAt, platformPostId: null };
const mapping = {
  id: "m", creatorMappingId: "cm", connectedAccountId: "a", remoteAccountId: 1, platform: "INSTAGRAM",
  creatorMapping: { creatorUserId: "u", campaignId: "c" },
  connectedAccount: { userId: "u", disconnectedAt: null, campaignId: "c", platform: "INSTAGRAM", provider: "PARTNER", providerAccountId: "1", platformUserId: "partner:swello:1" },
};
const native = { id: "pp", connectedAccountId: "a", platform: "INSTAGRAM", platformPostId: "ABC_123", permalinkUrl: url, scheduledPostTargetId: null };

function edit(state: string, over: Record<string, unknown> = {}) {
  const requestBody = { scheduleOperationId: "s1", patch: { scheduled_for: "2026-10-10T16:00:00Z" } };
  return { id: "e1", action: "PATCH", state, requestBody, requestHash: hash(requestBody), refusalCode: null, leaseExpiresAt: null, ...over };
}
function tx(mutations: unknown[]) {
  const update = vi.fn(async () => ({}));
  return {
    update,
    tx: {
      $queryRaw: vi.fn(async () => []),
      swelloOperation: {
        findUnique: vi.fn(async () => ({ ...op, scheduledPost: post, accountMapping: mapping })),
        findMany: vi.fn(async () => mutations),
      },
      scheduledPost: { findUnique: vi.fn(async () => post) },
      campaign: { findUnique: vi.fn(async () => ({ id: "c", userId: "u" })) },
      postTarget: { findMany: vi.fn(async () => [target]), update },
      swelloAccountMapping: { findUnique: vi.fn(async () => mapping) },
      platformPost: {
        findMany: vi.fn(async () => [native]),
        findUnique: vi.fn(async ({ where }: { where: { id?: string } }) => (where.id ? native : null)),
        update,
      },
    } as never,
  };
}
beforeEach(() => {
  stamp.value = {
    source: { userId: "u", campaignId: "c", scheduledPostId: "p", targets: [{ accountMappingId: "m", platform: "INSTAGRAM", remoteAccountId: 1, connectedAccountId: "a", targetId: "t" }] },
    operationIds: ["s1"],
    operationHashes: { s1: op.requestHash },
  };
});

it("links a posted post with no edits (fixture sanity)", async () => {
  const { tx: t, update } = tx([]);
  expect(await linkSwelloPlatformPostInTx(t, "s1", 3)).toBe(true);
  expect(update).toHaveBeenCalledTimes(2);
});
it.each(["RECEIPT_CONFIRMED", "REFUSED"])("links a post whose edit of this schedule settled %s", async state => {
  const { tx: t, update } = tx([edit(state)]);
  expect(await linkSwelloPlatformPostInTx(t, "s1", 3)).toBe(true);
  expect(update).toHaveBeenCalledTimes(2);
});
it.each([
  ["on the wire", edit("RECEIPT_PENDING")],
  ["parked for a resend", edit("REFUSED", { refusalCode: "RATE_LIMITED", leaseExpiresAt: new Date() })],
  ["of another schedule", edit("RECEIPT_CONFIRMED", { requestBody: { scheduleOperationId: "s0", patch: {} }, requestHash: hash({ scheduleOperationId: "s0", patch: {} }) })],
  ["tampered", edit("RECEIPT_CONFIRMED", { requestHash: "tampered" })],
  ["a cancel Swello confirmed", { action: "CANCEL", state: "CANCEL_CONFIRMED", requestBody: { scheduleOperationId: "s1" }, requestHash: "x" }],
])("refuses while an edit is %s", async (_label, row) => {
  const { tx: t, update } = tx([row]);
  expect(await linkSwelloPlatformPostInTx(t, "s1", 3)).toBe(false);
  expect(update).not.toHaveBeenCalled();
});
