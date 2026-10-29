/**
 * GET /api/org/members/[creatorId]/posts/[postId]/play — the coach slideout's
 * inline player (owner, 2026-10-24: "I should be able to play these videos on
 * ripple").
 *
 * The gate runs for real, as in the sibling detail route's test:
 * `requireOrgSession` (lib/brand-auth.ts) against a fake DB that applies the
 * seat query's own role/orgType predicates, and a fake `platformPost.findFirst`
 * that EVALUATES the lens `where` (userId, disconnectedAt, the brand OR clause)
 * and projects the row through the route's own `select`. So a refused case is
 * refused by the predicate, not by a stub, and a column the select does not
 * name cannot reach the body. lib/storage, lib/queue, lib/rate-limit and the
 * Looter2 single-post fetch are mocked: nothing here reaches S3, Redis or a
 * paid API.
 *
 * Owner, 2026-10-25, "Yes, fetch and save (Recommended)": an imported
 * Instagram / TikTok post with no live clip is fetched once through the paid
 * provider and mirror-ENQUEUED (source PLATFORM_POST). The afterEach used to
 * pin Lane A's "no mirror job, ever"; it now pins the new ruling: the app
 * never writes storage or PlatformPost itself, never warms, and every mirror
 * job it enqueues is a PLATFORM_POST job for the post being played.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { NextRequest } from "next/server";

const mockGetServerSession = vi.hoisted(() => vi.fn());
vi.mock("next-auth", () => ({
  getServerSession: (...args: unknown[]) => mockGetServerSession(...args),
}));
vi.mock("@/lib/auth", () => ({ authOptions: { providers: [] } }));

type Seat = { userId: string; brandId: string; role: string; orgType: "BRAND" | "COMMUNITY" };
type Account = { userId: string; username: string; disconnectedAt: Date | null; campaign: { brandId: string | null } | null };
type Clip = { storagePath: string; clipsDeletedAt: Date | null };
type Row = {
  id: string;
  platform: string;
  platformPostId: string;
  permalinkUrl: string | null;
  mediaType: string | null;
  mediaUrl: string | null;
  mirroredVideoKey: string | null;
  videoMirrorAttemptedAt: Date | null;
  paymentPerVideoSnapshot: number;
  account: Account;
  scheduledPostTarget: {
    scheduledPostId?: string;
    scheduledPost: { video: Clip | null; editedVideo?: Clip | null };
  } | null;
  facebookCrosspostTarget: { scheduledPostId?: string; scheduledPost: { video: Clip | null } } | null;
  // The same-video group read's identities and counts (lib/org/post-detail.ts).
  viewCount: number;
  likeCount: number;
  commentCount: number;
  shareCount: number;
  savedCount: number;
  postedAt: Date;
  unifiedVideoLink: { unifiedVideoId: string } | null;
  markedIrrelevantAt: Date | null;
};

const world = vi.hoisted(() => ({
  seats: [] as Seat[],
  orgs: {} as Record<string, { role: string; orgType: string; brandName: string | null; name: string | null }>,
  members: new Set<string>(),
  rows: [] as Row[],
}));

const mockPrisma = vi.hoisted(() => ({
  brandTeamMember: { findMany: vi.fn(), findFirst: vi.fn() },
  user: { findUnique: vi.fn() },
  brandMembership: { findUnique: vi.fn() },
  platformPost: { findFirst: vi.fn(), findMany: vi.fn(), update: vi.fn() },
}));
vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));

vi.mock("@/lib/community/discord-digest", () => ({
  resolveOrgDiscordConnection: async () => null,
  resolveDigestChannelId: async () => null,
}));

const storage = vi.hoisted(() => ({
  createSignedDownloadUrl: vi.fn(),
  uploadBuffer: vi.fn(),
  deleteStorageObject: vi.fn(),
}));
vi.mock("@/lib/storage", () => storage);

const queue = vi.hoisted(() => ({ enqueueVideoMirror: vi.fn(), enqueueVideoMirrorWarm: vi.fn() }));
vi.mock("@/lib/queue", () => queue);

const mockRateLimit = vi.hoisted(() => vi.fn());
const mockPeekRateLimit = vi.hoisted(() => vi.fn());
vi.mock("@/lib/rate-limit", () => ({
  checkRateLimit: (...args: unknown[]) => mockRateLimit(...args),
  peekRateLimit: (...args: unknown[]) => mockPeekRateLimit(...args),
}));

// The Looter2 single-post fetch (the paid Instagram call). Everything else in
// the module stays real.
const mockLooter2 = vi.hoisted(() => vi.fn());
vi.mock("@/lib/scrape/instagram-inspiration", async () => {
  const actual = await vi.importActual<typeof import("@/lib/scrape/instagram-inspiration")>(
    "@/lib/scrape/instagram-inspiration",
  );
  return {
    ...actual,
    fetchInstagramPostViaRapidApi: (...args: unknown[]) => mockLooter2(...args),
  };
});

import { GET } from "@/app/api/org/members/[creatorId]/posts/[postId]/play/route";
import {
  IG_FORCE_WINDOW_SEC,
  IG_SCRAPE_DAILY_MAX,
  IG_SCRAPE_DAILY_WINDOW_SEC,
  IG_SCRAPE_FAILURE_COOLDOWN_SEC,
  IG_SCRAPE_TRANSIENT_COOLDOWN_SEC,
  IG_SCRAPE_WINDOW_SEC,
  PLAYBACK_SELECT,
} from "@/lib/org/post-playback";
import { Looter2BudgetExhaustedError } from "@/lib/scrape/looter2-budget";

const FRESH_IG = "https://scontent.cdninstagram.com/v/t50/fresh-reel.mp4?oh=abc";

const PRESIGNED = (key: string) =>
  `https://ripple-media.s3.amazonaws.com/${key}?X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Signature=deadbeef`;

const acct = (over: Partial<Account> = {}): Account => ({
  userId: "creator-1",
  username: "francis",
  disconnectedAt: null,
  campaign: null,
  ...over,
});
const live = (storagePath: string): Clip => ({ storagePath, clipsDeletedAt: null });

function row(id: string, over: Partial<Row> = {}): Row {
  return {
    id,
    platform: "TIKTOK",
    platformPostId: `73000${id}`,
    permalinkUrl: null,
    mediaType: "VIDEO",
    mediaUrl: `https://p16-sign.tiktokcdn.com/${id}-thumb.jpeg`,
    mirroredVideoKey: null,
    videoMirrorAttemptedAt: null,
    paymentPerVideoSnapshot: 25,
    account: acct(),
    scheduledPostTarget: null,
    facebookCrosspostTarget: null,
    viewCount: 100,
    likeCount: 10,
    commentCount: 1,
    shareCount: 0,
    savedCount: 0,
    postedAt: new Date("2026-10-20T12:00:00Z"),
    unifiedVideoLink: null,
    markedIrrelevantAt: null,
    ...over,
  };
}

/**
 * Evaluate a PlatformPost `where` the same-video group read and the sibling
 * playback read send. Unknown keys fail closed, like `accountMatches`.
 */
function rowMatches(r: Row, w: Record<string, unknown>): boolean {
  for (const [k, v] of Object.entries(w)) {
    if (k === "connectedAccount") {
      if (!accountMatches(r.account, v as Record<string, unknown>)) return false;
    } else if (k === "id") {
      if (!(v as { in: string[] }).in.includes(r.id)) return false;
    } else if (k === "OR") {
      if (!(v as Record<string, unknown>[]).some((c) => rowMatches(r, c))) return false;
    } else if (k === "platform") {
      if (r.platform !== v) return false;
    } else if (k === "permalinkUrl") {
      if (!r.permalinkUrl?.includes((v as { contains: string }).contains)) return false;
    } else if (k === "unifiedVideoLink") {
      const want = (v as { unifiedVideoId: { in: string[] } }).unifiedVideoId.in;
      if (!r.unifiedVideoLink || !want.includes(r.unifiedVideoLink.unifiedVideoId)) return false;
    } else if (k === "scheduledPostTarget" || k === "facebookCrosspostTarget") {
      const want = (v as { scheduledPostId: { in: string[] } }).scheduledPostId.in;
      const sp = r[k]?.scheduledPostId;
      if (!sp || !want.includes(sp)) return false;
    } else {
      throw new Error(`unmodelled PlatformPost predicate: ${k}`);
    }
  }
  return true;
}

/** Evaluate the ConnectedAccount `where` the route sends. Unknown keys fail closed. */
function accountMatches(a: Account, w: Record<string, unknown>): boolean {
  for (const [k, v] of Object.entries(w)) {
    if (k === "userId") {
      if (a.userId !== v) return false;
    } else if (k === "disconnectedAt") {
      if (v !== null || a.disconnectedAt !== null) return false;
    } else if (k === "OR") {
      if (!(v as Record<string, unknown>[]).some((c) => accountMatches(a, c))) return false;
    } else if (k === "campaignId") {
      if (v !== null || a.campaign !== null) return false;
    } else if (k === "campaign") {
      const want = (v as { brandId: string | null }).brandId;
      if (!a.campaign || a.campaign.brandId !== want) return false;
    } else {
      throw new Error(`unmodelled ConnectedAccount predicate: ${k}`);
    }
  }
  return true;
}

/** Project a row through a Prisma `select` tree (relations by their select). */
function project(src: Record<string, unknown>, select: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(select)) {
    const key = k === "connectedAccount" ? "account" : k;
    const val = src[key];
    if (v === true) out[k] = val;
    else if (v && typeof v === "object") {
      const inner = (v as { select: Record<string, unknown> }).select;
      out[k] = val == null ? null : project(val as Record<string, unknown>, inner);
    }
  }
  return out;
}

function signIn(id: string | null, role = "CREATOR") {
  mockGetServerSession.mockResolvedValue(id ? { user: { id, role } } : null);
}

function req(creatorId: string, postId: string, query = "?orgKind=community&probe=1") {
  return [
    new NextRequest(`http://localhost/api/org/members/${creatorId}/posts/${postId}/play${query}`),
    { params: Promise.resolve({ creatorId, postId }) },
  ] as const;
}

/** Every key in a (nested) prisma select tree. */
function keysOf(sel: unknown, out: string[] = []): string[] {
  if (sel && typeof sel === "object") {
    for (const [k, v] of Object.entries(sel)) {
      out.push(k);
      keysOf(v, out);
    }
  }
  return out;
}

const logSpies: ReturnType<typeof vi.spyOn>[] = [];

/**
 * Lane A's "no paid call, ever" pin, kept for every case whose ruling did not
 * change: false unless a test is ABOUT the 2026-10-25 fetch-and-save path
 * (the Lane B describe, the swept TikTok clip, the select sweep that opens
 * pp-imp and pp-del). While false, the afterEach fails any test in which a
 * mirror job was enqueued or Looter2 was asked.
 */
let paidAllowed = false;

beforeEach(() => {
  vi.clearAllMocks();
  paidAllowed = false;
  world.seats = [];
  world.orgs = {
    "org-c": { role: "BRAND", orgType: "COMMUNITY", brandName: "User Generated Motion", name: null },
    "org-c2": { role: "BRAND", orgType: "COMMUNITY", brandName: "Other Community", name: null },
    "org-b": { role: "BRAND", orgType: "BRAND", brandName: "Acme", name: null },
  };
  world.members = new Set(["org-c|creator-1", "org-c|creator-2", "org-b|creator-1"]);
  world.rows = [
    row("pp-1", {
      scheduledPostTarget: {
        scheduledPost: { video: live("videos/creator-1/posted-cut.mp4"), editedVideo: live("videos/creator-1/editor-cut.mp4") },
      },
    }),
    row("pp-fb", {
      platform: "FACEBOOK",
      facebookCrosspostTarget: { scheduledPost: { video: live("videos/creator-1/fb-cut.mp4") } },
    }),
    row("pp-del", {
      scheduledPostTarget: {
        scheduledPost: { video: { storagePath: "videos/creator-1/old.mp4", clipsDeletedAt: new Date("2026-10-01") } },
      },
    }),
    row("pp-imp", {
      platform: "INSTAGRAM",
      permalinkUrl: "https://www.instagram.com/reel/DAbC/",
      mediaUrl: "https://scontent.cdninstagram.com/v/t51/pp-imp-thumb.jpg",
    }),
    row("pp-fbimp", { platform: "FACEBOOK" }),
    row("pp-yt", { platform: "YOUTUBE" }),
    row("pp-img", {
      platform: "INSTAGRAM",
      mediaType: "IMAGE",
      scheduledPostTarget: { scheduledPost: { video: live("videos/creator-1/never.mp4") } },
    }),
    row("pp-car", { platform: "INSTAGRAM", mediaType: "CAROUSEL" }),
    row("pp-disc", {
      account: acct({ disconnectedAt: new Date("2026-09-01") }),
      scheduledPostTarget: { scheduledPost: { video: live("videos/creator-1/disc.mp4") } },
    }),
    row("pp-b2", {
      account: acct({ campaign: { brandId: "org-b2" } }),
      scheduledPostTarget: { scheduledPost: { video: live("videos/creator-1/b2.mp4") } },
    }),
    row("pp-bown", {
      account: acct({ campaign: { brandId: "org-b" } }),
      scheduledPostTarget: { scheduledPost: { video: live("videos/creator-1/bown.mp4") } },
    }),
  ];

  mockPrisma.brandTeamMember.findMany.mockImplementation(
    async (args: { where: { userId: string; role?: { in?: string[] }; brand?: { orgType?: string } } }) =>
      world.seats
        .filter((s) => s.userId === args.where.userId)
        .filter((s) => (args.where.role?.in ? args.where.role.in.includes(s.role) : true))
        .filter((s) => (args.where.brand?.orgType ? s.orgType === args.where.brand.orgType : true))
        .map((s) => ({ brandId: s.brandId, role: s.role, brand: { orgType: s.orgType } })),
  );
  mockPrisma.user.findUnique.mockImplementation(
    async ({ where }: { where: { id: string } }) => world.orgs[where.id] ?? null,
  );
  mockPrisma.brandMembership.findUnique.mockImplementation(
    async ({ where }: { where: { brandId_creatorId: { brandId: string; creatorId: string } } }) => {
      const k = where.brandId_creatorId;
      return world.members.has(`${k.brandId}|${k.creatorId}`) ? { id: "mem-1" } : null;
    },
  );
  mockPrisma.platformPost.findFirst.mockImplementation(
    async ({ where, select }: { where: { id: string; connectedAccount?: Record<string, unknown> }; select: Record<string, unknown> }) => {
      const r = world.rows.find((x) => x.id === where.id);
      if (!r) return null;
      if (where.connectedAccount && !accountMatches(r.account, where.connectedAccount)) return null;
      return project(r as unknown as Record<string, unknown>, select);
    },
  );
  mockPrisma.platformPost.findMany.mockImplementation(
    async ({ where, select }: { where: Record<string, unknown>; select: Record<string, unknown> }) =>
      world.rows.filter((r) => rowMatches(r, where)).map((r) => project(r as unknown as Record<string, unknown>, select)),
  );
  storage.createSignedDownloadUrl.mockImplementation(async (key: string) => PRESIGNED(key));
  mockRateLimit.mockResolvedValue({ allowed: true, remaining: 10 });
  mockPeekRateLimit.mockResolvedValue({ allowed: true, remaining: 1, retryAfterSec: 0 });
  mockLooter2.mockResolvedValue(null);
  queue.enqueueVideoMirror.mockResolvedValue(true);
  for (const m of ["log", "info", "warn", "error", "debug"] as const) {
    logSpies.push(vi.spyOn(console, m));
  }
});

afterEach(() => {
  // The app writes no storage and no PlatformPost row itself (the worker
  // records the mirror), never deletes, never warms; every mirror job is a
  // PLATFORM_POST job (owner 2026-10-25, moved from Lane A's "no job, ever").
  expect(storage.uploadBuffer).not.toHaveBeenCalled();
  expect(storage.deleteStorageObject).not.toHaveBeenCalled();
  expect(queue.enqueueVideoMirrorWarm).not.toHaveBeenCalled();
  expect(mockPrisma.platformPost.update).not.toHaveBeenCalled();
  for (const [job] of queue.enqueueVideoMirror.mock.calls) {
    expect(job).toMatchObject({ source: "PLATFORM_POST" });
  }
  // Outside the fetch-and-save cases, nothing paid ran at all.
  if (!paidAllowed) {
    expect(queue.enqueueVideoMirror).not.toHaveBeenCalled();
    expect(mockLooter2).not.toHaveBeenCalled();
  }
  // The sibling read never failed quietly behind its own catch.
  const lines = logSpies.flatMap((s) => s.mock.calls).map((c) => JSON.stringify(c));
  expect(lines.filter((l) => l.includes("sibling read failed"))).toEqual([]);
  // And no log line ever carries a signed URL.
  for (const spy of logSpies) {
    for (const call of spy.mock.calls) expect(JSON.stringify(call)).not.toMatch(/X-Amz-/);
    spy.mockRestore();
  }
  logSpies.length = 0;
});

describe("GET play · gate matrix (the post-detail gate, exactly)", () => {
  it("400s a missing, bad or doubled orgKind before any session read", async () => {
    for (const q of ["", "?probe=1", "?orgKind=x&probe=1", "?orgKind=brand&orgKind=community&probe=1"]) {
      const res = await GET(...req("creator-1", "pp-1", q));
      expect(res.status).toBe(400);
    }
    expect(mockGetServerSession).not.toHaveBeenCalled();
    expect(storage.createSignedDownloadUrl).not.toHaveBeenCalled();
  });

  it("no session -> 401, no post read, no presign", async () => {
    signIn(null);
    const res = await GET(...req("creator-1", "pp-1"));
    expect(res.status).toBe(401);
    expect(mockPrisma.platformPost.findFirst).not.toHaveBeenCalled();
    expect(storage.createSignedDownloadUrl).not.toHaveBeenCalled();
  });

  it.each(["EDITOR", "HEAD_EDITOR", "VA"])("a %s seat on the community -> 403, no read, no presign", async (role) => {
    signIn("staff-1");
    world.seats = [{ userId: "staff-1", brandId: "org-c", role, orgType: "COMMUNITY" }];
    const res = await GET(...req("creator-1", "pp-1"));
    expect(res.status).toBe(403);
    expect(mockPrisma.platformPost.findFirst).not.toHaveBeenCalled();
    expect(storage.createSignedDownloadUrl).not.toHaveBeenCalled();
  });

  it("the creator themself, with no seat and with a MANAGER seat -> 403", async () => {
    signIn("creator-1");
    expect((await GET(...req("creator-1", "pp-1"))).status).toBe(403);
    world.seats = [{ userId: "creator-1", brandId: "org-c", role: "MANAGER", orgType: "COMMUNITY" }];
    expect((await GET(...req("creator-1", "pp-1"))).status).toBe(403);
    expect(mockPrisma.platformPost.findFirst).not.toHaveBeenCalled();
    expect(storage.createSignedDownloadUrl).not.toHaveBeenCalled();
  });

  it("another community's leader -> 403", async () => {
    signIn("org-c2", "BRAND");
    const res = await GET(...req("creator-1", "pp-1"));
    expect(res.status).toBe(403);
    expect(mockPrisma.platformPost.findFirst).not.toHaveBeenCalled();
  });

  it("a BRAND org asking with orgKind=community (wider lens) -> 403", async () => {
    signIn("org-b", "BRAND");
    const res = await GET(...req("creator-1", "pp-1", "?orgKind=community&probe=1"));
    expect(res.status).toBe(403);
    expect(mockPrisma.platformPost.findFirst).not.toHaveBeenCalled();
  });

  it("a creator not on the roster, or one who left -> 403", async () => {
    signIn("org-c", "BRAND");
    expect((await GET(...req("creator-9", "pp-1"))).status).toBe(403);
    world.members.delete("org-c|creator-1");
    expect((await GET(...req("creator-1", "pp-1"))).status).toBe(403);
    expect(mockPrisma.platformPost.findFirst).not.toHaveBeenCalled();
    expect(storage.createSignedDownloadUrl).not.toHaveBeenCalled();
  });

  it.each([
    ["another creator in the same org", "creator-2", "pp-1", "?orgKind=community&probe=1", "org-c"],
    ["a disconnected account", "creator-1", "pp-disc", "?orgKind=community&probe=1", "org-c"],
    ["the brand lens, another brand's campaign", "creator-1", "pp-b2", "?orgKind=brand&probe=1", "org-b"],
    ["an unknown post", "creator-1", "pp-nope", "?orgKind=community&probe=1", "org-c"],
  ])("%s -> 404, no presign", async (_label, creatorId, postId, query, org) => {
    signIn(org, "BRAND");
    const res = await GET(...req(creatorId, postId, query));
    expect(res.status).toBe(404);
    expect(storage.createSignedDownloadUrl).not.toHaveBeenCalled();
  });

  it("the community owner reads through the community lens", async () => {
    signIn("org-c", "BRAND");
    const res = await GET(...req("creator-1", "pp-1"));
    expect(res.status).toBe(200);
    expect(mockPrisma.platformPost.findFirst.mock.calls[0][0].where).toEqual({
      id: "pp-1",
      connectedAccount: { userId: "creator-1", disconnectedAt: null },
    });
  });

  it("a MANAGER seat is served, and rate-limited as the signed-in person", async () => {
    signIn("mgr-1");
    world.seats = [{ userId: "mgr-1", brandId: "org-c", role: "MANAGER", orgType: "COMMUNITY" }];
    const res = await GET(...req("creator-1", "pp-1"));
    expect(res.status).toBe(200);
    expect(mockRateLimit).toHaveBeenCalledWith("org-post-video-probe:mgr-1", { maxRequests: 240, windowSec: 60 });
  });

  it("a brand with orgKind=brand reads through the brand lens (the campaign OR clause)", async () => {
    signIn("org-b", "BRAND");
    const res = await GET(...req("creator-1", "pp-bown", "?orgKind=brand&probe=1"));
    expect(res.status).toBe(200);
    expect(mockPrisma.platformPost.findFirst.mock.calls[0][0].where.connectedAccount).toEqual({
      userId: "creator-1",
      disconnectedAt: null,
      OR: [{ campaign: { brandId: "org-b" } }, { campaignId: null }, { campaign: { brandId: null } }],
    });
    expect((await res.json()).state).toBe("playable");
  });
});

describe("GET play · resolution", () => {
  beforeEach(() => signIn("org-c", "BRAND"));

  it("a live clip presigns ONLY the posted cut's storagePath; probe 200 carries the url, no-store", async () => {
    const res = await GET(...req("creator-1", "pp-1"));
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("private, no-store");
    expect(await res.json()).toEqual({
      state: "playable",
      reason: "source-clip",
      url: PRESIGNED("videos/creator-1/posted-cut.mp4"),
    });
    expect(storage.createSignedDownloadUrl).toHaveBeenCalledTimes(1);
    expect(storage.createSignedDownloadUrl).toHaveBeenCalledWith("videos/creator-1/posted-cut.mp4");
  });

  it("without probe=1 a live clip 302s to the bytes with Cache-Control: private, no-store", async () => {
    const res = await GET(...req("creator-1", "pp-1", "?orgKind=community"));
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe(PRESIGNED("videos/creator-1/posted-cut.mp4"));
    expect(res.headers.get("cache-control")).toBe("private, no-store");
    expect(mockRateLimit).toHaveBeenCalledWith("org-post-video-play:org-c", { maxRequests: 60, windowSec: 60 });
  });

  it("a Facebook crosspost resolves through facebookCrosspostTarget", async () => {
    const body = await (await GET(...req("creator-1", "pp-fb"))).json();
    expect(body).toMatchObject({ state: "playable", reason: "source-clip" });
    expect(storage.createSignedDownloadUrl).toHaveBeenCalledWith("videos/creator-1/fb-cut.mp4");
  });

  // Moved to the 2026-10-25 ruling: a swept TikTok clip is still never
  // presigned, and now falls through to the TikTok mirror path (preparing)
  // instead of a dead "source-clip-deleted". That reason survives for a
  // platform with no provider path (SNAPCHAT), below.
  it("a swept clip (clipsDeletedAt set) is never presigned; a TikTok post falls through to the mirror", async () => {
    paidAllowed = true;
    expect(await (await GET(...req("creator-1", "pp-del"))).json()).toEqual({
      state: "preparing",
      reason: "tiktok-mirror-pending",
    });
    expect(storage.createSignedDownloadUrl).not.toHaveBeenCalled();
    expect(queue.enqueueVideoMirror).toHaveBeenCalledWith({
      videoId: "pp-del",
      source: "PLATFORM_POST",
      pageUrl: "https://www.tiktok.com/@francis/video/73000pp-del",
      strategy: "yt-dlp",
    });
  });

  it("a swept clip on a platform with no provider path is unavailable (source-clip-deleted), bare 503", async () => {
    world.rows.push(
      row("pp-snap-del", {
        platform: "SNAPCHAT",
        scheduledPostTarget: {
          scheduledPost: { video: { storagePath: "videos/creator-1/snap.mp4", clipsDeletedAt: new Date("2026-10-01") } },
        },
      }),
    );
    expect(await (await GET(...req("creator-1", "pp-snap-del"))).json()).toEqual({
      state: "unavailable",
      reason: "source-clip-deleted",
    });
    expect((await GET(...req("creator-1", "pp-snap-del", "?orgKind=community"))).status).toBe(503);
    expect(storage.createSignedDownloadUrl).not.toHaveBeenCalled();
    expect(queue.enqueueVideoMirror).not.toHaveBeenCalled();
    expect(mockLooter2).not.toHaveBeenCalled();
  });

  // Moved to the 2026-10-25 ruling: pp-imp (an imported INSTAGRAM post) now
  // plays through Looter2 (see "Lane B" below); "no-source-video" survives for
  // an imported post on a platform with no provider path.
  it("an imported post with no target and no provider path is unavailable (no-source-video)", async () => {
    world.rows.push(row("pp-snap", { platform: "SNAPCHAT" }));
    expect(await (await GET(...req("creator-1", "pp-snap"))).json()).toEqual({
      state: "unavailable",
      reason: "no-source-video",
    });
    expect(storage.createSignedDownloadUrl).not.toHaveBeenCalled();
    expect(mockLooter2).not.toHaveBeenCalled();
    expect(queue.enqueueVideoMirror).not.toHaveBeenCalled();
  });

  it("an imported FACEBOOK post is unsupported (no recovery path); bare -> 501", async () => {
    expect(await (await GET(...req("creator-1", "pp-fbimp"))).json()).toEqual({
      state: "unsupported",
      reason: "no-playable-media-for-FACEBOOK",
    });
    expect((await GET(...req("creator-1", "pp-fbimp", "?orgKind=community"))).status).toBe(501);
    // No paid path exists for Facebook: nothing fetched, nothing enqueued.
    expect(mockLooter2).not.toHaveBeenCalled();
    expect(queue.enqueueVideoMirror).not.toHaveBeenCalled();
  });

  it("an imported YOUTUBE post is unsupported (the slideout plays it through the iframe instead)", async () => {
    expect(await (await GET(...req("creator-1", "pp-yt"))).json()).toEqual({
      state: "unsupported",
      reason: "no-playable-media-for-YOUTUBE",
    });
  });

  it.each(["pp-img", "pp-car"])("a still (%s) is not-a-video and never presigned, even with a clip", async (id) => {
    expect(await (await GET(...req("creator-1", id))).json()).toEqual({
      state: "unsupported",
      reason: "not-a-video",
    });
    expect(storage.createSignedDownloadUrl).not.toHaveBeenCalled();
  });

  it("a presign failure is unavailable and logs no URL", async () => {
    storage.createSignedDownloadUrl.mockRejectedValueOnce(
      new Error(`fetch failed for ${PRESIGNED("videos/creator-1/posted-cut.mp4")}`),
    );
    expect(await (await GET(...req("creator-1", "pp-1"))).json()).toEqual({
      state: "unavailable",
      reason: "presign-failed",
    });
    const warned = logSpies.flatMap((s) => s.mock.calls).map((c) => JSON.stringify(c));
    expect(warned.some((w) => w.includes("pp-1"))).toBe(true);
    // afterEach asserts none of them carries X-Amz-.
  });

  it("over the rate limit -> 429 before any post read", async () => {
    mockRateLimit.mockResolvedValueOnce({ allowed: false, remaining: 0, retryAfterSec: 30 });
    const res = await GET(...req("creator-1", "pp-1"));
    expect(res.status).toBe(429);
    expect(mockPrisma.platformPost.findFirst).not.toHaveBeenCalled();
    expect(storage.createSignedDownloadUrl).not.toHaveBeenCalled();
  });
});

describe("GET play · money-free, email-free, thumbnail-free", () => {
  it("the playback select names no money, email, token or mediaUrl column, and never editedVideo", () => {
    const keys = keysOf(PLAYBACK_SELECT);
    expect(keys.join(" ")).not.toMatch(/email|earn|pay|override|accessToken|mediaUrl|editedVideo/i);
    expect(keys).toContain("clipsDeletedAt");
  });

  it("the route sends exactly PLAYBACK_SELECT, and no body carries mediaUrl or a money/email word", async () => {
    paidAllowed = true; // pp-del (TikTok) enqueues, pp-imp (Instagram) asks Looter2
    signIn("org-c", "BRAND");
    for (const id of ["pp-1", "pp-fb", "pp-del", "pp-imp", "pp-fbimp", "pp-img"]) {
      const res = await GET(...req("creator-1", id));
      const text = JSON.stringify(await res.json());
      expect(text).not.toMatch(/email|earn|pay|override|accessToken|tiktokcdn|thumb/i);
    }
    for (const [args] of mockPrisma.platformPost.findFirst.mock.calls) {
      expect(args.select).toBe(PLAYBACK_SELECT);
    }
  });
});

// ── Lane B: owner 2026-10-25, "Yes, fetch and save (Recommended)" ───────────
// "One paid call per post, the first time a coach opens it, within the
// existing daily caps." Every case counts the paid calls (mockLooter2 for
// Instagram, enqueueVideoMirror jobs for TikTok) and the rate-limit keys.
describe("GET play · Lane B fetch and save (one paid call per post)", () => {
  /** An in-memory sliding window: each key admits `maxRequests` calls, then refuses. */
  const hits = new Map<string, number>();
  const rlKeys = () => mockRateLimit.mock.calls.map(([k]) => k as string);

  beforeEach(() => {
    paidAllowed = true;
    signIn("org-c", "BRAND");
    hits.clear();
    mockRateLimit.mockImplementation(async (key: string, opts: { maxRequests: number }) => {
      const n = (hits.get(key) ?? 0) + 1;
      if (n > opts.maxRequests) return { allowed: false, remaining: 0, retryAfterSec: 30 };
      hits.set(key, n);
      return { allowed: true, remaining: opts.maxRequests - n, retryAfterSec: 0 };
    });
    // The non-consuming read of the same window.
    mockPeekRateLimit.mockImplementation(async (key: string, opts: { maxRequests: number }) =>
      (hits.get(key) ?? 0) >= opts.maxRequests
        ? { allowed: false, remaining: 0, retryAfterSec: 30 }
        : { allowed: true, remaining: opts.maxRequests - (hits.get(key) ?? 0), retryAfterSec: 0 },
    );
    world.rows.push(
      row("pp-mir", { platform: "INSTAGRAM", permalinkUrl: "https://www.instagram.com/reel/MIR/", mirroredVideoKey: "inspiration/videos/PLATFORM_POST/pp-mir.mp4" }),
      row("pp-ttmir", { mirroredVideoKey: "inspiration/videos/PLATFORM_POST/pp-ttmir.mp4" }),
      row("pp-tt", { platformPostId: "7301234567890" }),
      row("pp-tt-nohandle", { platformPostId: "7301234567891", account: acct({ username: "" }) }),
      row("pp-ignum", { platform: "INSTAGRAM", platformPostId: "17890000000000000" }),
      row("pp-igcode", { platform: "INSTAGRAM", platformPostId: "DXyZ12_ab" }),
    );
  });

  it("a mirror hit presigns OUR key (origin mirror): zero RapidAPI calls, no job", async () => {
    for (const id of ["pp-mir", "pp-ttmir"]) {
      expect(await (await GET(...req("creator-1", id))).json()).toEqual({
        state: "playable",
        reason: "mirror",
        url: PRESIGNED(`inspiration/videos/PLATFORM_POST/${id}.mp4`),
      });
    }
    expect(mockLooter2).not.toHaveBeenCalled();
    expect(queue.enqueueVideoMirror).not.toHaveBeenCalled();
    expect(rlKeys().some((k) => k.startsWith("org-post-video-scrape:"))).toBe(false);
  });

  it("a mirror presign failure answers unavailable and never falls through to a paid call", async () => {
    storage.createSignedDownloadUrl.mockRejectedValueOnce(new Error("s3 blip"));
    expect(await (await GET(...req("creator-1", "pp-mir"))).json()).toEqual({
      state: "unavailable",
      reason: "presign-failed",
    });
    expect(mockLooter2).not.toHaveBeenCalled();
    expect(queue.enqueueVideoMirror).not.toHaveBeenCalled();
  });

  it("a live clip still wins over a mirror key and over everything paid: no job, no RapidAPI", async () => {
    const r = world.rows.find((x) => x.id === "pp-1")!;
    r.mirroredVideoKey = "inspiration/videos/PLATFORM_POST/pp-1.mp4";
    expect(await (await GET(...req("creator-1", "pp-1", "?orgKind=community&probe=1&retry=1"))).json()).toEqual({
      state: "playable",
      reason: "source-clip",
      url: PRESIGNED("videos/creator-1/posted-cut.mp4"),
    });
    expect(storage.createSignedDownloadUrl).toHaveBeenCalledTimes(1);
    expect(mockLooter2).not.toHaveBeenCalled();
    expect(queue.enqueueVideoMirror).not.toHaveBeenCalled();
  });

  it("Instagram first play: ONE Looter2 call (permalink, interactive tier), refreshed, exactly one PLATFORM_POST job", async () => {
    mockLooter2.mockResolvedValueOnce({ mediaUrl: FRESH_IG });
    const res = await GET(...req("creator-1", "pp-imp"));
    expect(res.headers.get("cache-control")).toBe("private, no-store");
    expect(await res.json()).toEqual({ state: "playable", reason: "refreshed", url: FRESH_IG });
    expect(mockLooter2).toHaveBeenCalledTimes(1);
    expect(mockLooter2).toHaveBeenCalledWith("https://www.instagram.com/reel/DAbC/", { tier: "interactive" });
    expect(queue.enqueueVideoMirror).toHaveBeenCalledTimes(1);
    expect(queue.enqueueVideoMirror).toHaveBeenCalledWith({
      videoId: "pp-imp",
      source: "PLATFORM_POST",
      sourceUrl: FRESH_IG,
    });
    // The stored thumbnail is never treated as the video, and never cached over.
    expect(JSON.stringify(queue.enqueueVideoMirror.mock.calls)).not.toMatch(/thumb/);
    expect(rlKeys()).toContain("org-post-video-scrape:pp-imp");
  });

  it("a second open before the mirror lands shares the first call: preparing, zero further RapidAPI", async () => {
    mockLooter2.mockResolvedValueOnce({ mediaUrl: FRESH_IG });
    await GET(...req("creator-1", "pp-imp"));
    // Another coach, the player's own poll, a re-open: the per-post window is spent.
    signIn("mgr-1");
    world.seats = [{ userId: "mgr-1", brandId: "org-c", role: "MANAGER", orgType: "COMMUNITY" }];
    for (let i = 0; i < 3; i++) {
      expect(await (await GET(...req("creator-1", "pp-imp"))).json()).toEqual({
        state: "preparing",
        reason: "instagram-mirror-pending",
      });
    }
    expect(mockLooter2).toHaveBeenCalledTimes(1);
    expect(queue.enqueueVideoMirror).toHaveBeenCalledTimes(1);
    expect(mockRateLimit).toHaveBeenCalledWith("org-post-video-scrape:pp-imp", {
      maxRequests: 1,
      windowSec: IG_SCRAPE_WINDOW_SEC,
      failClosed: true,
    });
    // Once the worker records the key, the next poll is free.
    world.rows.find((x) => x.id === "pp-imp")!.mirroredVideoKey = "inspiration/videos/PLATFORM_POST/pp-imp.mp4";
    expect((await (await GET(...req("creator-1", "pp-imp"))).json()).reason).toBe("mirror");
    expect(mockLooter2).toHaveBeenCalledTimes(1);
  });

  // Moved to the fix ruling (verifier, spend lens): a failed fetch used to
  // leave only the 10-minute slot (an ordinary re-open answered `preparing`
  // forever, then paid again in the next window). It now records a per-post
  // failure marker: re-opens answer the honest terminal reason, and Retry buys
  // one forced call whose success enqueues a FORCED mirror job.
  // Moved again, owner 2026-10-29 (lane 6, item e): budget exhaustion is
  // TRANSIENT, so its marker is the 1h one, not the 24h one.
  it("Looter2 budget exhausted -> unavailable, no job; re-opens make no call; Retry spends once and mirrors", async () => {
    mockLooter2.mockRejectedValueOnce(new Looter2BudgetExhaustedError("interactive", 7500, 7500));
    expect(await (await GET(...req("creator-1", "pp-imp"))).json()).toEqual({
      state: "unavailable",
      reason: "scrape-budget-exhausted",
    });
    expect(queue.enqueueVideoMirror).not.toHaveBeenCalled();
    expect(mockRateLimit).toHaveBeenCalledWith("org-post-video-scrape-transient:pp-imp", {
      maxRequests: 1,
      windowSec: IG_SCRAPE_TRANSIENT_COOLDOWN_SEC,
    });
    expect(rlKeys()).not.toContain("org-post-video-scrape-failed:pp-imp");
    expect(await (await GET(...req("creator-1", "pp-imp"))).json()).toEqual({
      state: "unavailable",
      reason: "instagram-scrape-failed",
    });
    expect(mockLooter2).toHaveBeenCalledTimes(1);
    mockLooter2.mockResolvedValueOnce({ mediaUrl: FRESH_IG });
    expect((await (await GET(...req("creator-1", "pp-imp", "?orgKind=community&probe=1&retry=1"))).json()).state).toBe(
      "playable",
    );
    expect(mockLooter2).toHaveBeenCalledTimes(2);
    expect(queue.enqueueVideoMirror.mock.calls).toEqual([
      [{ videoId: "pp-imp", source: "PLATFORM_POST", sourceUrl: FRESH_IG }, { force: true }],
    ]);
  });

  // Moved to the ruling of 2026-10-29 (lane 6, item e): an ambiguous null is
  // TRANSIENT, so it locks the post through the 1h marker (was the 24h one);
  // route.spend.test.ts walks the clock past that hour.
  it("a null scrape locks the post (transient, 1h): a re-open after the 10-minute window makes NO further call", async () => {
    // mockLooter2 resolves null (ambiguous: deleted, private or a provider
    // blip; the reason names the key's presence, which varies by environment).
    expect(await (await GET(...req("creator-1", "pp-imp"))).json()).toEqual({
      state: "unavailable",
      reason: expect.stringMatching(/^(ambiguous-null-scrape|no-rapidapi-key)$/),
    });
    hits.delete("org-post-video-scrape:pp-imp"); // the 10-minute window has passed
    for (let i = 0; i < 4; i++) {
      expect(await (await GET(...req("creator-1", "pp-imp"))).json()).toEqual({
        state: "unavailable",
        reason: "instagram-scrape-failed",
      });
    }
    expect(mockLooter2).toHaveBeenCalledTimes(1);
    expect(queue.enqueueVideoMirror).not.toHaveBeenCalled();
    // A forced Retry that fails again is recorded again and still enqueues nothing.
    await GET(...req("creator-1", "pp-imp", "?orgKind=community&probe=1&retry=1"));
    expect(mockLooter2).toHaveBeenCalledTimes(2);
    expect(queue.enqueueVideoMirror).not.toHaveBeenCalled();
    expect(rlKeys().filter((k) => k === "org-post-video-scrape-transient:pp-imp")).toHaveLength(2);
    expect(rlKeys()).not.toContain("org-post-video-scrape-failed:pp-imp");
    // and the next ordinary open is still refused without a call.
    expect((await (await GET(...req("creator-1", "pp-imp"))).json()).reason).toBe("instagram-scrape-failed");
    expect(mockLooter2).toHaveBeenCalledTimes(2);
  });

  it("retry=1 with nothing failed is an ordinary open: 12 Retry probes from one coach cost ONE Looter2 call", async () => {
    mockLooter2.mockResolvedValue({ mediaUrl: FRESH_IG });
    const states: string[] = [];
    for (let i = 0; i < 12; i++) {
      states.push((await (await GET(...req("creator-1", "pp-imp", "?orgKind=community&probe=1&retry=1"))).json()).state);
    }
    expect(states[0]).toBe("playable");
    expect(states.slice(1).every((x) => x === "preparing")).toBe(true);
    expect(mockLooter2).toHaveBeenCalledTimes(1);
    expect(queue.enqueueVideoMirror.mock.calls).toEqual([
      [{ videoId: "pp-imp", source: "PLATFORM_POST", sourceUrl: FRESH_IG }],
    ]);
    // No Retry override was consulted: nothing had failed.
    expect(rlKeys().some((k) => k.includes("force"))).toBe(false);
  });

  it("three coaches mashing Retry on one post inside the cooldown cost ONE Looter2 call and ONE forced job", async () => {
    world.rows.find((x) => x.id === "pp-imp")!.videoMirrorAttemptedAt = new Date(Date.now() - 60 * 60 * 1000);
    mockLooter2.mockResolvedValue({ mediaUrl: FRESH_IG });
    world.seats = ["mgr-1", "mgr-2"].map((userId) => ({ userId, brandId: "org-c", role: "MANAGER", orgType: "COMMUNITY" as const }));
    const states: string[] = [];
    for (const who of ["org-c", "mgr-1", "mgr-2"]) {
      signIn(who, who === "org-c" ? "BRAND" : "CREATOR");
      for (let i = 0; i < 4; i++) {
        states.push((await (await GET(...req("creator-1", "pp-imp", "?orgKind=community&probe=1&retry=1"))).json()).state);
      }
    }
    expect(states.filter((x) => x === "playable")).toHaveLength(1);
    expect(states.filter((x) => x === "unavailable")).toHaveLength(11);
    expect(mockLooter2).toHaveBeenCalledTimes(1);
    expect(queue.enqueueVideoMirror.mock.calls).toEqual([
      [{ videoId: "pp-imp", source: "PLATFORM_POST", sourceUrl: FRESH_IG }, { force: true }],
    ]);
    expect(mockRateLimit).toHaveBeenCalledWith("org-post-video-scrape-force:pp-imp", {
      maxRequests: 1,
      windowSec: IG_FORCE_WINDOW_SEC,
      failClosed: true,
    });
  });

  it("a Redis outage never spends: every Instagram spend slot fails closed (opens and Retries alike)", async () => {
    // The real limiter on a Redis error: deny when failClosed, else allow.
    mockRateLimit.mockImplementation(async (_key: string, opts: { failClosed?: boolean; maxRequests: number }) =>
      opts.failClosed
        ? { allowed: false, remaining: 0, retryAfterSec: 60 }
        : { allowed: true, remaining: opts.maxRequests, retryAfterSec: 0 },
    );
    mockPeekRateLimit.mockResolvedValue({ allowed: true, remaining: 1, retryAfterSec: 0 });
    mockLooter2.mockResolvedValue({ mediaUrl: FRESH_IG });
    for (const q of ["?orgKind=community&probe=1", "?orgKind=community&probe=1&retry=1"]) {
      expect((await (await GET(...req("creator-1", "pp-imp", q))).json()).state).toBe("preparing");
    }
    world.rows.find((x) => x.id === "pp-imp")!.videoMirrorAttemptedAt = new Date(Date.now() - 60 * 60 * 1000);
    expect((await (await GET(...req("creator-1", "pp-imp", "?orgKind=community&probe=1&retry=1"))).json()).state).toBe(
      "unavailable",
    );
    expect(mockLooter2).not.toHaveBeenCalled();
    expect(queue.enqueueVideoMirror).not.toHaveBeenCalled();
    for (const [key, opts] of mockRateLimit.mock.calls as [string, { failClosed?: boolean }][]) {
      if (/^org-post-video-(scrape|scrape-force|scrape-day|mirror-force):/.test(key)) expect(opts.failClosed).toBe(true);
    }
  });

  it("Instagram with no constructible post URL (numeric Graph id, no permalink) -> unsupported missing-post-url, no call", async () => {
    expect(await (await GET(...req("creator-1", "pp-ignum"))).json()).toEqual({
      state: "unsupported",
      reason: "missing-post-url",
    });
    expect(mockLooter2).not.toHaveBeenCalled();
    expect(rlKeys().some((k) => k.startsWith("org-post-video-scrape:"))).toBe(false);
  });

  it("Instagram with a shortcode id and no permalink constructs the reel URL for Looter2", async () => {
    mockLooter2.mockResolvedValueOnce({ mediaUrl: FRESH_IG });
    expect((await (await GET(...req("creator-1", "pp-igcode"))).json()).state).toBe("playable");
    expect(mockLooter2).toHaveBeenCalledWith("https://www.instagram.com/reel/DXyZ12_ab/", { tier: "interactive" });
  });

  // Moved to the fix ruling (verifier, spend lens): the forced success used
  // to enqueue NO job (the cooldown predicate refused it), so every Retry paid
  // again and the post never got its S3 copy. It now enqueues ONE forced job.
  it("Instagram inside the 24h mirror-failure cooldown: no call; Retry spends once and enqueues ONE forced mirror", async () => {
    world.rows.find((x) => x.id === "pp-imp")!.videoMirrorAttemptedAt = new Date(Date.now() - 60 * 60 * 1000);
    expect(await (await GET(...req("creator-1", "pp-imp"))).json()).toEqual({
      state: "unavailable",
      reason: "instagram-mirror-failed",
    });
    expect(mockLooter2).not.toHaveBeenCalled();

    mockLooter2.mockResolvedValueOnce({ mediaUrl: FRESH_IG });
    expect(await (await GET(...req("creator-1", "pp-imp", "?orgKind=community&probe=1&retry=1"))).json()).toEqual({
      state: "playable",
      reason: "refreshed",
      url: FRESH_IG,
    });
    expect(mockLooter2).toHaveBeenCalledTimes(1);
    expect(mockRateLimit).toHaveBeenCalledWith("org-post-video-mirror-force:org-c", {
      maxRequests: 10,
      windowSec: 60,
      failClosed: true,
    });
    expect(queue.enqueueVideoMirror.mock.calls).toEqual([
      [{ videoId: "pp-imp", source: "PLATFORM_POST", sourceUrl: FRESH_IG }, { force: true }],
    ]);
    // A second Retry inside the force window: no call, the terminal answer.
    expect(await (await GET(...req("creator-1", "pp-imp", "?orgKind=community&probe=1&retry=1"))).json()).toEqual({
      state: "unavailable",
      reason: "instagram-mirror-failed",
    });
    expect(mockLooter2).toHaveBeenCalledTimes(1);
  });

  it("TikTok: preparing + ONE yt-dlp job with the tiktok.com page URL; bare -> 202", async () => {
    expect(await (await GET(...req("creator-1", "pp-tt"))).json()).toEqual({
      state: "preparing",
      reason: "tiktok-mirror-pending",
    });
    expect(queue.enqueueVideoMirror).toHaveBeenCalledTimes(1);
    expect(queue.enqueueVideoMirror).toHaveBeenCalledWith({
      videoId: "pp-tt",
      source: "PLATFORM_POST",
      pageUrl: "https://www.tiktok.com/@francis/video/7301234567890",
      strategy: "yt-dlp",
    });
    const bare = await GET(...req("creator-1", "pp-tt", "?orgKind=community"));
    expect(bare.status).toBe(202);
    expect(bare.headers.get("cache-control")).toBe("private, no-store");
    expect(mockLooter2).not.toHaveBeenCalled();
  });

  it("TikTok polls re-send the IDENTICAL payload (one deterministic jobId; route.spend.test proves the collapse)", async () => {
    for (let i = 0; i < 5; i++) await GET(...req("creator-1", "pp-tt"));
    const payloads = queue.enqueueVideoMirror.mock.calls.map((c) => JSON.stringify(c));
    expect(new Set(payloads).size).toBe(1);
    // Never the force namespace on an ordinary poll.
    expect(queue.enqueueVideoMirror.mock.calls.every((c) => c.length === 1)).toBe(true);
  });

  it("TikTok with no handle (no constructible page URL) -> unavailable missing-post-url, no job", async () => {
    expect(await (await GET(...req("creator-1", "pp-tt-nohandle"))).json()).toEqual({
      state: "unavailable",
      reason: "missing-post-url",
    });
    expect(queue.enqueueVideoMirror).not.toHaveBeenCalled();
  });

  it("TikTok inside the cooldown: tiktok-mirror-failed, no job; retry=1 forces at most 10 a minute", async () => {
    world.rows.find((x) => x.id === "pp-tt")!.videoMirrorAttemptedAt = new Date(Date.now() - 60 * 60 * 1000);
    expect(await (await GET(...req("creator-1", "pp-tt"))).json()).toEqual({
      state: "unavailable",
      reason: "tiktok-mirror-failed",
    });
    expect(queue.enqueueVideoMirror).not.toHaveBeenCalled();

    const answers: string[] = [];
    for (let i = 0; i < 12; i++) {
      answers.push((await (await GET(...req("creator-1", "pp-tt", "?orgKind=community&probe=1&retry=1"))).json()).state);
    }
    expect(answers.filter((a) => a === "preparing")).toHaveLength(10);
    expect(answers.slice(10)).toEqual(["unavailable", "unavailable"]);
    expect(queue.enqueueVideoMirror).toHaveBeenCalledTimes(10);
    for (const call of queue.enqueueVideoMirror.mock.calls) {
      expect(call).toEqual([
        { videoId: "pp-tt", source: "PLATFORM_POST", pageUrl: "https://www.tiktok.com/@francis/video/7301234567890", strategy: "yt-dlp" },
        { force: true },
      ]);
    }
    expect(rlKeys().filter((k) => k === "org-post-video-mirror-force:org-c")).toHaveLength(12);
  });
});

// ── Lane 6: owner 2026-10-29, "it doesn't allow me to play the video" ───────
// The Videos card opens a video's most-viewed copy, often Facebook's, which
// has no path to bytes. The answer now comes from the SAME video's other
// copies in the SAME lens: free first, then TikTok, then Instagram, with at
// most one paid attempt per request.
describe("GET play · sibling fallback (one video, any copy, same lens)", () => {
  const hits = new Map<string, number>();
  const rlKeys = () => mockRateLimit.mock.calls.map(([k]) => k as string);
  const swept = (path: string): Clip => ({ storagePath: path, clipsDeletedAt: new Date("2026-10-01") });
  const MIRROR = (id: string) => `inspiration/videos/PLATFORM_POST/${id}.mp4`;

  /** One Ripple post (sp-1) that went out to Facebook, TikTok and Instagram; every clip swept. */
  function video(over: { tt?: Partial<Row>; ig?: Partial<Row>; fb?: Partial<Row> } = {}) {
    world.rows.push(
      row("v-fb", {
        platform: "FACEBOOK",
        viewCount: 9000, // the most-viewed copy: what the Videos card opens
        facebookCrosspostTarget: { scheduledPostId: "sp-1", scheduledPost: { video: swept("videos/creator-1/sp1.mp4") } },
        ...over.fb,
      }),
      row("v-tt", {
        platformPostId: "7302000000001",
        scheduledPostTarget: { scheduledPostId: "sp-1", scheduledPost: { video: swept("videos/creator-1/sp1.mp4") } },
        ...over.tt,
      }),
      row("v-ig", {
        platform: "INSTAGRAM",
        permalinkUrl: "https://www.instagram.com/reel/SIBIG/",
        scheduledPostTarget: { scheduledPostId: "sp-1", scheduledPost: { video: swept("videos/creator-1/sp1.mp4") } },
        ...over.ig,
      }),
    );
  }
  const drop = (id: string) => {
    world.rows = world.rows.filter((r) => r.id !== id);
  };
  const playLines = () =>
    logSpies
      .flatMap((s) => s.mock.calls)
      .map((c) => String(c[0]))
      .filter((l) => l.startsWith("[org-post-play] post="));

  beforeEach(() => {
    signIn("org-c", "BRAND");
    hits.clear();
    mockRateLimit.mockImplementation(async (key: string, opts: { maxRequests: number }) => {
      const n = (hits.get(key) ?? 0) + 1;
      if (n > opts.maxRequests) return { allowed: false, remaining: 0, retryAfterSec: 30 };
      hits.set(key, n);
      return { allowed: true, remaining: opts.maxRequests - n, retryAfterSec: 0 };
    });
    mockPeekRateLimit.mockImplementation(async (key: string, opts: { maxRequests: number }) =>
      (hits.get(key) ?? 0) >= opts.maxRequests
        ? { allowed: false, remaining: 0, retryAfterSec: 30 }
        : { allowed: true, remaining: opts.maxRequests - (hits.get(key) ?? 0), retryAfterSec: 0 },
    );
  });

  it("Facebook opened, its TikTok copy mirrored: plays that mirror FREE, names playedPostId, zero paid calls", async () => {
    video({ tt: { mirroredVideoKey: MIRROR("v-tt") } });
    expect(await (await GET(...req("creator-1", "v-fb"))).json()).toEqual({
      state: "playable",
      reason: "mirror",
      url: PRESIGNED(MIRROR("v-tt")),
      playedPostId: "v-tt",
    });
    const bare = await GET(...req("creator-1", "v-fb", "?orgKind=community"));
    expect(bare.status).toBe(302);
    expect(bare.headers.get("location")).toBe(PRESIGNED(MIRROR("v-tt")));
    // paidAllowed stays false: the afterEach fails on any job or Looter2 call.
    expect(rlKeys().some((k) => k.startsWith("org-post-video-scrape"))).toBe(false);
  });

  it("Facebook opened, its TikTok copy unmirrored: preparing on the TikTok copy's job; Looter2 never asked", async () => {
    paidAllowed = true;
    video();
    expect(await (await GET(...req("creator-1", "v-fb"))).json()).toEqual({
      state: "preparing",
      reason: "tiktok-mirror-pending",
      playedPostId: "v-tt",
    });
    expect(queue.enqueueVideoMirror.mock.calls).toEqual([
      [{ videoId: "v-tt", source: "PLATFORM_POST", pageUrl: "https://www.tiktok.com/@francis/video/7302000000001", strategy: "yt-dlp" }],
    ]);
    expect(mockLooter2).not.toHaveBeenCalled();
    // The worker records the key: the next poll of the SAME Facebook post plays it free.
    world.rows.find((r) => r.id === "v-tt")!.mirroredVideoKey = MIRROR("v-tt");
    expect((await (await GET(...req("creator-1", "v-fb"))).json()).reason).toBe("mirror");
    expect(queue.enqueueVideoMirror).toHaveBeenCalledTimes(1);
  });

  it("Facebook opened, TikTok copy in its cooldown: falls to the Instagram copy, ONE Looter2 call on ITS guards", async () => {
    paidAllowed = true;
    video({ tt: { videoMirrorAttemptedAt: new Date(Date.now() - 60 * 60 * 1000) } });
    mockLooter2.mockResolvedValueOnce({ mediaUrl: FRESH_IG });
    expect(await (await GET(...req("creator-1", "v-fb"))).json()).toEqual({
      state: "playable",
      reason: "refreshed",
      url: FRESH_IG,
      playedPostId: "v-ig",
    });
    expect(mockLooter2).toHaveBeenCalledTimes(1);
    expect(mockLooter2).toHaveBeenCalledWith("https://www.instagram.com/reel/SIBIG/", { tier: "interactive" });
    expect(queue.enqueueVideoMirror.mock.calls).toEqual([[{ videoId: "v-ig", source: "PLATFORM_POST", sourceUrl: FRESH_IG }]]);
    expect(rlKeys()).toContain("org-post-video-scrape:v-ig");
    expect(rlKeys()).toContain("org-post-video-scrape-day:v-ig");
    expect(rlKeys().some((k) => k.endsWith(":v-fb"))).toBe(false);
  });

  it("ONE paid attempt per request: two failing Instagram copies cost one call per request, each on its own lockout", async () => {
    paidAllowed = true;
    video();
    drop("v-tt");
    world.rows.push(
      row("v-ig2", {
        platform: "INSTAGRAM",
        permalinkUrl: "https://www.instagram.com/reel/SIBIG2/",
        scheduledPostTarget: { scheduledPostId: "sp-1", scheduledPost: { video: swept("videos/creator-1/sp1.mp4") } },
      }),
    );
    // mockLooter2 resolves null: an ambiguous, transient failure.
    const first = await (await GET(...req("creator-1", "v-fb"))).json();
    expect(mockLooter2).toHaveBeenCalledTimes(1);
    // Facebook's own answer is a dead end, so the sibling's retryable one is answered.
    expect(first).toMatchObject({ state: "unavailable" });
    const second = await (await GET(...req("creator-1", "v-fb"))).json();
    expect(mockLooter2).toHaveBeenCalledTimes(2);
    expect(second.playedPostId).not.toBe(first.playedPostId);
    expect(await (await GET(...req("creator-1", "v-fb"))).json()).toMatchObject({
      state: "unavailable",
      reason: "instagram-scrape-failed",
    });
    expect(mockLooter2).toHaveBeenCalledTimes(2);
    expect(rlKeys().filter((k) => k.startsWith("org-post-video-scrape-transient:")).sort()).toEqual([
      "org-post-video-scrape-transient:v-ig",
      "org-post-video-scrape-transient:v-ig2",
    ]);
  });

  it("a copy OUTSIDE the lens is never played: a disconnected account's and another creator's mirrored copies", async () => {
    video();
    drop("v-tt");
    drop("v-ig");
    world.rows.push(
      row("v-tt-disc", {
        account: acct({ disconnectedAt: new Date("2026-09-01") }),
        mirroredVideoKey: MIRROR("v-tt-disc"),
        scheduledPostTarget: { scheduledPostId: "sp-1", scheduledPost: { video: swept("videos/creator-1/sp1.mp4") } },
      }),
      row("v-tt-other", {
        account: acct({ userId: "creator-2" }),
        mirroredVideoKey: MIRROR("v-tt-other"),
        scheduledPostTarget: { scheduledPostId: "sp-1", scheduledPost: { video: swept("videos/creator-1/sp1.mp4") } },
      }),
    );
    expect(await (await GET(...req("creator-1", "v-fb"))).json()).toEqual({
      state: "unsupported",
      reason: "no-playable-media-for-FACEBOOK",
    });
    expect(storage.createSignedDownloadUrl).not.toHaveBeenCalled();
    // Every sibling read ran through the lens.
    for (const [args] of mockPrisma.platformPost.findMany.mock.calls) {
      expect(args.where.connectedAccount).toEqual({ userId: "creator-1", disconnectedAt: null });
    }
  });

  it("brand lens: a brand-marked-irrelevant copy is never played (the slideout's own group)", async () => {
    signIn("org-b", "BRAND");
    const brand = acct({ campaign: { brandId: "org-b" } });
    video({
      fb: { account: brand },
      tt: { account: brand, mirroredVideoKey: MIRROR("v-tt"), markedIrrelevantAt: new Date("2026-10-21") },
      ig: { account: brand, platform: "SNAPCHAT", permalinkUrl: null },
    });
    expect(await (await GET(...req("creator-1", "v-fb", "?orgKind=brand&probe=1"))).json()).toEqual({
      state: "unsupported",
      reason: "no-playable-media-for-FACEBOOK",
    });
    expect(storage.createSignedDownloadUrl).not.toHaveBeenCalled();
  });

  it("Instagram opened, its TikTok copy mirrored: the free mirror plays before anything is paid", async () => {
    video({ tt: { mirroredVideoKey: MIRROR("v-tt") } });
    expect(await (await GET(...req("creator-1", "v-ig"))).json()).toEqual({
      state: "playable",
      reason: "mirror",
      url: PRESIGNED(MIRROR("v-tt")),
      playedPostId: "v-tt",
    });
    expect(rlKeys().some((k) => k.startsWith("org-post-video-scrape"))).toBe(false);
  });

  it("Instagram opened, its TikTok copy unmirrored: TikTok prepares first and Looter2 is never asked", async () => {
    paidAllowed = true;
    video();
    expect(await (await GET(...req("creator-1", "v-ig"))).json()).toEqual({
      state: "preparing",
      reason: "tiktok-mirror-pending",
      playedPostId: "v-tt",
    });
    expect(mockLooter2).not.toHaveBeenCalled();
    expect(queue.enqueueVideoMirror.mock.calls[0][0]).toMatchObject({ videoId: "v-tt" });
  });

  it("a rail duplicate's mirror of the opened Instagram clip plays free (same permalink, one clip)", async () => {
    world.rows.push(
      row("v-ig", { platform: "INSTAGRAM", permalinkUrl: "https://www.instagram.com/reel/RAIL1/" }),
      row("v-ig-pfm", {
        platform: "INSTAGRAM",
        permalinkUrl: "https://instagram.com/reel/RAIL1",
        mirroredVideoKey: MIRROR("v-ig-pfm"),
      }),
    );
    expect(await (await GET(...req("creator-1", "v-ig"))).json()).toEqual({
      state: "playable",
      reason: "mirror",
      url: PRESIGNED(MIRROR("v-ig-pfm")),
      playedPostId: "v-ig-pfm",
    });
  });

  it("the opened post outside the lens still 404s, and no sibling is read", async () => {
    expect((await GET(...req("creator-1", "pp-disc"))).status).toBe(404);
    expect(mockPrisma.platformPost.findMany).not.toHaveBeenCalled();
  });

  it("a copy with bytes of its own never reads its siblings", async () => {
    expect((await (await GET(...req("creator-1", "pp-1"))).json()).reason).toBe("source-clip");
    expect(mockPrisma.platformPost.findMany).not.toHaveBeenCalled();
    expect(playLines()).toEqual(["[org-post-play] post=pp-1 platform=TIKTOK status=playable reason=source-clip"]);
  });

  it("logs ONE line per resolution (post, platform, played, status, reason) and never a URL", async () => {
    paidAllowed = true;
    video({ tt: { mirroredVideoKey: MIRROR("v-tt") } });
    await GET(...req("creator-1", "v-fb"));
    drop("v-tt");
    mockLooter2.mockRejectedValueOnce(
      new Error("request failed url=https://www.instagram.com/reel/SIBIG/?oh=00_sig&oe=1 (timeout)"),
    );
    expect((await (await GET(...req("creator-1", "v-fb"))).json()).state).toBe("unavailable");
    const lines = playLines();
    expect(lines).toHaveLength(2);
    expect(lines[0]).toBe(
      "[org-post-play] post=v-fb platform=FACEBOOK played=v-tt playedPlatform=TIKTOK status=playable reason=mirror",
    );
    expect(lines[1]).toMatch(
      /^\[org-post-play\] post=v-fb platform=FACEBOOK played=v-ig playedPlatform=INSTAGRAM status=unavailable reason=request failed url=\[url\]/,
    );
    for (const l of lines) {
      expect(l).not.toMatch(/https?:|X-Amz|oh=|amazonaws/);
    }
  });
});

describe("GET play · Instagram lockouts and the daily ceiling (owner 2026-10-29, item e)", () => {
  const hits = new Map<string, number>();
  const rlKeys = () => mockRateLimit.mock.calls.map(([k]) => k as string);

  beforeEach(() => {
    paidAllowed = true;
    signIn("org-c", "BRAND");
    hits.clear();
    mockRateLimit.mockImplementation(async (key: string, opts: { maxRequests: number }) => {
      const n = (hits.get(key) ?? 0) + 1;
      if (n > opts.maxRequests) return { allowed: false, remaining: 0, retryAfterSec: 30 };
      hits.set(key, n);
      return { allowed: true, remaining: opts.maxRequests - n, retryAfterSec: 0 };
    });
    mockPeekRateLimit.mockImplementation(async (key: string, opts: { maxRequests: number }) =>
      (hits.get(key) ?? 0) >= opts.maxRequests
        ? { allowed: false, remaining: 0, retryAfterSec: 30 }
        : { allowed: true, remaining: opts.maxRequests - (hits.get(key) ?? 0), retryAfterSec: 0 },
    );
  });

  it("a DEFINITE failure (the post has no video) writes the 24h marker, never the 1h one", async () => {
    mockLooter2.mockResolvedValueOnce({ mediaUrl: null });
    expect(await (await GET(...req("creator-1", "pp-imp"))).json()).toEqual({
      state: "unavailable",
      reason: "scrape-returned-no-media",
    });
    expect(mockRateLimit).toHaveBeenCalledWith("org-post-video-scrape-failed:pp-imp", {
      maxRequests: 1,
      windowSec: IG_SCRAPE_FAILURE_COOLDOWN_SEC,
    });
    expect(rlKeys()).not.toContain("org-post-video-scrape-transient:pp-imp");
    expect((await (await GET(...req("creator-1", "pp-imp"))).json()).reason).toBe("instagram-scrape-failed");
    expect(mockLooter2).toHaveBeenCalledTimes(1);
  });

  it("a thrown timeout is TRANSIENT: the 1h marker", async () => {
    mockLooter2.mockRejectedValueOnce(new Error("timeout of 15000ms exceeded"));
    expect((await (await GET(...req("creator-1", "pp-imp"))).json()).state).toBe("unavailable");
    expect(mockRateLimit).toHaveBeenCalledWith("org-post-video-scrape-transient:pp-imp", {
      maxRequests: 1,
      windowSec: IG_SCRAPE_TRANSIENT_COOLDOWN_SEC,
    });
    expect(IG_SCRAPE_TRANSIENT_COOLDOWN_SEC).toBe(3600);
    expect(IG_SCRAPE_FAILURE_COOLDOWN_SEC).toBe(86_400);
  });

  it("every paid call passes the daily ceiling (24 per post per rolling day, fail-closed); past it, no call", async () => {
    mockLooter2.mockResolvedValueOnce({ mediaUrl: FRESH_IG });
    await GET(...req("creator-1", "pp-imp"));
    expect(mockRateLimit).toHaveBeenCalledWith("org-post-video-scrape-day:pp-imp", {
      maxRequests: IG_SCRAPE_DAILY_MAX,
      windowSec: IG_SCRAPE_DAILY_WINDOW_SEC,
      failClosed: true,
    });
    expect(IG_SCRAPE_DAILY_MAX).toBe(24);
    // The ceiling spent (a day of forced Retries): neither an open nor a Retry calls.
    hits.clear();
    hits.set("org-post-video-scrape-day:pp-imp", IG_SCRAPE_DAILY_MAX);
    world.rows.find((x) => x.id === "pp-imp")!.videoMirrorAttemptedAt = new Date(Date.now() - 60 * 60 * 1000);
    expect(await (await GET(...req("creator-1", "pp-imp", "?orgKind=community&probe=1&retry=1"))).json()).toEqual({
      state: "unavailable",
      reason: "instagram-scrape-capped",
    });
    expect(mockLooter2).toHaveBeenCalledTimes(1);
    // The full ceiling is read before any spend bucket: the capped Retry takes
    // neither the person's force bucket nor the post's force window.
    expect(rlKeys()).not.toContain("org-post-video-scrape-force:pp-imp");
    expect(rlKeys().some((k) => k.startsWith("org-post-video-mirror-force:"))).toBe(false);
  });
});
