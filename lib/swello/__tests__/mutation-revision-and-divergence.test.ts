/**
 * lib/swello/__tests__/mutation-revision-and-divergence.test.ts
 *
 * Two bugs of the same shape: the mutation protocol knew a state existed but had
 * no way to leave it.
 *
 *  1. THE BRICK. `applySwelloPostMutation` deliberately mints NO operation for
 *     an account with nothing to change (`NO_CHANGE`, remote-cancellation.ts:405
 *     before this commit). `mutationRevision` then took the highest revision PER
 *     ACCOUNT and refused `MUTATION_STALE` unless every account agreed — so the
 *     very first successful edit that touched only one of two accounts left them
 *     at revisions 1 and 0 and every later edit of that post was refused
 *     FOREVER, with no path out.
 *
 *  2. THE TORN POST. When a revision finished with one sibling CONFIRMED and one
 *     CONTRADICTED, local state correctly did not move — and nothing else
 *     happened. The post carried a different caption on each account at the
 *     provider, permanently, with no journal marker and no creator-visible
 *     signal.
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

const store = vi.hoisted(() => ({ journal: null as unknown, tx: null as unknown, byId: null as unknown }));
vi.mock("@/lib/prisma", () => ({
  prisma: {
    $transaction: (fn: (tx: unknown) => Promise<unknown>) =>
      (store.journal as ReplacementJournal).transaction(fn, store.tx as Record<string, unknown>),
    swelloOperation: {
      findUnique: async ({ where }: { where: Record<string, unknown> }) => {
        const row = (store.journal as ReplacementJournal).rows.find(candidate => candidate.id === where.id);
        return row ? { ...row } : null;
      },
      updateMany: async ({ where, data }: { where: Record<string, unknown>; data: Record<string, unknown> }) => {
        const journal = store.journal as ReplacementJournal;
        const rows = journal.rows.filter(row => Object.entries(where).every(([key, value]) => row[key] === value));
        for (const row of rows) {
          for (const [key, value] of Object.entries(data)) {
            if (value && typeof value === "object" && "increment" in (value as Record<string, unknown>)) row[key] = (row[key] as number) + (value as { increment: number }).increment;
            else row[key] = value;
          }
        }
        return { count: rows.length };
      },
    },
  },
}));

import { canonicalSwelloRequest } from "../operation-journal";
import { applySwelloPostMutation } from "../remote-cancellation";
import { buildFinalCaption } from "@/lib/posts/final-caption";

const hash = (value: unknown) => createHash("sha256").update(canonicalSwelloRequest(value)).digest("hex");
const USER = "creator", CAMPAIGN = "camp", POST = "post";
const SCHEDULED_AT = "2026-09-20T10:00:00.000Z";
const ORIGINAL = "original caption";
const EDITED = "edited caption";
const ACCOUNTS = [
  { mappingId: "m1", targetId: "t1", connectedAccountId: "ca1", remoteAccountId: 287, platform: "INSTAGRAM", contentId: 9001, remotePostId: "instagram_9001" },
  { mappingId: "m2", targetId: "t2", connectedAccountId: "ca2", remoteAccountId: 288, platform: "TIKTOK", contentId: 9002, remotePostId: "tiktok_9002" },
];
const caption = (description: string) => buildFinalCaption(description, null, "");

const source = {
  kind: "ripple-swello-source-v2", video: { id: "video" },
  userId: USER, scheduledPostId: POST, campaignId: CAMPAIGN,
  caption: caption(ORIGINAL), scheduledAt: SCHEDULED_AT, description: ORIGINAL, hashtags: null,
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

const scheduleRow = (account: typeof ACCOUNTS[number]): JournalRow => ({
  id: `op-${account.mappingId}`, scheduledPostId: POST, accountMappingId: account.mappingId,
  action: "SCHEDULE", revision: 1, state: "RECEIPT_CONFIRMED", version: 3,
  requestBody: scheduleBody(account), requestHash: hash(scheduleBody(account)), authorizationSnapshot: stamp,
  remoteAccountId: account.remoteAccountId, remoteContentId: account.contentId, remotePostId: account.remotePostId,
  remoteScheduledFor: null, remoteStatus: null, remoteUrl: null, remotePostedAt: null, remoteObservedAt: null,
  firstAttemptAt: issuedAt, attemptToken: `token-${account.mappingId}`, leaseExpiresAt: null,
  receiptObservedAt: issuedAt, receiptConfirmedAt: issuedAt, refusalCode: null,
  clientReference: `ripple-${account.mappingId}`, idempotencyKey: `key-${account.mappingId}`,
});

/** A PATCH row exactly as the protocol writes one, so `confirmedRemoteState`
 * can parse it back under its strict schema. */
const patchRow = (account: typeof ACCOUNTS[number], revision: number, state: string, description: string): JournalRow => {
  const body = {
    kind: "ripple-swello-patch-v1", scheduleOperationId: `op-${account.mappingId}`,
    remoteContentId: account.contentId, remotePostId: account.remotePostId,
    platform: account.platform.toLowerCase(),
    patch: { caption: caption(description) },
    previous: { caption: source.caption, scheduled_for: SCHEDULED_AT },
    local: { description, hashtags: null, scheduledAt: SCHEDULED_AT },
  };
  return {
    id: `patch-${account.mappingId}-${revision}`, scheduledPostId: POST, accountMappingId: account.mappingId,
    action: "PATCH", revision, state, version: 4,
    requestBody: body, requestHash: hash(body), authorizationSnapshot: null,
    remoteAccountId: account.remoteAccountId, remoteContentId: account.contentId, remotePostId: account.remotePostId,
    remoteScheduledFor: null, remoteStatus: null, remoteUrl: null, remotePostedAt: null, remoteObservedAt: null,
    firstAttemptAt: issuedAt, attemptToken: `patch-token-${account.mappingId}-${revision}`, leaseExpiresAt: null,
    receiptObservedAt: issuedAt, receiptConfirmedAt: state === "RECEIPT_CONFIRMED" ? issuedAt : null, refusalCode: null,
    clientReference: `ripple-patch-${account.mappingId}-${revision}`, idempotencyKey: `patch-key-${account.mappingId}-${revision}`,
  };
};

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
const postUpdates: Array<Record<string, unknown>> = [];
function tables() {
  return {
    scheduledPost: {
      findUnique: async () => ({ ...post }),
      findUniqueOrThrow: async () => ({ ...post }),
      updateMany: async ({ data }: { data: Record<string, unknown> }) => { postUpdates.push(data); return { count: 1 }; },
      update: async () => ({ ...post }),
    },
    campaign: { findUnique: async () => ({ id: CAMPAIGN, userId: USER, defaultHashtags: "" }) },
    postEditAsset: { count: async () => 0 },
    editRequest: { findMany: async () => [] },
    postTarget: {
      findMany: async () => ACCOUNTS.map(account => ({
        id: account.targetId, scheduledPostId: POST, connectedAccountId: account.connectedAccountId,
        status: "SCHEDULED", publishedAt: null, providerPostId: null, platformPostId: null,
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

/** The documented all-status posts feed. `captions` decides, per remote post id,
 * what the readback claims the caption currently is. */
let captions: Record<string, string | undefined> = {};
const feed = () => new Response(JSON.stringify({
  data: {
    object: "list", total: ACCOUNTS.length, has_more: false, next_cursor: null, metrics_as_of: null,
    posts: ACCOUNTS.map(account => ({
      object: "post", id: account.remotePostId, platform: account.platform.toLowerCase(), account: "fixture",
      account_id: account.remoteAccountId, content_id: account.contentId, url: null, posted_at: null,
      status: "scheduled", stats: null,
      ...(captions[account.remotePostId] !== undefined ? { caption: captions[account.remotePostId] } : {}),
    })),
  },
}), { status: 200, headers: { "Content-Type": "application/json" } });

const fetcher = vi.fn<(url: string, init?: { method?: string }) => Promise<Response>>();
let journal: ReplacementJournal;

beforeEach(() => {
  swelloSwitch.enabled = true;
  vi.stubEnv("SWELLO_API_KEY", "sw_live_fixture");
  post = { id: POST, userId: USER, campaignId: CAMPAIGN, publishTransport: "SWELLO", publishJobId: null, publishHandoff: null, status: "SCHEDULED", description: ORIGINAL, hashtags: null, scheduledAt: new Date(SCHEDULED_AT), videoId: "video", plannedEditRequests: [] };
  postUpdates.length = 0;
  captions = {};
  store.tx = tables();
  fetcher.mockReset().mockImplementation(async (_url, init) =>
    init?.method === "PATCH"
      ? new Response(JSON.stringify({ ok: true }), { status: 200, headers: { "Content-Type": "application/json" } })
      : feed());
});
const apply = (description: string) => applySwelloPostMutation(
  { userId: USER, scheduledPostId: POST, next: { description } },
  { fetch: fetcher as unknown as typeof fetch },
);

describe("⛳ a NO_CHANGE skip must not brick the post's mutation protocol", () => {
  beforeEach(() => {
    // m1 already carries a CONFIRMED edit to EDITED; m2 has never been patched.
    // That is the exact state one successful single-account edit leaves behind.
    journal = new ReplacementJournal([...ACCOUNTS.map(scheduleRow), patchRow(ACCOUNTS[0], 1, "RECEIPT_CONFIRMED", EDITED)]);
    store.journal = journal;
  });

  it("mints the next GROUP revision for the account that still differs", async () => {
    const result = await apply(EDITED);
    expect(result.status).toBe("RESULTS");
    expect(result).toMatchObject({ revision: 2 });
    const minted = journal.rows.filter(row => row.action === "PATCH" && row.revision === 2);
    expect(minted).toHaveLength(1);
    expect(minted[0].accountMappingId).toBe("m2");
  });

  it("keeps m1 out of it entirely — a settled account is not re-patched", async () => {
    await apply(EDITED);
    expect(journal.rows.filter(row => row.action === "PATCH" && row.accountMappingId === "m1")).toHaveLength(1);
  });

  it("still refuses to build on an UNRESOLVED revision", async () => {
    // The rule the brick was hiding, and the one that actually matters: a
    // revision still in flight is RESUMED, never superseded.
    journal.rows.push(patchRow(ACCOUNTS[1], 2, "PATCH_UNKNOWN", EDITED));
    const result = await apply(EDITED);
    expect(result).toMatchObject({ revision: 2 });
    expect(journal.rows.filter(row => row.action === "PATCH" && row.revision === 3)).toHaveLength(0);
  });
});

describe("⛳ a revision that ends torn says so", () => {
  beforeEach(() => {
    journal = new ReplacementJournal(ACCOUNTS.map(scheduleRow));
    store.journal = journal;
  });

  it("moves local state when BOTH accounts confirm", async () => {
    captions = { [ACCOUNTS[0].remotePostId]: caption(EDITED), [ACCOUNTS[1].remotePostId]: caption(EDITED) };
    const result = await apply(EDITED);
    expect(result.status).toBe("RESULTS");
    expect((result as { results: Array<{ verdict: string | null }> }).results.every(outcome => outcome.verdict === "CONFIRMED")).toBe(true);
    expect(postUpdates).toHaveLength(1);
    expect(postUpdates[0]).toMatchObject({ description: EDITED });
  });

  it.each([
    { name: "the CONTRADICTED sibling settles LAST", contradicted: 1 },
    { name: "the CONTRADICTED sibling settles FIRST", contradicted: 0 },
  ])("reports and records the divergence when $name", async ({ contradicted }) => {
    // A readback showing the caption the post had BEFORE is proof the change did
    // not land; the other account's shows the new one. The post is now torn.
    captions = {
      [ACCOUNTS[contradicted].remotePostId]: source.caption,
      [ACCOUNTS[1 - contradicted].remotePostId]: caption(EDITED),
    };
    const result = await apply(EDITED);
    expect(result.status).toBe("RESULTS");
    const outcomes = (result as { results: Array<{ divergence: unknown }> }).results;
    const reported = outcomes.filter(outcome => outcome.divergence !== null);
    expect(reported).toHaveLength(1);
    expect(reported[0].divergence).toMatchObject({ revision: 1, confirmed: expect.any(Array), contradicted: expect.any(Array) });
    // Local state must NOT have moved: neither caption is the truth on both.
    expect(postUpdates).toHaveLength(0);
    // ...and the journal carries a durable marker on the confirmed side.
    const marked = journal.rows.filter(row => row.action === "PATCH" && row.refusalCode === "REVISION_DIVERGED");
    expect(marked).toHaveLength(1);
    expect(marked[0].state).toBe("RECEIPT_CONFIRMED");
    // The contradicted sibling keeps its OWN evidence, unoverwritten.
    expect(journal.rows.find(row => row.action === "PATCH" && row.state === "REFUSED")!.refusalCode).toBe("MUTATION_NOT_APPLIED");
  });

  it("leaves a path out: the next revision re-converges the accounts", async () => {
    captions = { [ACCOUNTS[0].remotePostId]: caption(EDITED), [ACCOUNTS[1].remotePostId]: source.caption };
    await apply(EDITED);
    // Revision 1 is terminal (one confirmed, one refused), so a fresh edit is
    // possible at all — and it targets only the account that is still behind.
    captions = {};
    const second = await apply(EDITED);
    expect(second).toMatchObject({ status: "RESULTS", revision: 2 });
    const minted = journal.rows.filter(row => row.action === "PATCH" && row.revision === 2);
    expect(minted).toHaveLength(1);
    expect(minted[0].accountMappingId).toBe(ACCOUNTS[1].mappingId);
  });
});
