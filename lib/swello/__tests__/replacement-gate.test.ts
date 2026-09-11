/**
 * lib/swello/__tests__/replacement-gate.test.ts
 *
 * ⛳ THE DOUBLE-POST TEST. One post, one creator, one video, two callers.
 *
 * `authorizeSwelloPostReplacement` opens a transaction ONLY to snapshot the
 * group, CLOSES it, performs N provider GETs with NO LOCK HELD, and then
 * decides. Before this commit its decision was a plain return value —
 * `{status:'AUTHORIZED'}` — bound to nothing, expiring never, recorded nowhere.
 * So TWO callers racing through that unlocked gap BOTH received an
 * authorization, each minted a replacement, and the creator's video went out
 * TWICE.
 *
 * The cases below are written against that exact interleaving: both callers
 * snapshot, both read back from the provider, and only then does either write.
 * Against the pre-fix file every one of them reports two authorizations.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
const swelloSwitch = vi.hoisted(() => ({ enabled: true }));
// ⛳ MOVED TO THE NEW RULING (2026-09-11): the Swello gate is
// `SiteSettings.swelloEnabled`, one admin kill switch, not the five
// `SWELLO_*_ENABLED` env flags this file used to stub. Owner: *"have a kill
// switch on admin dashboard not set as an env"*. Every assertion below is the
// one it always made; only the lever it pulls has changed.
vi.mock("@/lib/site-settings", () => ({ getSwelloEnabled: vi.fn(async () => swelloSwitch.enabled) }));

import { createHash } from "node:crypto";
import { ReplacementJournal, type JournalRow } from "./replacement-journal";

const store = vi.hoisted(() => ({ journal: null as unknown, tx: null as unknown }));
vi.mock("@/lib/prisma", () => ({
  prisma: {
    $transaction: (fn: (tx: unknown) => Promise<unknown>) =>
      (store.journal as ReplacementJournal).transaction(fn, store.tx as Record<string, unknown>),
    swelloOperation: {
      findUnique: async ({ where }: { where: Record<string, unknown> }) =>
        (store.journal as ReplacementJournal).rows.find(row => row.id === where.id) ?? null,
    },
  },
}));

import { canonicalSwelloRequest, prepareSwelloOperationInTx } from "../operation-journal";
import { authorizeSwelloPostReplacement } from "../remote-cancellation";

const hash = (value: unknown) => createHash("sha256").update(canonicalSwelloRequest(value)).digest("hex");
const USER = "creator", CAMPAIGN = "camp", POST = "post";
const SCHEDULED_AT = "2026-09-20T10:00:00.000Z";
const ACCOUNTS = [
  { mappingId: "m1", targetId: "t1", connectedAccountId: "ca1", remoteAccountId: 287, platform: "INSTAGRAM", contentId: 9001, remotePostId: "instagram_9001" },
  { mappingId: "m2", targetId: "t2", connectedAccountId: "ca2", remoteAccountId: 288, platform: "TIKTOK", contentId: 9002, remotePostId: "tiktok_9002" },
];

const source = {
  kind: "ripple-swello-source-v2", video: { id: "video" },
  userId: USER, scheduledPostId: POST, campaignId: CAMPAIGN,
  caption: "original caption", scheduledAt: SCHEDULED_AT, description: "original caption", hashtags: null,
  targets: ACCOUNTS.map(account => ({
    targetId: account.targetId, accountMappingId: account.mappingId,
    connectedAccountId: account.connectedAccountId, remoteAccountId: account.remoteAccountId, platform: account.platform,
  })),
};
const scheduleBody = (account: typeof ACCOUNTS[number]) => ({ accounts: [account.remoteAccountId], caption: source.caption, scheduled_for: SCHEDULED_AT, video_url: "https://media.example.invalid/final.mp4" });
const issuedAt = new Date("2026-09-19T10:00:00.000Z");
const stamp = {
  kind: "ripple-swello-authorized-v1", groupId: "0c2f2da8-9a95-4a1a-9a9c-2b6a1c2f8d31", revision: 1,
  source, sourceHash: hash(source), expectedOperationCount: 2,
  operationIds: ACCOUNTS.map(account => `op-${account.mappingId}`),
  operationHashes: Object.fromEntries(ACCOUNTS.map(account => [`op-${account.mappingId}`, hash(scheduleBody(account))])),
  media: { issuedAt: issuedAt.toISOString(), expiresAt: new Date(+issuedAt + 3_600_000).toISOString(), sourceHash: hash(source.video) },
  credit: { accountId: "credit", required: 1, charged: 1, refunded: 0 },
};

const cancelBody = (account: typeof ACCOUNTS[number]) => ({
  scheduleOperationId: `op-${account.mappingId}`, remoteContentId: account.contentId,
  remotePostId: account.remotePostId, platform: account.platform.toLowerCase(),
});
function seedRows(): JournalRow[] {
  return ACCOUNTS.flatMap(account => [
    {
      id: `op-${account.mappingId}`, scheduledPostId: POST, accountMappingId: account.mappingId,
      action: "SCHEDULE", revision: 1, state: "RECEIPT_CONFIRMED", version: 3,
      requestBody: scheduleBody(account), requestHash: hash(scheduleBody(account)), authorizationSnapshot: stamp,
      remoteAccountId: account.remoteAccountId, remoteContentId: account.contentId, remotePostId: account.remotePostId,
      remoteScheduledFor: null, remoteStatus: null, remoteUrl: null, remotePostedAt: null, remoteObservedAt: null,
      firstAttemptAt: issuedAt, attemptToken: `token-${account.mappingId}`, leaseExpiresAt: null,
      receiptObservedAt: issuedAt, receiptConfirmedAt: issuedAt, refusalCode: null,
      clientReference: `ripple-${account.mappingId}`, idempotencyKey: `key-${account.mappingId}`,
    },
    {
      id: `cancel-${account.mappingId}`, scheduledPostId: POST, accountMappingId: account.mappingId,
      action: "CANCEL", revision: 1, state: "CANCEL_CONFIRMED", version: 2,
      requestBody: cancelBody(account), requestHash: hash(cancelBody(account)), authorizationSnapshot: null,
      remoteAccountId: account.remoteAccountId, remoteContentId: account.contentId, remotePostId: account.remotePostId,
      remoteScheduledFor: null, remoteStatus: null, remoteUrl: null, remotePostedAt: null, remoteObservedAt: null,
      firstAttemptAt: issuedAt, attemptToken: `cancel-token-${account.mappingId}`, leaseExpiresAt: null,
      receiptObservedAt: issuedAt, receiptConfirmedAt: issuedAt, refusalCode: null,
      clientReference: `ripple-cancel-${account.mappingId}`, idempotencyKey: `cancel-key-${account.mappingId}`,
    },
  ]) as JournalRow[];
}

const mappingRow = (account: typeof ACCOUNTS[number]) => ({
  id: account.mappingId, creatorMappingId: "cm", remoteAccountId: account.remoteAccountId,
  platform: account.platform, connectedAccountId: account.connectedAccountId, schedulable: true,
  creatorMapping: {
    id: "cm", creatorUserId: USER, campaignId: CAMPAIGN, revokedAt: null,
    campaign: { id: CAMPAIGN, userId: USER, archivedAt: null, fulfilment: "BOOSTED" },
    creator: { role: "CREATOR", isCreatorEnabled: false },
  },
  connectedAccount: {
    id: account.connectedAccountId, userId: USER, campaignId: CAMPAIGN, platform: account.platform,
    provider: "PARTNER", providerAccountId: String(account.remoteAccountId),
    platformUserId: `partner:swello:${account.remoteAccountId}`, accessToken: "", disconnectedAt: null,
  },
});

let post: Record<string, unknown>;
function tables() {
  return {
    scheduledPost: {
      findUnique: async () => ({ ...post }),
      findUniqueOrThrow: async () => ({ ...post }),
    },
    campaign: { findUnique: async () => ({ id: CAMPAIGN, userId: USER, defaultHashtags: "" }) },
    postTarget: {
      findMany: async () => ACCOUNTS.map(account => ({
        id: account.targetId, scheduledPostId: POST, connectedAccountId: account.connectedAccountId,
        status: "CANCELLED", publishedAt: null, providerPostId: null, platformPostId: null,
      })),
    },
    swelloAccountMapping: {
      findUnique: async ({ where }: { where: { id: string } }) => {
        const account = ACCOUNTS.find(candidate => candidate.mappingId === where.id);
        return account ? mappingRow(account) : null;
      },
    },
  };
}

/** The documented all-status posts feed, with every sibling reading back as
 * cancelled — i.e. the ONE state in which a replacement may be authorized. */
const feed = (status: string) => new Response(JSON.stringify({
  data: {
    object: "list", total: ACCOUNTS.length, has_more: false, next_cursor: null, metrics_as_of: null,
    posts: ACCOUNTS.map(account => ({
      object: "post", id: account.remotePostId, platform: account.platform.toLowerCase(), account: "fixture",
      account_id: account.remoteAccountId, content_id: account.contentId, url: null, posted_at: null, status, stats: null,
    })),
  },
}), { status: 200, headers: { "Content-Type": "application/json" } });

let journal: ReplacementJournal;
let onRead: (() => void) | null;
const fetcher = vi.fn<() => Promise<Response>>();
const authorize = () => authorizeSwelloPostReplacement({ userId: USER, scheduledPostId: POST }, { fetch: fetcher as unknown as typeof fetch });

beforeEach(() => {
  swelloSwitch.enabled = true;
  vi.stubEnv("SWELLO_API_KEY", "sw_live_fixture");
  post = { id: POST, userId: USER, campaignId: CAMPAIGN, publishTransport: "SWELLO", publishJobId: null, publishHandoff: null, status: "CANCELLED", description: source.description, hashtags: null, scheduledAt: new Date(SCHEDULED_AT), videoId: "video" };
  journal = new ReplacementJournal(seedRows());
  store.journal = journal;
  store.tx = tables();
  onRead = null;
  fetcher.mockReset().mockImplementation(async () => { onRead?.(); return feed("cancelled"); });
});

const grants = () => journal.rows.filter(row => row.action === "REPLACE");

describe("the fixture is a group a replacement could legitimately be authorized for", () => {
  it("authorizes once when every sibling reads back cancelled", async () => {
    const result = await authorize();
    expect(result.status).toBe("AUTHORIZED");
    expect(result).toMatchObject({ confirmed: ACCOUNTS.map(account => account.remotePostId) });
  });
  it("still refuses when a sibling is not confirmed cancelled, and writes nothing", async () => {
    fetcher.mockImplementation(async () => feed("scheduled"));
    expect(await authorize()).toMatchObject({ status: "REFUSED", reason: "CANCELLATION_NOT_CONFIRMED" });
    expect(grants()).toHaveLength(0);
  });
});

describe("⛳ two concurrent replacements on the same post", () => {
  /**
   * ⛳ THIS IS THE CASE THE LANE EXISTS FOR.
   *
   * Both callers pass the snapshot transaction, both are inside the provider
   * readback with NO lock held, and only then does either try to write. Exactly
   * one may come out authorized. Against the pre-fix file BOTH do — that is the
   * double-post, and it is what this assertion catches.
   */
  it("produces AT MOST ONE authorization", async () => {
    const results = await Promise.all([authorize(), authorize()]);
    expect(results.filter(result => result.status === "AUTHORIZED")).toHaveLength(1);
    expect(results.filter(result => result.status === "REFUSED")).toHaveLength(1);
    expect(results.find(result => result.status === "REFUSED")).toMatchObject({ reason: "ALREADY_AUTHORIZED" });
  });

  it("leaves exactly one grant per sibling on the journal, and no half-written set", async () => {
    await Promise.all([authorize(), authorize()]);
    expect(grants()).toHaveLength(ACCOUNTS.length);
    expect(new Set(grants().map(row => row.accountMappingId))).toEqual(new Set(ACCOUNTS.map(account => account.mappingId)));
    expect(grants().every(row => row.state === "REPLACE_AUTHORIZED")).toBe(true);
  });

  it("refuses a SECOND authorization taken after the first, not just a racing one", async () => {
    expect((await authorize()).status).toBe("AUTHORIZED");
    expect(await authorize()).toMatchObject({ status: "REFUSED", reason: "ALREADY_AUTHORIZED" });
    expect(grants()).toHaveLength(ACCOUNTS.length);
  });

  it("holds even when the second caller starts before the first has written", async () => {
    // Three callers, all of them past the readback before any of them writes.
    const results = await Promise.all([authorize(), authorize(), authorize()]);
    expect(results.filter(result => result.status === "AUTHORIZED")).toHaveLength(1);
  });
});

describe("the authorization is bound to the state it verified", () => {
  it("REFUSES when the journal moved while the provider was being read", async () => {
    // A sibling gains one more observation between the snapshot and the write.
    // Nothing about the post changed for the naked eye — and pre-fix nothing
    // checked, so the stale readbacks authorized a replacement anyway.
    onRead = () => {
      const row = journal.rows.find(candidate => candidate.id === "op-m1");
      if (row) { row.version += 1; onRead = null; }
    };
    expect(await authorize()).toMatchObject({ status: "REFUSED", reason: "STATE_MOVED" });
    expect(grants()).toHaveLength(0);
  });

  it("REFUSES when a sibling's remote identity moved under it", async () => {
    onRead = () => {
      const row = journal.rows.find(candidate => candidate.id === "cancel-m2");
      if (row) { row.state = "CANCEL_UNKNOWN"; onRead = null; }
    };
    expect(await authorize()).toMatchObject({ status: "REFUSED", reason: "STATE_MOVED" });
    expect(grants()).toHaveLength(0);
  });
});

describe("the grant expires", () => {
  it("stamps an expiry in the future, and it is the protocol's TTL", async () => {
    const before = Date.now();
    const result = await authorize();
    expect(result.status).toBe("AUTHORIZED");
    const expiresAt = (result as { grant: { expiresAt: Date } }).grant.expiresAt;
    expect(expiresAt.getTime()).toBeGreaterThan(before);
    expect(expiresAt.getTime()).toBeLessThanOrEqual(Date.now() + 5 * 60 * 1000);
    expect(grants().every(row => (row.leaseExpiresAt as Date).getTime() === expiresAt.getTime())).toBe(true);
  });

  it("lets a FRESH authorization supersede a grant that expired unused", async () => {
    expect((await authorize()).status).toBe("AUTHORIZED");
    for (const row of grants()) row.leaseExpiresAt = new Date(Date.now() - 1);
    const second = await authorize();
    expect(second.status).toBe("AUTHORIZED");
    // The dead grant is not overwritten: the new one takes the next grant
    // revision, so the journal keeps the whole history.
    expect(grants()).toHaveLength(2 * ACCOUNTS.length);
    expect((second as { grant: { revision: number } }).grant.revision).toBe(2);
  });

  it("never supersedes a grant that was already SPENT, expired or not", async () => {
    expect((await authorize()).status).toBe("AUTHORIZED");
    for (const row of grants()) { row.state = "REPLACE_CONSUMED"; row.leaseExpiresAt = new Date(Date.now() - 1); }
    expect(await authorize()).toMatchObject({ status: "REFUSED", reason: "ALREADY_AUTHORIZED" });
    expect(grants()).toHaveLength(ACCOUNTS.length);
  });
});

describe("a post the publishing pipeline already took", () => {
  it.each(["PUBLISHING", "PUBLISHED", "PARTIALLY_PUBLISHED"])(
    "refuses a %s post before any provider read", async status => {
      post.status = status;
      await expect(authorize()).rejects.toMatchObject({ reason: "POST_PUBLISHED" });
      expect(fetcher).not.toHaveBeenCalled();
      expect(grants()).toHaveLength(0);
    });
});

describe("⛳ the grant mints AT MOST ONE replacement", () => {
  /**
   * The other half of the double-post. Even with one authorization on the
   * journal, two minters could each turn it into a new remote publication
   * unless the grant is SPENT atomically. `prepareSwelloOperationInTx` is the
   * one door a replacement SCHEDULE can come through, so the compare-and-set
   * lives there — not in each caller.
   *
   * ⚠️ Against the pre-fix file BOTH mints are refused (`OPERATION_PENDING`,
   * the permanent "a confirmed schedule blocks another schedule" rule), so
   * this case fails there too — for the opposite reason. The rule it replaces
   * is preserved exactly: with NO grant, minting is still refused.
   */
  const mint = (revision: number) => journal.transaction(tx => prepareSwelloOperationInTx(tx as never, {
    userId: USER, scheduledPostId: POST, accountMappingId: "m1",
    action: "SCHEDULE", revision,
    requestBody: { accounts: [287], caption: "replacement caption", scheduled_for: "2026-09-21T10:00:00.000Z", video_url: "https://media.example.invalid/replacement.mp4" },
  }), tables());
  const schedules = () => journal.rows.filter(row => row.action === "SCHEDULE" && row.accountMappingId === "m1");

  it("mints the replacement once, and refuses the second minter", async () => {
    expect((await authorize()).status).toBe("AUTHORIZED");
    const outcomes = await Promise.allSettled([mint(2), mint(3)]);
    expect(outcomes.filter(outcome => outcome.status === "fulfilled")).toHaveLength(1);
    // THE INVARIANT: one original schedule, one replacement. Never two.
    expect(schedules()).toHaveLength(2);
    expect(journal.rows.filter(row => row.action === "REPLACE" && row.accountMappingId === "m1")[0].state).toBe("REPLACE_CONSUMED");
  });

  it("refuses a LATER minter by name once the replacement itself settles", async () => {
    // With the first replacement still INTENT the pre-existing one-operation-
    // at-a-time rule refuses the next minter first. Let it settle, and the
    // refusal that remains is the grant's own: the authorization is SPENT.
    expect((await authorize()).status).toBe("AUTHORIZED");
    await mint(2);
    for (const row of schedules()) row.state = "RECEIPT_CONFIRMED";
    await expect(mint(3)).rejects.toMatchObject({ reason: "REPLACEMENT_CONSUMED" });
    expect(schedules()).toHaveLength(2);
  });

  it("refuses every mint when there is NO grant — the old permanent refusal, kept", async () => {
    await expect(mint(2)).rejects.toMatchObject({ reason: "REPLACEMENT_NOT_AUTHORIZED" });
    expect(schedules()).toHaveLength(1);
  });

  it("refuses an EXPIRED grant rather than silently honouring it", async () => {
    expect((await authorize()).status).toBe("AUTHORIZED");
    for (const row of grants()) row.leaseExpiresAt = new Date(Date.now() - 1);
    await expect(mint(2)).rejects.toMatchObject({ reason: "REPLACEMENT_EXPIRED" });
    expect(schedules()).toHaveLength(1);
  });

  it("refuses when the journal moved after the grant was issued", async () => {
    expect((await authorize()).status).toBe("AUTHORIZED");
    journal.rows.find(row => row.id === "cancel-m2")!.version += 1;
    await expect(mint(2)).rejects.toMatchObject({ reason: "REPLACEMENT_STATE_MOVED" });
    expect(schedules()).toHaveLength(1);
  });

  it("never lets a grant rewrite the ORIGINAL schedule's immutable slot", async () => {
    // Revision 1 is the paid schedule's own row. The immutable-body replay
    // guard reaches it before the grant is even consulted, which is the right
    // order: a replacement is a NEW operation, never an edit of the old one.
    expect((await authorize()).status).toBe("AUTHORIZED");
    await expect(mint(1)).rejects.toMatchObject({ reason: "PAYLOAD_CHANGED" });
    expect(schedules()).toHaveLength(1);
    expect(grants().every(row => row.state === "REPLACE_AUTHORIZED")).toBe(true);
  });
});
