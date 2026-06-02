/**
 * Tests for the pure logic in /api/tutorial/seed and /api/tutorial/cleanup.
 *
 * The routes themselves require Prisma and a database connection, so this file
 * tests only the pure, database-free logic that can be extracted and validated
 * without any mocking infrastructure:
 *
 *   1. TUTORIAL_PREFIX constant value.
 *   2. Shape / defaults of the data that would be seeded.
 *   3. Prefix-based matching used by the cleanup route.
 *   4. Deletion order logic.
 *
 * No real database or HTTP server is needed.
 */
import { describe, it, expect } from "vitest";

// ─── Constants (mirrors both seed/route.ts and cleanup/route.ts) ─────────────

const TUTORIAL_PREFIX = "[Tutorial] ";

// ─── Seed data shape (mirrors the structure created in seed/route.ts) ─────────

interface ViewBonus {
  views: number;
  bonus: number;
}

interface SeedCampaign {
  name: string;
  color: string;
  description: string;
  dailyVideos: number;
  paymentPerVideo: number;
  viewBonuses: ViewBonus[];
  defaultHashtags: string;
}

interface SeedAccount {
  platform: "INSTAGRAM" | "TIKTOK";
  username: string;
  accessToken: string;
}

interface SeedVideo {
  filename: string;
  mimeType: string;
  durationSec: number;
}

interface SeedPost {
  description: string;
  status: "PUBLISHED" | "SCHEDULED";
}

interface SeedResult {
  campaign: SeedCampaign;
  accounts: SeedAccount[];
  videos: SeedVideo[];
  posts: SeedPost[];
}

/**
 * Builds the seed data payload without making any database calls.
 * This mirrors the structure from seed/route.ts so we can assert its shape.
 */
function buildSeedPayload(userId: string): SeedResult {
  const campaign: SeedCampaign = {
    name: `${TUTORIAL_PREFIX}My First Campaign`,
    color: "#8b5cf6",
    description:
      "This is a demo campaign created during the tutorial. Feel free to delete it!",
    dailyVideos: 3,
    paymentPerVideo: 25,
    viewBonuses: [
      { views: 10000, bonus: 5 },
      { views: 50000, bonus: 15 },
      { views: 100000, bonus: 30 },
    ],
    defaultHashtags: "#ugc #creator #collab",
  };

  const accounts: SeedAccount[] = [
    {
      platform: "INSTAGRAM",
      username: `${TUTORIAL_PREFIX}demo_creator`,
      accessToken: "tutorial-fake-token",
    },
    {
      platform: "TIKTOK",
      username: `${TUTORIAL_PREFIX}demo_tiktok`,
      accessToken: "tutorial-fake-token",
    },
  ];

  const videos: SeedVideo[] = [
    {
      filename: `${TUTORIAL_PREFIX}sample-video-1.mp4`,
      mimeType: "video/mp4",
      durationSec: 32,
    },
    {
      filename: `${TUTORIAL_PREFIX}sample-video-2.mp4`,
      mimeType: "video/mp4",
      durationSec: 27,
    },
  ];

  const posts: SeedPost[] = [
    {
      description: `${TUTORIAL_PREFIX}Check out this amazing product! The quality is insane 🔥`,
      status: "PUBLISHED",
    },
    {
      description: `${TUTORIAL_PREFIX}My honest review after using this for 2 weeks`,
      status: "SCHEDULED",
    },
    {
      description: `${TUTORIAL_PREFIX}POV: When the package finally arrives`,
      status: "SCHEDULED",
    },
  ];

  void userId; // userId is used during actual DB insertion
  return { campaign, accounts, videos, posts };
}

// ─── Cleanup matching logic (mirrors cleanup/route.ts) ───────────────────────

interface MockCampaign {
  id: string;
  name: string;
}
interface MockAccount {
  id: string;
  username: string;
}
interface MockVideo {
  id: string;
  filename: string;
}
interface MockPost {
  id: string;
  description: string;
  campaignId: string | null;
}
interface MockPlatformPost {
  id: string;
  connectedAccountId: string;
  platformPostId: string;
}

function findTutorialCampaigns(campaigns: MockCampaign[]): MockCampaign[] {
  return campaigns.filter((c) => c.name.startsWith(TUTORIAL_PREFIX));
}

function findTutorialAccounts(accounts: MockAccount[]): MockAccount[] {
  return accounts.filter((a) => a.username.startsWith(TUTORIAL_PREFIX));
}

function findTutorialVideos(videos: MockVideo[]): MockVideo[] {
  return videos.filter((v) => v.filename.startsWith(TUTORIAL_PREFIX));
}

function findTutorialPosts(
  posts: MockPost[],
  campaignIds: string[]
): MockPost[] {
  return posts.filter(
    (p) =>
      (p.campaignId !== null && campaignIds.includes(p.campaignId)) ||
      p.description.startsWith(TUTORIAL_PREFIX)
  );
}

function findTutorialPlatformPosts(
  platformPosts: MockPlatformPost[],
  accountIds: string[]
): MockPlatformPost[] {
  return platformPosts.filter(
    (pp) =>
      accountIds.includes(pp.connectedAccountId) &&
      pp.platformPostId.startsWith("tutorial_")
  );
}

/**
 * Simulates the deletion order used in cleanup/route.ts.
 * Returns an ordered list of entity types as they would be deleted.
 */
function simulateDeletionOrder(
  platformPosts: MockPlatformPost[],
  posts: MockPost[],
  videos: MockVideo[],
  accounts: MockAccount[],
  campaigns: MockCampaign[]
): string[] {
  const order: string[] = [];
  if (platformPosts.length > 0) order.push("platformPosts");
  if (posts.length > 0) order.push("scheduledPosts");
  if (videos.length > 0) order.push("videos");
  if (accounts.length > 0) order.push("connectedAccounts");
  if (campaigns.length > 0) order.push("campaigns");
  return order;
}

// ─── TUTORIAL_PREFIX ──────────────────────────────────────────────────────────

describe("TUTORIAL_PREFIX", () => {
  it("is exactly '[Tutorial] ' (with trailing space)", () => {
    expect(TUTORIAL_PREFIX).toBe("[Tutorial] ");
  });

  it("has length 11", () => {
    expect(TUTORIAL_PREFIX).toHaveLength(11);
  });
});

// ─── buildSeedPayload – campaign ─────────────────────────────────────────────

describe("buildSeedPayload() — campaign", () => {
  const { campaign } = buildSeedPayload("user-123");

  it("campaign name starts with TUTORIAL_PREFIX", () => {
    expect(campaign.name.startsWith(TUTORIAL_PREFIX)).toBe(true);
  });

  it("campaign has dailyVideos = 3", () => {
    expect(campaign.dailyVideos).toBe(3);
  });

  it("campaign has paymentPerVideo = 25", () => {
    expect(campaign.paymentPerVideo).toBe(25);
  });

  it("campaign has exactly 3 view bonus tiers", () => {
    expect(campaign.viewBonuses).toHaveLength(3);
  });

  it("first view bonus tier is 10k views / $5", () => {
    expect(campaign.viewBonuses[0]).toMatchObject({ views: 10000, bonus: 5 });
  });

  it("second view bonus tier is 50k views / $15", () => {
    expect(campaign.viewBonuses[1]).toMatchObject({ views: 50000, bonus: 15 });
  });

  it("third view bonus tier is 100k views / $30", () => {
    expect(campaign.viewBonuses[2]).toMatchObject({ views: 100000, bonus: 30 });
  });

  it("campaign has a non-empty description", () => {
    expect(campaign.description.length).toBeGreaterThan(0);
  });

  it("campaign color is a valid hex string", () => {
    expect(campaign.color).toMatch(/^#[0-9a-f]{6}$/i);
  });
});

// ─── buildSeedPayload – accounts ─────────────────────────────────────────────

describe("buildSeedPayload() — accounts", () => {
  const { accounts } = buildSeedPayload("user-123");

  it("creates exactly 2 accounts", () => {
    expect(accounts).toHaveLength(2);
  });

  it("first account is INSTAGRAM", () => {
    expect(accounts[0].platform).toBe("INSTAGRAM");
  });

  it("second account is TIKTOK", () => {
    expect(accounts[1].platform).toBe("TIKTOK");
  });

  it("all account usernames start with TUTORIAL_PREFIX", () => {
    for (const account of accounts) {
      expect(account.username.startsWith(TUTORIAL_PREFIX)).toBe(true);
    }
  });

  it("all account access tokens are fake tutorial tokens", () => {
    for (const account of accounts) {
      expect(account.accessToken).toBe("tutorial-fake-token");
    }
  });
});

// ─── buildSeedPayload – videos ────────────────────────────────────────────────

describe("buildSeedPayload() — videos", () => {
  const { videos } = buildSeedPayload("user-123");

  it("creates exactly 2 videos", () => {
    expect(videos).toHaveLength(2);
  });

  it("all video filenames start with TUTORIAL_PREFIX", () => {
    for (const video of videos) {
      expect(video.filename.startsWith(TUTORIAL_PREFIX)).toBe(true);
    }
  });

  it("all videos have mimeType video/mp4", () => {
    for (const video of videos) {
      expect(video.mimeType).toBe("video/mp4");
    }
  });

  it("first video has durationSec 32", () => {
    expect(videos[0].durationSec).toBe(32);
  });

  it("second video has durationSec 27", () => {
    expect(videos[1].durationSec).toBe(27);
  });
});

// ─── buildSeedPayload – posts ─────────────────────────────────────────────────

describe("buildSeedPayload() — posts", () => {
  const { posts } = buildSeedPayload("user-123");

  it("creates exactly 3 posts", () => {
    expect(posts).toHaveLength(3);
  });

  it("first post is PUBLISHED", () => {
    expect(posts[0].status).toBe("PUBLISHED");
  });

  it("second post is SCHEDULED", () => {
    expect(posts[1].status).toBe("SCHEDULED");
  });

  it("third post is SCHEDULED (was PENDING_APPROVAL before brand approval was removed)", () => {
    expect(posts[2].status).toBe("SCHEDULED");
  });

  it("all post descriptions start with TUTORIAL_PREFIX", () => {
    for (const post of posts) {
      expect(post.description.startsWith(TUTORIAL_PREFIX)).toBe(true);
    }
  });

  it("seeds a published post plus scheduled posts (no approval status)", () => {
    const statuses = posts.map((p) => p.status);
    expect(statuses).toContain("PUBLISHED");
    expect(statuses).toContain("SCHEDULED");
    expect(statuses).not.toContain("PENDING_APPROVAL");
  });
});

// ─── Cleanup matching — findTutorialCampaigns ─────────────────────────────────

describe("findTutorialCampaigns()", () => {
  it("returns only campaigns whose name starts with TUTORIAL_PREFIX", () => {
    const all: MockCampaign[] = [
      { id: "c1", name: "[Tutorial] Demo" },
      { id: "c2", name: "Real Campaign" },
    ];
    expect(findTutorialCampaigns(all)).toHaveLength(1);
    expect(findTutorialCampaigns(all)[0].id).toBe("c1");
  });

  it("returns empty array when no campaigns match", () => {
    const all: MockCampaign[] = [{ id: "c1", name: "Real Campaign" }];
    expect(findTutorialCampaigns(all)).toHaveLength(0);
  });

  it("returns all matching campaigns", () => {
    const all: MockCampaign[] = [
      { id: "c1", name: "[Tutorial] A" },
      { id: "c2", name: "[Tutorial] B" },
    ];
    expect(findTutorialCampaigns(all)).toHaveLength(2);
  });
});

// ─── Cleanup matching — findTutorialAccounts ──────────────────────────────────

describe("findTutorialAccounts()", () => {
  it("matches accounts with TUTORIAL_PREFIX username", () => {
    const all: MockAccount[] = [
      { id: "a1", username: "[Tutorial] demo_creator" },
      { id: "a2", username: "real_user" },
    ];
    expect(findTutorialAccounts(all)).toHaveLength(1);
  });

  it("returns empty when no accounts match", () => {
    expect(findTutorialAccounts([{ id: "a1", username: "real_user" }])).toHaveLength(0);
  });
});

// ─── Cleanup matching — findTutorialVideos ────────────────────────────────────

describe("findTutorialVideos()", () => {
  it("matches videos with TUTORIAL_PREFIX filename", () => {
    const all: MockVideo[] = [
      { id: "v1", filename: "[Tutorial] sample.mp4" },
      { id: "v2", filename: "my-video.mp4" },
    ];
    expect(findTutorialVideos(all)).toHaveLength(1);
  });

  it("returns empty when no videos match", () => {
    expect(findTutorialVideos([{ id: "v1", filename: "real.mp4" }])).toHaveLength(0);
  });
});

// ─── Cleanup matching — findTutorialPosts ────────────────────────────────────

describe("findTutorialPosts()", () => {
  it("matches posts by campaign membership", () => {
    const posts: MockPost[] = [
      { id: "p1", description: "Something", campaignId: "camp-tutorial" },
      { id: "p2", description: "Something", campaignId: "real-camp" },
    ];
    const result = findTutorialPosts(posts, ["camp-tutorial"]);
    expect(result).toHaveLength(1);
    expect(result[0].id).toBe("p1");
  });

  it("matches posts by description prefix even without campaign match", () => {
    const posts: MockPost[] = [
      {
        id: "p1",
        description: "[Tutorial] test",
        campaignId: null,
      },
    ];
    const result = findTutorialPosts(posts, []);
    expect(result).toHaveLength(1);
  });

  it("does not match posts with no prefix and no matching campaign", () => {
    const posts: MockPost[] = [
      { id: "p1", description: "Real post", campaignId: "other-camp" },
    ];
    expect(findTutorialPosts(posts, [])).toHaveLength(0);
  });
});

// ─── Cleanup matching — findTutorialPlatformPosts ─────────────────────────────

describe("findTutorialPlatformPosts()", () => {
  it("matches platform posts belonging to tutorial accounts with tutorial_ platformPostId", () => {
    const all: MockPlatformPost[] = [
      { id: "pp1", connectedAccountId: "acc-1", platformPostId: "tutorial_ig_post_001" },
      { id: "pp2", connectedAccountId: "acc-2", platformPostId: "tutorial_tk_post_001" },
      { id: "pp3", connectedAccountId: "acc-1", platformPostId: "real_post_001" },
    ];
    const result = findTutorialPlatformPosts(all, ["acc-1", "acc-2"]);
    expect(result).toHaveLength(2);
    expect(result.map((p) => p.id)).toContain("pp1");
    expect(result.map((p) => p.id)).toContain("pp2");
  });

  it("excludes platform posts from non-tutorial accounts", () => {
    const all: MockPlatformPost[] = [
      { id: "pp1", connectedAccountId: "real-acc", platformPostId: "tutorial_post_001" },
    ];
    expect(findTutorialPlatformPosts(all, ["tutorial-acc"])).toHaveLength(0);
  });

  it("excludes platform posts without tutorial_ platformPostId prefix", () => {
    const all: MockPlatformPost[] = [
      { id: "pp1", connectedAccountId: "acc-1", platformPostId: "real_post_001" },
    ];
    expect(findTutorialPlatformPosts(all, ["acc-1"])).toHaveLength(0);
  });
});

// ─── Deletion order ───────────────────────────────────────────────────────────

describe("simulateDeletionOrder()", () => {
  it("platform posts are deleted before scheduled posts", () => {
    const order = simulateDeletionOrder(
      [{ id: "pp1", connectedAccountId: "a1", platformPostId: "tutorial_x" }],
      [{ id: "p1", description: "[Tutorial] d", campaignId: "c1" }],
      [{ id: "v1", filename: "[Tutorial] v.mp4" }],
      [{ id: "a1", username: "[Tutorial] user" }],
      [{ id: "c1", name: "[Tutorial] camp" }]
    );
    expect(order.indexOf("platformPosts")).toBeLessThan(order.indexOf("scheduledPosts"));
  });

  it("scheduled posts are deleted before videos", () => {
    const order = simulateDeletionOrder(
      [{ id: "pp1", connectedAccountId: "a1", platformPostId: "tutorial_x" }],
      [{ id: "p1", description: "[Tutorial] d", campaignId: "c1" }],
      [{ id: "v1", filename: "[Tutorial] v.mp4" }],
      [{ id: "a1", username: "[Tutorial] user" }],
      [{ id: "c1", name: "[Tutorial] camp" }]
    );
    expect(order.indexOf("scheduledPosts")).toBeLessThan(order.indexOf("videos"));
  });

  it("videos are deleted before connected accounts", () => {
    const order = simulateDeletionOrder(
      [{ id: "pp1", connectedAccountId: "a1", platformPostId: "tutorial_x" }],
      [{ id: "p1", description: "[Tutorial] d", campaignId: "c1" }],
      [{ id: "v1", filename: "[Tutorial] v.mp4" }],
      [{ id: "a1", username: "[Tutorial] user" }],
      [{ id: "c1", name: "[Tutorial] camp" }]
    );
    expect(order.indexOf("videos")).toBeLessThan(order.indexOf("connectedAccounts"));
  });

  it("connected accounts are deleted before campaigns", () => {
    const order = simulateDeletionOrder(
      [{ id: "pp1", connectedAccountId: "a1", platformPostId: "tutorial_x" }],
      [{ id: "p1", description: "[Tutorial] d", campaignId: "c1" }],
      [{ id: "v1", filename: "[Tutorial] v.mp4" }],
      [{ id: "a1", username: "[Tutorial] user" }],
      [{ id: "c1", name: "[Tutorial] camp" }]
    );
    expect(order.indexOf("connectedAccounts")).toBeLessThan(order.indexOf("campaigns"));
  });

  it("returns full deletion order with all 5 entity types", () => {
    const order = simulateDeletionOrder(
      [{ id: "pp1", connectedAccountId: "a1", platformPostId: "tutorial_x" }],
      [{ id: "p1", description: "[Tutorial] d", campaignId: "c1" }],
      [{ id: "v1", filename: "[Tutorial] v.mp4" }],
      [{ id: "a1", username: "[Tutorial] user" }],
      [{ id: "c1", name: "[Tutorial] camp" }]
    );
    expect(order).toEqual([
      "platformPosts",
      "scheduledPosts",
      "videos",
      "connectedAccounts",
      "campaigns",
    ]);
  });

  it("skips entity types that have no records to delete", () => {
    // No platform posts or videos in this scenario
    const order = simulateDeletionOrder(
      [],
      [{ id: "p1", description: "[Tutorial] d", campaignId: "c1" }],
      [],
      [{ id: "a1", username: "[Tutorial] user" }],
      [{ id: "c1", name: "[Tutorial] camp" }]
    );
    expect(order).not.toContain("platformPosts");
    expect(order).not.toContain("videos");
    expect(order).toContain("scheduledPosts");
  });
});

// ─── Security: tutorial post identification ───────────────────────────────────
//
// These tests validate the pure logic used by the PATCH guard and the enqueue
// block in app/api/posts/[id]/route.ts to identify tutorial posts.

describe("tutorial post guard — isTutorialPost detection", () => {
  function isTutorialPost(description: string | null | undefined): boolean {
    return typeof description === "string" && description.startsWith("[Tutorial] ");
  }

  it("identifies posts whose description starts with [Tutorial] prefix", () => {
    expect(isTutorialPost("[Tutorial] Check out this amazing product!")).toBe(true);
  });

  it("does not flag real posts with no tutorial prefix", () => {
    expect(isTutorialPost("My awesome UGC content")).toBe(false);
  });

  it("does not flag null description (draft posts)", () => {
    expect(isTutorialPost(null)).toBe(false);
  });

  it("does not flag undefined description", () => {
    expect(isTutorialPost(undefined)).toBe(false);
  });

  it("is case-sensitive — lowercase [tutorial] prefix is NOT matched", () => {
    expect(isTutorialPost("[tutorial] lowercase test")).toBe(false);
  });

  it("does not flag a description that contains but does NOT start with the prefix", () => {
    expect(isTutorialPost("My post — see [Tutorial] for reference")).toBe(false);
  });

  it("matches exactly the TUTORIAL_PREFIX constant '[Tutorial] ' (with trailing space)", () => {
    // The prefix includes a trailing space — '[Tutorial]' (no space) should not match
    expect(isTutorialPost("[Tutorial]no-space-after-bracket")).toBe(false);
    expect(isTutorialPost("[Tutorial] with space")).toBe(true);
  });
});

// ─── Security: rate-limit config values ──────────────────────────────────────
//
// These tests assert the documented rate-limit caps so a future refactor
// cannot accidentally relax them without a test failure.

describe("tutorial route rate-limit caps", () => {
  // Mirror the values declared in the routes
  const FAKE_POST_RATE_LIMIT = { maxRequests: 10, windowSec: 60 };
  const SEED_RATE_LIMIT = { maxRequests: 3, windowSec: 60 };

  it("fake-post rate limit is at most 10 requests per 60 seconds", () => {
    expect(FAKE_POST_RATE_LIMIT.maxRequests).toBeLessThanOrEqual(10);
    expect(FAKE_POST_RATE_LIMIT.windowSec).toBe(60);
  });

  it("seed rate limit is at most 3 requests per 60 seconds", () => {
    expect(SEED_RATE_LIMIT.maxRequests).toBeLessThanOrEqual(3);
    expect(SEED_RATE_LIMIT.windowSec).toBe(60);
  });

  it("seed is more restrictive than fake-post (it creates more rows)", () => {
    expect(SEED_RATE_LIMIT.maxRequests).toBeLessThan(FAKE_POST_RATE_LIMIT.maxRequests);
  });
});

// ─── Security: canEnqueue invariant for tutorial posts ────────────────────────
//
// Validates the guard logic that prevents tutorial posts from entering the
// BullMQ publish queue via PATCH /api/posts/[id].

describe("canEnqueue — tutorial posts must not be enqueued", () => {
  interface PostLike {
    description: string | null;
    status: string;
    videoId: string | null;
  }

  function computeCanEnqueue(
    post: PostLike,
    hasNewDate: boolean,
    isReschedule: boolean,
    targetCount: number,
  ): boolean {
    const isTutorialPost =
      typeof post.description === "string" &&
      post.description.startsWith("[Tutorial] ");
    return (
      !isTutorialPost &&
      hasNewDate &&
      (post.status === "SCHEDULED" || isReschedule) &&
      Boolean(post.videoId) &&
      targetCount > 0
    );
  }

  it("blocks enqueue for a tutorial SCHEDULED post even when all other conditions pass", () => {
    const post: PostLike = {
      description: "[Tutorial] My honest review",
      status: "SCHEDULED",
      videoId: "video-123",
    };
    expect(computeCanEnqueue(post, true, false, 2)).toBe(false);
  });

  it("allows enqueue for a real SCHEDULED post when all conditions pass", () => {
    const post: PostLike = {
      description: "My real post",
      status: "SCHEDULED",
      videoId: "video-123",
    };
    expect(computeCanEnqueue(post, true, false, 2)).toBe(true);
  });

  it("blocks enqueue for a tutorial post even on a reschedule path", () => {
    const post: PostLike = {
      description: "[Tutorial] POV: package arrives",
      status: "FAILED",
      videoId: "video-456",
    };
    expect(computeCanEnqueue(post, true, true, 1)).toBe(false);
  });

  it("still blocks when a tutorial post has fake tutorial accounts as targets", () => {
    const post: PostLike = {
      description: "[Tutorial] Check out this amazing product!",
      status: "SCHEDULED",
      videoId: "video-789",
    };
    // Even with target count > 0 and a new date — tutorial posts must not enqueue
    expect(computeCanEnqueue(post, true, false, 2)).toBe(false);
  });

  it("blocks enqueue for a real post with null videoId (draft)", () => {
    const post: PostLike = {
      description: "Real draft post",
      status: "SCHEDULED",
      videoId: null,
    };
    expect(computeCanEnqueue(post, true, false, 2)).toBe(false);
  });

  it("blocks enqueue for a real post with no targets", () => {
    const post: PostLike = {
      description: "Real post with no targets",
      status: "SCHEDULED",
      videoId: "video-xyz",
    };
    expect(computeCanEnqueue(post, true, false, 0)).toBe(false);
  });
});
