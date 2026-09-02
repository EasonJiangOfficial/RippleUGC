/**
 * POST_FOR_ME syncPosts must mirror each feed item's thumbnail to durable
 * storage BEFORE writing PlatformPost.mediaUrl.
 *
 * Why this path matters most: PFM is the REAL production ingest for Instagram
 * (most connected accounts route through it rather than META_DIRECT), and it
 * was the last large PlatformPost producer still persisting the platform's own
 * signed CDN url. Those urls expire within hours, so `mediaUrl` rotted into a
 * blank tile on Top Videos / Latest Posts until a viewer's page load happened
 * to trigger heal-on-serve.
 *
 * The other load-bearing behaviour here is the re-sync cost guard: a PFM feed
 * item carries a FRESH ephemeral url on EVERY sync, so `mirrorThumbnails`'
 * own isDurableThumbnailUrl guard can never short-circuit on the INPUT. The
 * sync therefore pre-loads which rows already hold a durable `mediaUrl` and
 * skips them entirely — without that, every sync would re-download and
 * re-upload every thumbnail it already owns.
 *
 * Harness mirrors lib/providers/__tests__/post-for-me-incremental-cutoff.test.ts.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import type { ConnectedAccount } from "@prisma/client";

const ORIGINAL_ENV = process.env;
const mockAxiosGet = vi.fn();
const mockAxiosPost = vi.fn();
const mockPlatformPostUpsert = vi.fn();
const mockPlatformPostFindMany = vi.fn();

vi.mock("axios", async () => {
  const actual = await vi.importActual<typeof import("axios")>("axios");
  return {
    ...actual,
    default: {
      ...actual.default,
      post: (...args: unknown[]) => mockAxiosPost(...args),
      get: (...args: unknown[]) => mockAxiosGet(...args),
    },
    isAxiosError: actual.isAxiosError,
  };
});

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
    platformPost: {
      upsert: (...args: unknown[]) => mockPlatformPostUpsert(...args),
      findMany: (...args: unknown[]) => mockPlatformPostFindMany(...args),
      findUnique: async () => null,
    },
    connectedAccount: { findUnique: async () => ({ campaign: null }) },
  },
}));

const { mirrorThumbnailsMock } = vi.hoisted(() => ({
  mirrorThumbnailsMock: vi.fn(),
}));
vi.mock("@/lib/inspiration/thumbnail-mirror", async () => {
  // Keep the REAL pure helpers (platformPostThumbnailFields,
  // isDurableThumbnailUrl) — the already-durable skip under test IS
  // isDurableThumbnailUrl, so stubbing it would make the test vacuous.
  const actual = await vi.importActual<
    typeof import("@/lib/inspiration/thumbnail-mirror")
  >("@/lib/inspiration/thumbnail-mirror");
  return { ...actual, mirrorThumbnails: mirrorThumbnailsMock };
});

const NOW = new Date("2026-05-23T12:00:00.000Z");

function makeAccount(
  overrides: Partial<ConnectedAccount> = {},
): ConnectedAccount {
  return {
    id: "acc-001",
    userId: "user-001",
    campaignId: null,
    platform: "INSTAGRAM",
    platformUserId: "ig-user",
    username: "alice",
    accessToken: "encrypted",
    provider: "POST_FOR_ME",
    providerAccountId: "sa_abc123",
    createdAt: new Date(),
    updatedAt: new Date(),
    ...overrides,
  } as ConnectedAccount;
}

function feedItem(id: string, thumbnailUrl: string | null = `https://scontent.cdninstagram.com/${id}.jpg?sig=expiring`) {
  return {
    platform: "instagram",
    platform_post_id: id,
    posted_at: NOW.toISOString(),
    caption: `post-${id}`,
    platform_url: `https://instagram.com/p/${id}/`,
    media: [
      {
        url: `https://cdn/${id}.mp4`,
        ...(thumbnailUrl ? { thumbnail_url: thumbnailUrl } : {}),
      },
    ],
    metrics: { likes: 1, comments: 0, views: 10, shares: 0, saved: 0 },
  };
}

function stageFeed(items: ReturnType<typeof feedItem>[]) {
  mockAxiosGet.mockResolvedValueOnce({
    data: { data: items, meta: { cursor: null, has_more: false } },
  });
}

async function runSync(account = makeAccount()) {
  const { postForMeProvider } = await import("../post-for-me");
  return postForMeProvider.syncPosts(account, { force: true });
}

/** The upsert call for a given platform post id. */
function upsertFor(id: string) {
  const call = mockPlatformPostUpsert.mock.calls.find(
    (c) =>
      (c[0] as { where: { connectedAccountId_platformPostId: { platformPostId: string } } })
        .where.connectedAccountId_platformPostId.platformPostId === id,
  );
  return call?.[0] as
    | { create: Record<string, unknown>; update: Record<string, unknown> }
    | undefined;
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.resetModules();
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  process.env = { ...ORIGINAL_ENV };
  process.env.POST_FOR_ME_API_KEY = "pfm_test_key";
  process.env.NEXTAUTH_URL = "https://app.example.com";
  mockPlatformPostFindMany.mockResolvedValue([]);
  mockPlatformPostUpsert.mockResolvedValue({
    id: "pp-1",
    viewCount: 10,
    likeCount: 1,
    commentCount: 0,
  });
  mirrorThumbnailsMock.mockImplementation(
    async (items: ReadonlyArray<{ key: string; url: string | null }>) =>
      items.map((it) =>
        it.url
          ? {
              url: `https://media.rippleugc.com/inspiration/example-videos/${it.key}.jpg`,
              durable: true,
            }
          : { url: null, durable: false, reason: "no-url" as const },
      ),
  );
});

afterEach(() => {
  vi.useRealTimers();
  process.env = ORIGINAL_ENV;
});

describe("POST_FOR_ME syncPosts — durable thumbnail mirroring", () => {
  it("mirrors the feed thumbnail BEFORE persisting, keyed platformpost-pfm-<id>", async () => {
    stageFeed([feedItem("p1")]);

    await runSync();

    // ONE bounded batch for the whole feed — not a serial download per item.
    expect(mirrorThumbnailsMock).toHaveBeenCalledTimes(1);
    expect(mirrorThumbnailsMock.mock.calls[0][0]).toEqual([
      {
        key: "platformpost-pfm-p1",
        url: "https://scontent.cdninstagram.com/p1.jpg?sig=expiring",
      },
    ]);

    const up = upsertFor("p1")!;
    const durable =
      "https://media.rippleugc.com/inspiration/example-videos/platformpost-pfm-p1.jpg";
    // The EXPIRING url must never reach the row on either branch.
    expect(up.create.mediaUrl).toBe(durable);
    expect(up.update.mediaUrl).toBe(durable);
    expect(up.create.thumbnailMirroredAt).toBeInstanceOf(Date);
  });

  it("SKIPS the mirror entirely for a row whose stored mediaUrl is ALREADY durable", async () => {
    // This is the re-sync cost guard. Without it, the fresh ephemeral feed url
    // defeats mirrorThumbnails' own idempotency short-circuit and every sync
    // re-downloads + re-uploads a thumbnail we already own.
    mockPlatformPostFindMany.mockResolvedValue([
      {
        platformPostId: "p1",
        mediaUrl:
          "https://media.rippleugc.com/inspiration/example-videos/platformpost-pfm-p1.jpg",
      },
    ]);
    stageFeed([feedItem("p1")]);

    await runSync();

    // The batch is still called once, but with NOTHING to fetch for p1.
    expect(mirrorThumbnailsMock.mock.calls[0][0]).toEqual([
      { key: "", url: null },
    ]);
    // And the write omits mediaUrl entirely, leaving the stored durable url
    // in place rather than clobbering it with a fresh expiring one.
    const up = upsertFor("p1")!;
    expect(up.update).not.toHaveProperty("mediaUrl");
    expect(up.update).not.toHaveProperty("thumbnailMirroredAt");
  });

  it("mirrors a NON-durable stored row (only already-durable rows are skipped)", async () => {
    mockPlatformPostFindMany.mockResolvedValue([
      {
        platformPostId: "p1",
        mediaUrl: "https://scontent.cdninstagram.com/stale.jpg",
      },
    ]);
    stageFeed([feedItem("p1")]);

    await runSync();

    expect(mirrorThumbnailsMock.mock.calls[0][0]).toEqual([
      {
        key: "platformpost-pfm-p1",
        url: "https://scontent.cdninstagram.com/p1.jpg?sig=expiring",
      },
    ]);
  });

  it("falls back to the expiring url with a NULL stamp when the mirror fails, and still syncs", async () => {
    mirrorThumbnailsMock.mockImplementation(
      async (items: ReadonlyArray<{ key: string; url: string | null }>) =>
        items.map((it) => ({
          url: it.url,
          durable: false,
          reason: "upstream-not-ok" as const,
        })),
    );
    stageFeed([feedItem("p1")]);

    const result = await runSync();

    // A mirror failure must NOT abort or error the sync.
    expect(result).toEqual({ synced: 1, errors: 0 });
    const up = upsertFor("p1")!;
    expect(up.create.mediaUrl).toBe(
      "https://scontent.cdninstagram.com/p1.jpg?sig=expiring",
    );
    // NOT stamped — this is exactly the row the sweep must surface.
    expect(up.create.thumbnailMirroredAt).toBeNull();
  });

  it("YouTube keeps its deterministic i.ytimg.com default, and mirrors THAT", async () => {
    // PFM feed items rarely carry a YouTube thumbnail_url and media[0].url is
    // the VIDEO FILE, so the derivation falls back to the canonical ytimg url.
    stageFeed([{ ...feedItem("ytid", null), platform: "youtube" }]);

    await runSync(makeAccount({ platform: "YOUTUBE" } as Partial<ConnectedAccount>));

    expect(mirrorThumbnailsMock.mock.calls[0][0]).toEqual([
      {
        key: "platformpost-pfm-ytid",
        url: "https://i.ytimg.com/vi/ytid/hqdefault.jpg",
      },
    ]);
  });
});
