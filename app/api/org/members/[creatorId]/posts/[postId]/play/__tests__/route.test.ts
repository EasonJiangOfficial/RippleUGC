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
 * name cannot reach the body. lib/storage, lib/queue and lib/rate-limit are
 * mocked: nothing here reaches S3, Redis or a paid API.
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
  paymentPerVideoSnapshot: number;
  account: Account;
  scheduledPostTarget: { scheduledPost: { video: Clip | null; editedVideo?: Clip | null } } | null;
  facebookCrosspostTarget: { scheduledPost: { video: Clip | null } } | null;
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
vi.mock("@/lib/rate-limit", () => ({
  checkRateLimit: (...args: unknown[]) => mockRateLimit(...args),
}));

import { GET } from "@/app/api/org/members/[creatorId]/posts/[postId]/play/route";
import { PLAYBACK_SELECT } from "@/lib/org/post-playback";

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
    paymentPerVideoSnapshot: 25,
    account: acct(),
    scheduledPostTarget: null,
    facebookCrosspostTarget: null,
    ...over,
  };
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

beforeEach(() => {
  vi.clearAllMocks();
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
    row("pp-imp", { platform: "INSTAGRAM", permalinkUrl: "https://www.instagram.com/reel/DAbC/" }),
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
  storage.createSignedDownloadUrl.mockImplementation(async (key: string) => PRESIGNED(key));
  mockRateLimit.mockResolvedValue({ allowed: true, remaining: 10 });
  for (const m of ["log", "info", "warn", "error", "debug"] as const) {
    logSpies.push(vi.spyOn(console, m));
  }
});

afterEach(() => {
  // Lane A writes nothing: no storage write, no delete, no mirror job, ever.
  expect(storage.uploadBuffer).not.toHaveBeenCalled();
  expect(storage.deleteStorageObject).not.toHaveBeenCalled();
  expect(queue.enqueueVideoMirror).not.toHaveBeenCalled();
  expect(queue.enqueueVideoMirrorWarm).not.toHaveBeenCalled();
  expect(mockPrisma.platformPost.update).not.toHaveBeenCalled();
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

  it("a swept clip (clipsDeletedAt set) is unavailable and never presigned", async () => {
    expect(await (await GET(...req("creator-1", "pp-del"))).json()).toEqual({
      state: "unavailable",
      reason: "source-clip-deleted",
    });
    const bare = await GET(...req("creator-1", "pp-del", "?orgKind=community"));
    expect(bare.status).toBe(503);
    expect(storage.createSignedDownloadUrl).not.toHaveBeenCalled();
  });

  it("an imported post with no target is unavailable", async () => {
    expect(await (await GET(...req("creator-1", "pp-imp"))).json()).toEqual({
      state: "unavailable",
      reason: "no-source-video",
    });
    expect(storage.createSignedDownloadUrl).not.toHaveBeenCalled();
  });

  it("an imported FACEBOOK post is unsupported (no recovery path); bare -> 501", async () => {
    expect(await (await GET(...req("creator-1", "pp-fbimp"))).json()).toEqual({
      state: "unsupported",
      reason: "no-playable-media-for-FACEBOOK",
    });
    expect((await GET(...req("creator-1", "pp-fbimp", "?orgKind=community"))).status).toBe(501);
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
