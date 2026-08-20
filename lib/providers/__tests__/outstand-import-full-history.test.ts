/**
 * The FULL-history contract of the import leg — the parts of the 2026-08-20
 * change that lib/providers/__tests__/outstand-import.test.ts does not pin.
 *
 * Two properties, both invisible from the outside until a creator is missing
 * money:
 *
 *  1. THE INGEST IS UNBOUNDED. `applyOutstandImportEvent` calls the sync with
 *     `recentDays: null`. It shares that sync with the hourly refresh, which
 *     is bounded to 14 days — so if the option is ever dropped, the import
 *     leg keeps returning a perfectly healthy `synced: N`, and quietly ingests
 *     only the fortnight of a back catalogue that exists to be complete. The
 *     account this feature was built for (i5zVB) reaches back to 2026-01-08.
 *
 *  2. THE CEILING TRIPWIRE IS REAL. We send no `limit`, and Outstand documents
 *     `limit` as `0 < n <= 1000`. Whether an UNSET limit has a server-side
 *     ceiling could not be proven in production — the largest real account has
 *     191 posts — so `IMPORT_CEILING_WATERMARK` exists to turn a silently
 *     truncated catalogue into a log line. A tripwire nobody tests is a
 *     tripwire that has already been disconnected.
 *
 * Plus the ECHO CHECK's uncovered leg: Outstand narrowing the crawl by
 * `limit` ALONE, with `since`/`until` still null.
 *
 * axios is mocked and routed by URL, so the real client, the real import
 * resolver and the real syncOutstandPosts all run.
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
      get: (...a: unknown[]) => mockAxiosGet(...a),
      post: (...a: unknown[]) => mockAxiosPost(...a),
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
      upsert: (...a: unknown[]) => mockPlatformPostUpsert(...a),
      updateMany: (...a: unknown[]) => mockPlatformPostUpdateMany(...a),
    },
    connectedAccount: {
      findMany: (...a: unknown[]) => mockConnectedAccountFindMany(...a),
      findUnique: async () => ({ campaign: null }),
    },
  },
}));

import {
  applyOutstandImportEvent,
  queueOutstandHistoryImport,
  IMPORT_CEILING_WATERMARK,
} from "../outstand-import";

const ACCOUNT_ID = "sa_outstand_1";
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
    providerAccountId: ACCOUNT_ID,
    disconnectedAt: null,
    ...over,
  } as unknown as ConnectedAccount;
}

function axiosErr(status: number, data: unknown = { success: false }) {
  return Object.assign(new Error(`Request failed with status code ${status}`), {
    isAxiosError: true,
    response: { status, data, headers: {} },
    config: {},
    toJSON: () => ({}),
  });
}

function publishedPost(id: string, platformPostId: string, publishedAt: Date) {
  return {
    id,
    content: `caption ${id}`,
    socialAccounts: [
      {
        id: ACCOUNT_ID,
        network: "instagram",
        status: "published",
        platformPostId,
        publishedAt: publishedAt.toISOString(),
      },
    ],
  };
}

/** Route the import-job read, the post feed and per-post analytics. */
function routeGet(posts: unknown[], opts: { job?: boolean } = {}) {
  mockAxiosGet.mockImplementation(
    async (url: string, cfg?: { params?: { limit?: number; offset?: number } }) => {
      if (/\/imports\/[^/]+$/.test(url)) {
        if (opts.job === false) throw axiosErr(404, { error: "Social account not found" });
        return { data: { data: { id: IMPORT_ID, socialAccountId: ACCOUNT_ID } } };
      }
      if (url.endsWith("/imports")) return { data: { success: true, data: [], count: 0 } };
      if (/\/analytics$/.test(url)) throw axiosErr(404, {});
      const limit = cfg?.params?.limit ?? 100;
      const offset = cfg?.params?.offset ?? 0;
      return {
        data: {
          success: true,
          posts: posts.slice(offset, offset + limit),
          pagination: { total: posts.length },
        },
      };
    },
  );
}

function upserted(): string[] {
  return mockPlatformPostUpsert.mock.calls.map(
    (c) => c[0].where.connectedAccountId_platformPostId.platformPostId,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  process.env.OUTSTAND_API_KEY = "test-key";
  process.env.OUTSTAND_API_BASE = "https://api.outstand.test/v1";
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  mockConnectedAccountFindMany.mockResolvedValue([makeAccount()]);
  mockPlatformPostUpsert.mockResolvedValue({ id: "pp_1" });
  mockPlatformPostUpdateMany.mockResolvedValue({ count: 1 });
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  delete process.env.OUTSTAND_API_BASE;
});

// ─── 1. The ingest reaches back past the refresh window ──────────────────────

describe("import ingest is the FULL back catalogue, not the 14-day refresh", () => {
  it("ingests a post published seven months ago", async () => {
    routeGet([
      publishedPost("p_ancient", "ig_ancient", new Date(NOW.getTime() - 210 * DAY_MS)),
    ]);

    const result = await applyOutstandImportEvent("import.completed", {
      import_id: IMPORT_ID,
      imported: 191,
    });

    // 210 days old — nine windows outside the recurring refresh's 14 days. If
    // this leg ever loses `recentDays: null`, this is the row that vanishes
    // while the return value still reads like a success.
    expect(result).toEqual({ synced: 1 });
    expect(upserted()).toEqual(["ig_ancient"]);
  });

  it("takes the WHOLE catalogue, not just its recent end", async () => {
    routeGet([
      publishedPost("p_new", "ig_new", new Date(NOW.getTime() - 1 * DAY_MS)),
      publishedPost("p_mid", "ig_mid", new Date(NOW.getTime() - 45 * DAY_MS)),
      publishedPost("p_old", "ig_old", new Date(NOW.getTime() - 224 * DAY_MS)),
    ]);

    const result = await applyOutstandImportEvent("import.completed", {
      import_id: IMPORT_ID,
      imported: 3,
    });

    expect(result.synced).toBe(3);
    expect(upserted().sort()).toEqual(["ig_mid", "ig_new", "ig_old"]);
  });

  it("a partial import.failed also ingests unbounded", async () => {
    routeGet([
      publishedPost("p_old", "ig_old", new Date(NOW.getTime() - 120 * DAY_MS)),
    ]);

    const result = await applyOutstandImportEvent("import.failed", {
      import_id: IMPORT_ID,
      status: "partial",
      imported: 30,
      failed: 10,
      error: "Some posts could not be fetched",
    });

    // Posts DID land at Outstand; abandoning them would lose real history, and
    // what landed is history — by definition older than the refresh window.
    expect(result.synced).toBe(1);
  });
});

// ─── 2. The ceiling tripwire ─────────────────────────────────────────────────

describe("IMPORT_CEILING_WATERMARK", () => {
  const ceilingLine = () =>
    (console.error as unknown as { mock: { calls: unknown[][] } }).mock.calls
      .map((c) => String(c[0]))
      .find((line) => line.includes("watermark"));

  it("stays silent one post BELOW the watermark", async () => {
    routeGet([publishedPost("p", "ig_p", new Date(NOW.getTime() - 3 * DAY_MS))]);

    await applyOutstandImportEvent("import.completed", {
      import_id: IMPORT_ID,
      imported: IMPORT_CEILING_WATERMARK - 1,
    });

    expect(ceilingLine()).toBeUndefined();
  });

  it("fires AT the watermark — a suspiciously round import may be truncated", async () => {
    routeGet([publishedPost("p", "ig_p", new Date(NOW.getTime() - 3 * DAY_MS))]);

    await applyOutstandImportEvent("import.completed", {
      import_id: IMPORT_ID,
      imported: IMPORT_CEILING_WATERMARK,
    });

    expect(ceilingLine()).toContain("TRUNCATED");
  });

  it("still INGESTS the import it warned about", async () => {
    routeGet([publishedPost("p", "ig_p", new Date(NOW.getTime() - 300 * DAY_MS))]);

    const result = await applyOutstandImportEvent("import.completed", {
      import_id: IMPORT_ID,
      imported: IMPORT_CEILING_WATERMARK + 500,
    });

    // A tripwire, not a circuit breaker. Suspecting the catalogue is short is
    // no reason to drop the part of it that did arrive.
    expect(result.synced).toBe(1);
    expect(ceilingLine()).toContain("TRUNCATED");
  });
});

// ─── 3. The echo check's uncovered leg ───────────────────────────────────────

describe("echo check — Outstand narrowing by limit alone", () => {
  it("is LOUD when the job comes back with a limit but no since/until", async () => {
    routeGet([]);
    mockAxiosPost.mockResolvedValue({
      data: {
        data: {
          id: IMPORT_ID,
          status: "queued",
          since: null,
          until: null,
          limit: 1000,
        },
      },
    });

    await queueOutstandHistoryImport(ACCOUNT_ID, NOW);

    // A capped crawl with open bounds is still a capped crawl: it takes the
    // first N posts and the creator's older history never arrives. `since` and
    // `until` being null is exactly what a clean full-history job looks like,
    // so a check that only reads those two calls this a success.
    expect(console.error).toHaveBeenCalledWith(
      expect.stringContaining("queued SCOPED"),
    );
  });

  it("is SILENT when all three come back null", async () => {
    routeGet([]);
    mockAxiosPost.mockResolvedValue({
      data: {
        data: { id: IMPORT_ID, status: "queued", since: null, until: null, limit: null },
      },
    });

    const result = await queueOutstandHistoryImport(ACCOUNT_ID, NOW);

    expect(result.queued).toBe(true);
    expect(console.error).not.toHaveBeenCalled();
  });
});
