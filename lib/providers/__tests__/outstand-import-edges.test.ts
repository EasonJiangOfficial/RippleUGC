/**
 * Outstand historical import — the EDGES the happy-path suite
 * (./outstand-import.test.ts) does not reach.
 *
 * Locked here, in rough order of what would hurt most in production:
 *   - ATTRIBUTION / TENANCY. The webhook carries only `import_id`, so the
 *     owning account is found by probing OUR accounts one at a time. A wrong
 *     match files another creator's back catalogue under this account, so:
 *     the scan must pick the account that actually owns the job, must reject a
 *     job whose id does not match the one asked for, must not abort on a
 *     transient failure part-way down the list, and must never probe a
 *     disconnected account.
 *   - IDEMPOTENCY BOUNDARIES. The "don't re-queue" window is a `<` comparison
 *     against a parsed timestamp: 24h exactly, an unparseable stamp and a
 *     shouty `QUEUED` status are all the cases that decide whether a repeat
 *     connect spends another full crawl.
 *   - PATH SAFETY. Both the account id and the import id are interpolated into
 *     a URL. Neither is ours — one arrives in a webhook.
 *   - The `import_id` type check, which is the only validation between an
 *     unauthenticated-shaped payload and a fan-out of API calls.
 *
 * Same idiom as the sibling suite: axios is mocked and routed BY URL, so the
 * real client, the real retry wrapper and the real `syncPosts` all run.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import type { ConnectedAccount } from "@prisma/client";

const mockAxiosGet = vi.fn();
const mockAxiosPost = vi.fn();
const mockPlatformPostUpsert = vi.fn();
const mockPlatformPostUpdateMany = vi.fn();
const mockConnectedAccountFindMany = vi.fn();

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
  appendViewSnapshot: vi.fn(),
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
  IMPORT_WINDOW_DAYS,
  IMPORT_MAX_POSTS,
  buildImportWindow,
  queueOutstandHistoryImport,
  requestOutstandHistoryImport,
  applyOutstandImportEvent,
} from "../outstand-import";
import { getApiBase, outstandHeaders } from "../outstand";

const ACCOUNT_1 = "sa_outstand_1";
const ACCOUNT_2 = "sa_outstand_2";
const ACCOUNT_3 = "sa_outstand_3";
const IMPORT_ID = "RP8Hd";
const NOW = new Date("2026-08-20T12:00:00.000Z");
const DAY_MS = 24 * 60 * 60 * 1000;

function makeAccount(over: Partial<ConnectedAccount> = {}): ConnectedAccount {
  return {
    id: "ca_1",
    userId: "u_1",
    campaignId: null,
    platform: "INSTAGRAM",
    platformUserId: "ig_1",
    username: "rippletest",
    provider: "OUTSTAND",
    providerAccountId: ACCOUNT_1,
    disconnectedAt: null,
    ...over,
  } as unknown as ConnectedAccount;
}

function axiosErr(status: number, data: unknown = { success: false }, headers: Record<string, string> = {}) {
  return Object.assign(new Error(`Request failed with status code ${status}`), {
    isAxiosError: true,
    response: { status, data, headers },
    config: {},
    toJSON: () => ({}),
  });
}

/** A published post in the feed, owned by `accountId`. */
function feedFor(accountId: string) {
  return {
    data: {
      posts: [
        {
          id: `post_${accountId}`,
          content: "a post from before the switch",
          socialAccounts: [
            {
              id: accountId,
              network: "instagram",
              status: "published",
              platformPostId: `ig_hist_${accountId}`,
              publishedAt: "2026-08-05T10:00:00Z",
            },
          ],
        },
      ],
    },
  };
}

/** Which social account id a URL / params pair is talking about. */
function accountOf(url: string, config?: { params?: { social_account_id?: string } }) {
  const m = /\/social-accounts\/([^/]+)/.exec(url);
  if (m) return decodeURIComponent(m[1]);
  return config?.params?.social_account_id ?? "";
}

beforeEach(() => {
  vi.clearAllMocks();
  process.env.OUTSTAND_API_KEY = "test-key";
  process.env.OUTSTAND_API_BASE = "https://api.outstand.test/v1";
  mockPlatformPostUpsert.mockResolvedValue({
    id: "pp_1",
    viewCount: 0,
    likeCount: 0,
    commentCount: 0,
  });
  mockPlatformPostUpdateMany.mockResolvedValue({ count: 1 });
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
  delete process.env.OUTSTAND_API_BASE;
});

// ─── Attribution: whose back catalogue is this? ──────────────────────────────

describe("resolveImportAccount (via applyOutstandImportEvent)", () => {
  const accounts = [
    makeAccount({ id: "ca_1", username: "one", providerAccountId: ACCOUNT_1 }),
    makeAccount({
      id: "ca_2",
      userId: "u_2",
      username: "two",
      providerAccountId: ACCOUNT_2,
    }),
    makeAccount({ id: "ca_3", username: "three", providerAccountId: ACCOUNT_3 }),
  ];

  it("files the import under the account that OWNS it, not the first scanned", async () => {
    mockConnectedAccountFindMany.mockResolvedValue(accounts);
    mockAxiosGet.mockImplementation(async (url: string, config?: any) => {
      const who = accountOf(url, config);
      if (/\/imports\/[^/]+$/.test(url)) {
        // Only the SECOND account owns this job; the others answer the
        // documented 404 for an unknown (account, import) pair.
        if (who !== ACCOUNT_2) throw axiosErr(404, { error: "Social account not found" });
        return { data: { data: { id: IMPORT_ID, socialAccountId: ACCOUNT_2 } } };
      }
      if (/\/analytics$/.test(url)) return { data: { data: { views: 900 } } };
      return feedFor(who);
    });

    const result = await applyOutstandImportEvent("import.completed", {
      import_id: IMPORT_ID,
      imported: 12,
    });

    expect(result).toEqual({ synced: 1 });
    // The row is written against ca_2 — the OWNER. Attributing it to ca_1
    // would file another creator's video (and its paid views) under the wrong
    // account.
    expect(
      mockPlatformPostUpsert.mock.calls[0][0].where.connectedAccountId_platformPostId,
    ).toEqual({ connectedAccountId: "ca_2", platformPostId: `ig_hist_${ACCOUNT_2}` });
  });

  it("rejects a job whose id is not the one asked for", async () => {
    mockConnectedAccountFindMany.mockResolvedValue(accounts);
    mockAxiosGet.mockImplementation(async (url: string, config?: any) => {
      if (/\/imports\/[^/]+$/.test(url)) {
        // A server that answers with the account's LATEST job instead of 404
        // would otherwise attribute this webhook to whoever is scanned first.
        return { data: { data: { id: "someone_elses_job", socialAccountId: accountOf(url, config) } } };
      }
      return feedFor(accountOf(url, config));
    });

    const result = await applyOutstandImportEvent("import.completed", {
      import_id: IMPORT_ID,
      imported: 12,
    });

    expect(result).toEqual({ synced: 0, unmatched: true });
    expect(mockPlatformPostUpsert).not.toHaveBeenCalled();
  });

  it("keeps scanning past an account whose lookup fails outright", async () => {
    mockConnectedAccountFindMany.mockResolvedValue(accounts);
    mockAxiosGet.mockImplementation(async (url: string, config?: any) => {
      const who = accountOf(url, config);
      if (/\/imports\/[^/]+$/.test(url)) {
        // A 500 is NOT retryable-to-null: it throws out of getOutstandImport.
        // The owner is further down the list, so the scan must survive it.
        if (who === ACCOUNT_1) throw axiosErr(500, { error: "Internal server error" });
        if (who !== ACCOUNT_2) throw axiosErr(404, {});
        return { data: { data: { id: IMPORT_ID } } };
      }
      if (/\/analytics$/.test(url)) return { data: { data: { views: 5 } } };
      return feedFor(who);
    });

    const result = await applyOutstandImportEvent("import.completed", {
      import_id: IMPORT_ID,
      imported: 3,
    });

    expect(result).toEqual({ synced: 1 });
    expect(console.warn).toHaveBeenCalledWith(
      expect.stringContaining("job lookup failed for account ca_1"),
      expect.anything(),
    );
  });

  it("never probes a disconnected or non-Outstand account, and caps the scan", async () => {
    mockConnectedAccountFindMany.mockResolvedValue([]);

    await applyOutstandImportEvent("import.completed", {
      import_id: IMPORT_ID,
      imported: 1,
    });

    const query = mockConnectedAccountFindMany.mock.calls[0][0];
    expect(query.where).toMatchObject({
      provider: "OUTSTAND",
      providerAccountId: { not: null },
      disconnectedAt: null,
    });
    // A ceiling, so one webhook can never become thousands of API calls.
    expect(query.take).toBeLessThanOrEqual(100);
    expect(query.take).toBeGreaterThan(0);
  });
});

// ─── The event payload is the only thing between a webhook and a fan-out ────

describe("applyOutstandImportEvent — payload validation", () => {
  beforeEach(() => {
    mockConnectedAccountFindMany.mockResolvedValue([makeAccount()]);
  });

  it.each([
    ["a number", 12345],
    ["null", null],
    ["an object", { id: "RP8Hd" }],
    ["whitespace only", "   "],
  ])("ignores an import_id that is %s — no account scan at all", async (_label, importId) => {
    const result = await applyOutstandImportEvent("import.completed", {
      import_id: importId,
      imported: 50,
    });

    expect(result).toEqual({ synced: 0, unmatched: true });
    expect(mockConnectedAccountFindMany).not.toHaveBeenCalled();
    expect(mockAxiosGet).not.toHaveBeenCalled();
  });

  it("trims a padded import_id rather than probing for a padded job id", async () => {
    mockAxiosGet.mockImplementation(async (url: string, config?: any) => {
      if (/\/imports\/[^/]+$/.test(url)) {
        const asked = decodeURIComponent(url.split("/").pop()!);
        // Answer only for the EXACT id — a padded probe finds nothing.
        if (asked !== IMPORT_ID) throw axiosErr(404, {});
        return { data: { data: { id: IMPORT_ID } } };
      }
      if (/\/analytics$/.test(url)) return { data: { data: { views: 11 } } };
      return feedFor(accountOf(url, config));
    });

    const result = await applyOutstandImportEvent("import.completed", {
      import_id: `  ${IMPORT_ID}\n`,
      imported: 2,
    });

    expect(result).toEqual({ synced: 1 });
  });

  it("spends nothing when the reported import count is negative", async () => {
    const result = await applyOutstandImportEvent("import.completed", {
      import_id: IMPORT_ID,
      imported: -5,
    });

    expect(result).toEqual({ synced: 0 });
    expect(mockConnectedAccountFindMany).not.toHaveBeenCalled();
  });
});

// ─── Path safety — neither id is ours ────────────────────────────────────────

describe("URL construction", () => {
  it("encodes a hostile providerAccountId instead of letting it walk the path", async () => {
    mockAxiosGet.mockResolvedValue({ data: { data: [] } });
    mockAxiosPost.mockResolvedValue({ data: { data: { id: "j", since: "a", until: "b" } } });

    await queueOutstandHistoryImport("../../admin/orgs", NOW);

    const listUrl = mockAxiosGet.mock.calls[0][0] as string;
    const postUrl = mockAxiosPost.mock.calls[0][0] as string;
    for (const url of [listUrl, postUrl]) {
      expect(url).toContain("%2F");
      expect(url).not.toContain("/../");
      expect(url.startsWith("https://api.outstand.test/v1/social-accounts/")).toBe(true);
    }
  });

  it("encodes a hostile import_id from the webhook", async () => {
    mockConnectedAccountFindMany.mockResolvedValue([makeAccount()]);
    mockAxiosGet.mockRejectedValue(axiosErr(404, {}));

    await applyOutstandImportEvent("import.completed", {
      import_id: "../../../v1/social-accounts",
      imported: 1,
    });

    const url = mockAxiosGet.mock.calls[0][0] as string;
    expect(url).toContain("%2F");
    expect(url).not.toContain("/../");
  });
});

// ─── Re-queue boundaries ─────────────────────────────────────────────────────

describe("queueOutstandHistoryImport — idempotency boundaries", () => {
  function listing(jobs: unknown[]) {
    mockAxiosGet.mockResolvedValue({ data: { success: true, data: jobs } });
    mockAxiosPost.mockResolvedValue({
      data: { data: { id: IMPORT_ID, since: "a", until: "b", limit: IMPORT_MAX_POSTS } },
    });
  }

  it("treats a SHOUTY status as active — statuses are compared case-insensitively", async () => {
    listing([{ id: "older", status: "QUEUED" }]);

    expect(await queueOutstandHistoryImport(ACCOUNT_1, NOW)).toEqual({
      queued: false,
      reason: "already-running",
    });
    expect(mockAxiosPost).not.toHaveBeenCalled();
  });

  it("re-queues at exactly 24h old, and not one millisecond before", async () => {
    // 24h - 1ms → still "recent", no crawl.
    listing([
      {
        id: "j",
        status: "completed",
        completedAt: new Date(NOW.getTime() - DAY_MS + 1).toISOString(),
      },
    ]);
    expect((await queueOutstandHistoryImport(ACCOUNT_1, NOW)).queued).toBe(false);
    expect(mockAxiosPost).not.toHaveBeenCalled();

    vi.clearAllMocks();

    // Exactly 24h → the window has passed, a fresh import is allowed.
    listing([
      {
        id: "j",
        status: "completed",
        completedAt: new Date(NOW.getTime() - DAY_MS).toISOString(),
      },
    ]);
    expect((await queueOutstandHistoryImport(ACCOUNT_1, NOW)).queued).toBe(true);
    expect(mockAxiosPost).toHaveBeenCalledTimes(1);
  });

  it("queues when the only prior job carries no usable timestamp", async () => {
    // Neither active nor datable — refusing here would strand the account with
    // no back catalogue forever.
    listing([{ id: "j", status: "completed", completedAt: "not-a-date", createdAt: null }]);

    expect((await queueOutstandHistoryImport(ACCOUNT_1, NOW)).queued).toBe(true);
  });

  it("falls back to createdAt when the job never reported a completedAt", async () => {
    listing([
      {
        id: "j",
        status: "completed",
        createdAt: new Date(NOW.getTime() - 60_000).toISOString(),
      },
    ]);

    expect(await queueOutstandHistoryImport(ACCOUNT_1, NOW)).toEqual({
      queued: false,
      reason: "recently-imported",
    });
  });

  it("survives a job list that is not a list", async () => {
    // Shape-tolerant on purpose: an envelope change must not strand connects.
    mockAxiosGet.mockResolvedValue({ data: { success: true, data: { id: "not-a-list" } } });
    mockAxiosPost.mockResolvedValue({ data: { data: { id: IMPORT_ID, since: "a", until: "b" } } });

    expect((await queueOutstandHistoryImport(ACCOUNT_1, NOW)).queued).toBe(true);
  });

  it("does NOT cry UNSCOPED when the queue response carries no job at all", async () => {
    mockAxiosGet.mockResolvedValue({ data: { data: [] } });
    mockAxiosPost.mockResolvedValue({ data: { success: true } });

    const result = await queueOutstandHistoryImport(ACCOUNT_1, NOW);

    expect(result.queued).toBe(true);
    expect(result.job).toBeNull();
    // No echo to check — silence here, or the real signal gets drowned out.
    expect(console.error).not.toHaveBeenCalled();
  });

  it("DOES retry a 429 — the one status that proves the crawl was not accepted", async () => {
    mockAxiosGet.mockResolvedValue({ data: { data: [] } });
    mockAxiosPost
      .mockRejectedValueOnce(axiosErr(429, { error: "Rate limited" }, { "retry-after": "0" }))
      .mockResolvedValueOnce({
        data: { data: { id: IMPORT_ID, since: "a", until: "b" } },
      });

    expect((await queueOutstandHistoryImport(ACCOUNT_1, NOW)).queued).toBe(true);
    expect(mockAxiosPost).toHaveBeenCalledTimes(2);
  });
});

// ─── Connect path ────────────────────────────────────────────────────────────

describe("requestOutstandHistoryImport", () => {
  it("is a no-op for an Outstand row that has no providerAccountId yet", async () => {
    const result = await requestOutstandHistoryImport(
      makeAccount({ providerAccountId: null }),
      NOW,
    );

    expect(result).toEqual({ queued: false });
    expect(mockAxiosGet).not.toHaveBeenCalled();
    expect(mockAxiosPost).not.toHaveBeenCalled();
  });
});

// ─── Window ──────────────────────────────────────────────────────────────────

describe("buildImportWindow", () => {
  it("is 30×24h across a DST changeover, not 30 wall-clock days", () => {
    // US DST ends 2026-11-01; a local-calendar subtraction would be an hour out.
    const now = new Date("2026-11-10T08:30:00.000Z");
    const { since, until } = buildImportWindow(now);

    expect(Date.parse(until) - Date.parse(since)).toBe(IMPORT_WINDOW_DAYS * DAY_MS);
    // Outstand documents ISO-8601 date-times; UTC, always.
    expect(since.endsWith("Z")).toBe(true);
    expect(until.endsWith("Z")).toBe(true);
  });
});

// ─── The helpers this feature made public ────────────────────────────────────

describe("getApiBase / outstandHeaders", () => {
  it("strips trailing slashes so the joined path never doubles up", () => {
    process.env.OUTSTAND_API_BASE = "https://api.outstand.test/v1///";
    expect(getApiBase()).toBe("https://api.outstand.test/v1");
  });

  it("falls back to the production base when unset", () => {
    delete process.env.OUTSTAND_API_BASE;
    expect(getApiBase()).toBe("https://api.outstand.so/v1");
  });

  it("throws rather than sending an Authorization header with no key", () => {
    delete process.env.OUTSTAND_API_KEY;
    expect(() => outstandHeaders()).toThrow();
  });
});
