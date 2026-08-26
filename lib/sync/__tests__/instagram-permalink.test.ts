/**
 * B3 — syncInstagramPosts must capture the IG Graph `permalink` field:
 *  - the media listing REQUESTS the permalink field (without it the numeric
 *    Graph media id can never be turned into a working instagram.com URL);
 *  - CREATE stores it (null when the API omitted it);
 *  - UPDATE refreshes it when present, and NEVER writes the key when the
 *    payload omits it (a degraded payload must not null out a stored URL —
 *    this is also the legacy-row backfill path: old rows heal on their next
 *    sync pass, no prod backfill script).
 *
 * Mock pattern mirrors lib/sync/__tests__/snapshot-population.test.ts.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const mockAxiosGet = vi.fn();

vi.mock("axios", async () => {
  const actual = await vi.importActual<typeof import("axios")>("axios");
  return {
    ...actual,
    default: {
      ...actual.default,
      get: (...args: unknown[]) => mockAxiosGet(...args),
    },
  };
});

const mockConnectedAccountFindUnique = vi.fn();
const mockPlatformPostUpsert = vi.fn();
const mockOverrideFindFirst = vi.fn();

vi.mock("@/lib/prisma", () => ({
  prisma: {
    // getSiteSettings' only query. The sync reads the SITE view-freeze window
    // when its caller supplies none, instead of silently falling through to
    // the hardcoded 14-day default (ticket dab2c1e3).
    siteSettings: {
      findUnique: async () => ({ id: "default", viewFreezeDays: 14 }),
    },
    postViewSnapshot: {
      findFirst: vi.fn().mockResolvedValue(null),
      create: vi.fn().mockResolvedValue({ id: "snap-mock" }),
    },
    connectedAccount: {
      findUnique: (...args: unknown[]) => mockConnectedAccountFindUnique(...args),
    },
    platformPost: {
      upsert: (...args: unknown[]) => mockPlatformPostUpsert(...args),
      findMany: vi.fn().mockResolvedValue([]),
      update: vi.fn(),
      updateMany: vi.fn(),
    },
    creatorPaymentOverride: {
      findFirst: (...args: unknown[]) => mockOverrideFindFirst(...args),
    },
  },
}));

import { syncInstagramPosts } from "@/lib/sync/instagram-sync";

const PERMALINK = "https://www.instagram.com/reel/DAbCd123xYz/";

function igMediaResponse(items: Array<Record<string, unknown>>) {
  return { data: { data: items, paging: {} } };
}

beforeEach(() => {
  vi.clearAllMocks();
  mockConnectedAccountFindUnique.mockResolvedValue({
    userId: "creator-1",
    campaign: null,
  });
  mockOverrideFindFirst.mockResolvedValue(null);
  mockPlatformPostUpsert.mockResolvedValue({});
});

describe("syncInstagramPosts — permalink capture (B3)", () => {
  it("REQUESTS the permalink field on the media listing", async () => {
    mockAxiosGet.mockResolvedValueOnce(igMediaResponse([]));

    await syncInstagramPosts("acc-1", "ig-user-1", "token");

    const [, config] = mockAxiosGet.mock.calls[0] as [
      string,
      { params?: { fields?: string } },
    ];
    expect(config.params?.fields).toContain("permalink");
  });

  it("CREATE stores the permalink (and null when the API omits it)", async () => {
    mockAxiosGet.mockResolvedValueOnce(
      igMediaResponse([
        {
          id: "18354684430209500",
          media_type: "REELS",
          timestamp: new Date().toISOString(),
          permalink: PERMALINK,
          view_count: 10,
        },
        {
          id: "18354684430209501",
          media_type: "IMAGE",
          timestamp: new Date().toISOString(),
          // no permalink in the payload
        },
      ]),
    );

    const result = await syncInstagramPosts("acc-1", "ig-user-1", "token");
    expect(result).toEqual({ synced: 2, errors: 0 });

    const calls = mockPlatformPostUpsert.mock.calls.map(
      (c) => c[0] as { create: { permalinkUrl: string | null } },
    );
    expect(calls[0].create.permalinkUrl).toBe(PERMALINK);
    expect(calls[1].create.permalinkUrl).toBeNull();
  });

  it("UPDATE refreshes the permalink when present", async () => {
    mockAxiosGet.mockResolvedValueOnce(
      igMediaResponse([
        {
          id: "18354684430209500",
          media_type: "REELS",
          timestamp: new Date().toISOString(),
          permalink: PERMALINK,
          view_count: 10,
        },
      ]),
    );

    await syncInstagramPosts("acc-1", "ig-user-1", "token");

    const { update } = mockPlatformPostUpsert.mock.calls[0][0] as {
      update: Record<string, unknown>;
    };
    expect(update.permalinkUrl).toBe(PERMALINK);
  });

  it("UPDATE never writes the key when the payload omits the permalink — a degraded payload can't null out a stored URL", async () => {
    mockAxiosGet.mockResolvedValueOnce(
      igMediaResponse([
        {
          id: "18354684430209500",
          media_type: "REELS",
          timestamp: new Date().toISOString(),
          view_count: 10,
        },
      ]),
    );

    await syncInstagramPosts("acc-1", "ig-user-1", "token");

    const { update } = mockPlatformPostUpsert.mock.calls[0][0] as {
      update: Record<string, unknown>;
    };
    expect("permalinkUrl" in update).toBe(false);
  });
});
