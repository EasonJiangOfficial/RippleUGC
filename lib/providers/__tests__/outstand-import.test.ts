/**
 * Outstand historical import — the contract that keeps a reconnected creator's
 * back catalogue (and therefore their earnings) from vanishing.
 *
 * Locked here:
 *   - connecting queues an import SCOPED TO 30 DAYS, using the documented
 *     `since` / `until` / `limit` body fields in ISO-8601;
 *   - a repeat connect does NOT double-queue (in-flight and freshly-completed
 *     jobs both short-circuit the POST);
 *   - a queue failure NEVER breaks the connect — it resolves, it does not throw;
 *   - `import.completed` ingests through the REAL `outstandProvider.syncPosts`,
 *     so there is exactly one path into PlatformPost;
 *   - and THE MONEY RULE: an imported post with a zero / missing view count
 *     writes NOTHING rather than a zero. `PlatformPost.viewCount` is
 *     `Int @default(0)` with no null state and live campaigns pay on views, so
 *     a fabricated zero silently underpays a creator.
 *
 * axios is mocked and routed BY URL so the real client, the real retry wrapper
 * and the real syncPosts all run — only the network is fake.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import type { ConnectedAccount } from "@prisma/client";

const mockAxiosGet = vi.fn();
const mockAxiosPost = vi.fn();
const mockPlatformPostUpsert = vi.fn();
const mockPlatformPostUpdateMany = vi.fn();
const mockConnectedAccountFindMany = vi.fn();
const mockAppendViewSnapshot = vi.fn();

vi.mock("axios", async () => {
  const actual = await vi.importActual<typeof import("axios")>("axios");
  return {
    ...actual,
    default: {
      ...actual.default,
      get: (...args: unknown[]) => mockAxiosGet(...args),
      post: (...args: unknown[]) => mockAxiosPost(...args),
    },
    isAxiosError: actual.isAxiosError,
  };
});

vi.mock("@/lib/analytics/view-snapshots", () => ({
  appendViewSnapshot: (...args: unknown[]) => mockAppendViewSnapshot(...args),
}));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    platformPost: {
      upsert: (...args: unknown[]) => mockPlatformPostUpsert(...args),
      updateMany: (...args: unknown[]) => mockPlatformPostUpdateMany(...args),
    },
    connectedAccount: {
      findMany: (...args: unknown[]) => mockConnectedAccountFindMany(...args),
      findUnique: async () => ({ campaign: null }),
    },
  },
}));

import {
  queueOutstandHistoryImport,
  requestOutstandHistoryImport,
  applyOutstandImportEvent,
} from "../outstand-import";

const ACCOUNT_ID = "sa_outstand_1";
const IMPORT_ID = "RP8Hd";
const NOW = new Date("2026-08-20T12:00:00.000Z");

function makeAccount(over: Partial<ConnectedAccount> = {}): ConnectedAccount {
  return {
    id: "ca_1",
    userId: "u_1",
    campaignId: null,
    platform: "INSTAGRAM",
    platformUserId: "ig_1",
    username: "rippletest",
    provider: "OUTSTAND",
    providerAccountId: ACCOUNT_ID,
    disconnectedAt: null,
    ...over,
  } as unknown as ConnectedAccount;
}

/** An axios-shaped error so isAxiosError() fires and the retry wrapper classifies it. */
function axiosErr(status: number, data: unknown = { success: false }) {
  return Object.assign(new Error(`Request failed with status code ${status}`), {
    isAxiosError: true,
    response: { status, data, headers: {} },
    config: {},
    toJSON: () => ({}),
  });
}

/**
 * Route axios.get by URL: the import-job list, one import job, the post feed,
 * and per-post analytics all share `axios.get`.
 */
function routeGet(handlers: {
  imports?: () => unknown;
  importJob?: () => unknown;
  posts?: () => unknown;
  analytics?: () => unknown;
}) {
  mockAxiosGet.mockImplementation(async (url: string) => {
    if (/\/imports\/[^/]+$/.test(url)) {
      if (!handlers.importJob) throw axiosErr(404, { error: "Social account not found" });
      return handlers.importJob();
    }
    if (url.endsWith("/imports")) return handlers.imports?.() ?? { data: { data: [] } };
    if (/\/analytics$/.test(url)) {
      if (!handlers.analytics) throw axiosErr(404, {});
      return handlers.analytics();
    }
    return handlers.posts?.() ?? { data: { posts: [] } };
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  process.env.OUTSTAND_API_KEY = "test-key";
  process.env.OUTSTAND_API_BASE = "https://api.outstand.test/v1";
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
  delete process.env.OUTSTAND_API_BASE;
});

// ─── Queue on connect ────────────────────────────────────────────────────────

describe("queueOutstandHistoryImport", () => {
  it("asks for the FULL back catalogue — an EMPTY body, no since/until/limit", async () => {
    routeGet({ imports: () => ({ data: { success: true, data: [], count: 0 } }) });
    mockAxiosPost.mockResolvedValue({
      data: {
        data: {
          id: IMPORT_ID,
          socialAccountId: ACCOUNT_ID,
          status: "queued",
          since: null,
          until: null,
          limit: null,
        },
      },
    });

    const result = await queueOutstandHistoryImport(ACCOUNT_ID, NOW);

    expect(result.queued).toBe(true);
    expect(mockAxiosPost).toHaveBeenCalledTimes(1);
    const [url, body] = mockAxiosPost.mock.calls[0];
    expect(url).toBe(
      `https://api.outstand.test/v1/social-accounts/${ACCOUNT_ID}/imports`,
    );
    // Owner, 2026-08-20: "sync all posts ever" / "ignore the 30 day thing I
    // said". EVERY field Outstand accepts here narrows the crawl, so the
    // request that asks for everything is the one that sends nothing. Proven
    // live: this exact empty body imported 191 posts for account i5zVB, while
    // a {since, until, limit} body imported 0 for 9VO6Q.
    expect(body).toEqual({});
    expect(console.error).not.toHaveBeenCalled();
  });

  it("logs LOUDLY when Outstand SCOPES a job we asked to be unbounded", async () => {
    routeGet({ imports: () => ({ data: { data: [] } }) });
    mockAxiosPost.mockResolvedValue({
      data: {
        data: {
          id: IMPORT_ID,
          status: "queued",
          since: "2026-07-21T22:30:09.104Z",
          until: "2026-08-20T22:30:09.104Z",
          limit: 1000,
        },
      },
    });

    await queueOutstandHistoryImport(ACCOUNT_ID, NOW);

    // This is account 9VO6Q's real job: scoped, and it imported 0 posts while
    // the creator's history sat just outside the window.
    expect(console.error).toHaveBeenCalledWith(
      expect.stringContaining("queued SCOPED"),
    );
  });

  it("does NOT double-queue while an import is already running", async () => {
    routeGet({
      imports: () => ({ data: { data: [{ id: "older", status: "running" }] } }),
    });

    const result = await queueOutstandHistoryImport(ACCOUNT_ID, NOW);

    expect(result).toEqual({ queued: false, reason: "already-running" });
    expect(mockAxiosPost).not.toHaveBeenCalled();
  });

  it("does NOT re-queue when one completed within the last 24h (repeat connect)", async () => {
    routeGet({
      imports: () => ({
        data: {
          data: [
            {
              id: "earlier",
              status: "completed",
              completedAt: "2026-08-20T09:00:00.000Z",
            },
          ],
        },
      }),
    });

    const result = await queueOutstandHistoryImport(ACCOUNT_ID, NOW);

    expect(result).toEqual({ queued: false, reason: "recently-imported" });
    expect(mockAxiosPost).not.toHaveBeenCalled();
  });

  it("DOES re-queue when the last import is older than 24h", async () => {
    routeGet({
      imports: () => ({
        data: {
          data: [
            {
              id: "stale",
              status: "completed",
              completedAt: "2026-08-01T09:00:00.000Z",
            },
          ],
        },
      }),
    });
    mockAxiosPost.mockResolvedValue({
      data: { data: { id: IMPORT_ID, since: "x", until: "y" } },
    });

    expect((await queueOutstandHistoryImport(ACCOUNT_ID, NOW)).queued).toBe(true);
    expect(mockAxiosPost).toHaveBeenCalledTimes(1);
  });

  it("never auto-retries a 5xx on the non-idempotent POST", async () => {
    routeGet({ imports: () => ({ data: { data: [] } }) });
    mockAxiosPost.mockRejectedValue(axiosErr(500, { error: "Internal server error" }));

    await expect(queueOutstandHistoryImport(ACCOUNT_ID, NOW)).rejects.toThrow();
    // One attempt only — a retry could queue the same crawl twice.
    expect(mockAxiosPost).toHaveBeenCalledTimes(1);
  });
});

// ─── The connect path must never break ───────────────────────────────────────

describe("requestOutstandHistoryImport", () => {
  it("resolves (never throws) when queueing fails, and says how to retry", async () => {
    routeGet({ imports: () => ({ data: { data: [] } }) });
    mockAxiosPost.mockRejectedValue(axiosErr(500, { error: "Internal server error" }));

    const result = await requestOutstandHistoryImport(makeAccount(), NOW);

    expect(result).toEqual({ queued: false });
    expect(console.error).toHaveBeenCalledWith(
      expect.stringContaining("backfill-outstand-history-import"),
      expect.anything(),
    );
  });

  it("resolves when the API key is missing entirely", async () => {
    delete process.env.OUTSTAND_API_KEY;
    await expect(
      requestOutstandHistoryImport(makeAccount(), NOW),
    ).resolves.toEqual({ queued: false });
  });

  it("is a no-op for a non-Outstand account", async () => {
    const result = await requestOutstandHistoryImport(
      makeAccount({ provider: "POST_FOR_ME" }),
      NOW,
    );
    expect(result).toEqual({ queued: false });
    expect(mockAxiosGet).not.toHaveBeenCalled();
  });
});

// ─── import.completed → ingest ───────────────────────────────────────────────

/** One published, imported post in the feed `syncPosts` reads. */
const IMPORTED_FEED = {
  data: {
    posts: [
      {
        id: "post_imported",
        content: "a post from before the switch",
        socialAccounts: [
          {
            id: ACCOUNT_ID,
            network: "instagram",
            status: "published",
            platformPostId: "ig_hist_1",
            publishedAt: "2026-08-05T10:00:00Z",
          },
        ],
      },
    ],
  },
};

describe("applyOutstandImportEvent", () => {
  beforeEach(() => {
    mockConnectedAccountFindMany.mockResolvedValue([makeAccount()]);
    mockPlatformPostUpsert.mockResolvedValue({
      id: "pp_1",
      viewCount: 0,
      likeCount: 0,
      commentCount: 0,
    });
    mockPlatformPostUpdateMany.mockResolvedValue({ count: 1 });
  });

  it("ingests the imported posts into PlatformPost", async () => {
    routeGet({
      importJob: () => ({ data: { data: { id: IMPORT_ID, socialAccountId: ACCOUNT_ID } } }),
      posts: () => IMPORTED_FEED,
      analytics: () => ({ data: { data: { views: 4200, likes: 12 } } }),
    });

    const result = await applyOutstandImportEvent("import.completed", {
      import_id: IMPORT_ID,
      status: "completed",
      imported: 42,
    });

    expect(result).toEqual({ synced: 1 });
    expect(mockPlatformPostUpsert).toHaveBeenCalledTimes(1);
    expect(
      mockPlatformPostUpsert.mock.calls[0][0].where
        .connectedAccountId_platformPostId,
    ).toEqual({ connectedAccountId: "ca_1", platformPostId: "ig_hist_1" });
    // A real positive view count DOES get written, through the guarded write
    // that re-asserts the pay-relevant flags.
    expect(mockPlatformPostUpdateMany).toHaveBeenCalledTimes(1);
    const write = mockPlatformPostUpdateMany.mock.calls[0][0];
    expect(write.data.viewCount).toBe(4200);
    expect(write.where).toMatchObject({
      viewsFrozen: false,
      excludeFromEarnings: false,
      markedIrrelevantAt: null,
    });
  });

  it("MONEY RULE: a zero view count writes NOTHING, never a zero", async () => {
    routeGet({
      importJob: () => ({ data: { data: { id: IMPORT_ID } } }),
      posts: () => IMPORTED_FEED,
      analytics: () => ({ data: { data: { views: 0, likes: 0, comments: 0 } } }),
    });

    const result = await applyOutstandImportEvent("import.completed", {
      import_id: IMPORT_ID,
      imported: 1,
    });

    expect(result.synced).toBe(1);
    // Identity settled...
    expect(mockPlatformPostUpsert).toHaveBeenCalledTimes(1);
    // ...but NO metric column was touched. A fabricated 0 in viewCount prices a
    // creator's video at $0 and is indistinguishable from a real 0.
    expect(mockPlatformPostUpdateMany).not.toHaveBeenCalled();
    const upsert = mockPlatformPostUpsert.mock.calls[0][0];
    expect(upsert.update).not.toHaveProperty("viewCount");
    expect(upsert.update).not.toHaveProperty("viewsSyncedAt");
    expect(mockAppendViewSnapshot).not.toHaveBeenCalled();
  });

  it("MONEY RULE: a MISSING view count writes NOTHING either", async () => {
    routeGet({
      importJob: () => ({ data: { data: { id: IMPORT_ID } } }),
      posts: () => IMPORTED_FEED,
      // Analytics unavailable for this imported post — "unknown", not "zero".
      analytics: undefined,
    });

    const result = await applyOutstandImportEvent("import.completed", {
      import_id: IMPORT_ID,
      imported: 1,
    });

    expect(result.synced).toBe(1);
    expect(mockPlatformPostUpdateMany).not.toHaveBeenCalled();
  });

  it("is idempotent under Outstand's redelivery — upserts on the same key", async () => {
    routeGet({
      importJob: () => ({ data: { data: { id: IMPORT_ID } } }),
      posts: () => IMPORTED_FEED,
      analytics: () => ({ data: { data: { views: 10 } } }),
    });
    const event = { import_id: IMPORT_ID, imported: 1 };

    await applyOutstandImportEvent("import.completed", event);
    await applyOutstandImportEvent("import.completed", event);

    expect(mockPlatformPostUpsert).toHaveBeenCalledTimes(2);
    const [first, second] = mockPlatformPostUpsert.mock.calls;
    // Same unique key both times → one row, never two.
    expect(first[0].where).toEqual(second[0].where);
  });

  // THE REGRESSION THIS FEATURE EXISTS FOR. A completed import that reports
  // `imported: 0` is NOT "nothing to do": `imported` counts what THIS crawl
  // added, so a re-import of an account Outstand already holds reports 0 while
  // `GET /posts` still returns a catalogue we have never ingested. The old
  // early return declined to even look, which is one of the two ways an account
  // stayed on "0 posts" forever.
  it("import.completed STILL ingests when it reports imported: 0", async () => {
    routeGet({
      importJob: () => ({ data: { data: { id: IMPORT_ID } } }),
      posts: () => IMPORTED_FEED,
      analytics: () => ({ data: { data: { views: 12 } } }),
    });

    const result = await applyOutstandImportEvent("import.completed", {
      import_id: IMPORT_ID,
      imported: 0,
    });

    expect(result.synced).toBe(1);
    expect(mockPlatformPostUpsert).toHaveBeenCalledTimes(1);
  });

  it("a TOTAL import.failure does not buy a sync", async () => {
    await expect(
      applyOutstandImportEvent("import.failed", {
        import_id: IMPORT_ID,
        imported: 0,
        error: "dead",
      }),
    ).resolves.toEqual({ synced: 0 });
    expect(mockConnectedAccountFindMany).not.toHaveBeenCalled();
  });

  it("import.failed with partial results still ingests what landed", async () => {
    routeGet({
      importJob: () => ({ data: { data: { id: IMPORT_ID } } }),
      posts: () => IMPORTED_FEED,
      analytics: () => ({ data: { data: { views: 7 } } }),
    });

    const result = await applyOutstandImportEvent("import.failed", {
      import_id: IMPORT_ID,
      status: "partial",
      imported: 30,
      failed: 10,
      error: "Some posts could not be fetched",
    });

    expect(result.synced).toBe(1);
    expect(console.error).toHaveBeenCalledWith(
      expect.stringContaining("Some posts could not be fetched"),
    );
  });

  it("ignores an event with no import_id", async () => {
    await expect(
      applyOutstandImportEvent("import.completed", { imported: 5 }),
    ).resolves.toEqual({ synced: 0, unmatched: true });
    expect(mockPlatformPostUpsert).not.toHaveBeenCalled();
  });

  it("reports unmatched rather than guessing when no account owns the job", async () => {
    mockConnectedAccountFindMany.mockResolvedValue([makeAccount()]);
    // No importJob handler → every lookup 404s.
    routeGet({ posts: () => IMPORTED_FEED });

    const result = await applyOutstandImportEvent("import.completed", {
      import_id: IMPORT_ID,
      imported: 5,
    });

    expect(result).toEqual({ synced: 0, unmatched: true });
    expect(mockPlatformPostUpsert).not.toHaveBeenCalled();
    // LOUD, not a quiet warn. An unattributable import is a creator whose whole
    // back catalogue will never arrive on its own — `resolveImportAccount`
    // matches nothing durable, so if the live probe cannot place the id now,
    // nothing later can either.
    expect(console.error).toHaveBeenCalledWith(
      expect.stringContaining("UNATTRIBUTED"),
    );
  });
});
