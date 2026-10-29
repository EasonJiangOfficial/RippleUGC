/**
 * POST /api/org/members/[creatorId]/posts/[postId]/feedback — contract B.
 *
 * The gate runs for real (`requireOrgSession` against a fake DB that applies
 * the seat query's own predicates). The write path is real too; Discord, the
 * media lookup and the notification service are mocked, so nothing is sent.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const mockGetServerSession = vi.hoisted(() => vi.fn());
vi.mock("next-auth", () => ({
  getServerSession: (...args: unknown[]) => mockGetServerSession(...args),
}));
vi.mock("@/lib/auth", () => ({ authOptions: { providers: [] } }));

type Seat = { userId: string; brandId: string; role: string; orgType: "BRAND" | "COMMUNITY" };
type Row = Record<string, unknown> & { id: string; authorUserId: string; clientKey: string };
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
  platformPost: { findFirst: vi.fn() },
  postFeedback: { create: vi.fn(), findUnique: vi.fn(), update: vi.fn() },
}));
vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));

const mockConn = vi.hoisted(() => vi.fn());
const mockChannel = vi.hoisted(() => vi.fn());
vi.mock("@/lib/community/discord-digest", () => ({
  resolveOrgDiscordConnection: (...args: unknown[]) => mockConn(...args),
  resolveDigestChannelId: (...args: unknown[]) => mockChannel(...args),
  resolveDigestDiscordStatus: vi.fn(),
}));

const mockSend = vi.hoisted(() => vi.fn());
vi.mock("@/lib/messaging/discord", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/messaging/discord")>()),
  sendDigestMessage: (...args: unknown[]) => mockSend(...args),
}));
vi.mock("@/lib/alerts/post-media", () => ({
  resolveAlertPostMedia: async () => ({ kind: "none" }),
}));
const mockInApp = vi.hoisted(() => vi.fn());
vi.mock("@/lib/notification-service", () => ({
  createInAppNotification: (...args: unknown[]) => mockInApp(...args),
}));

import { POST } from "@/app/api/org/members/[creatorId]/posts/[postId]/feedback/route";

const POST_ROW = {
  id: "pp-1",
  platform: "TIKTOK",
  platformPostId: "7300000000000000001",
  caption: "Hook test",
  mediaUrl: null,
  permalinkUrl: null,
  mediaType: "VIDEO",
  viewCount: 500,
  likeCount: 20,
  commentCount: 5,
  shareCount: 2,
  savedCount: 0,
  postedAt: new Date("2026-10-20T15:00:00.000Z"),
  viewsSyncedAt: null,
  scheduledPostTargetId: "pt-1",
  scheduledPostTarget: { scheduledPostId: "sp-1" },
  unifiedVideoLink: null,
  connectedAccount: { username: "francis" },
};

function signIn(id: string | null, role = "CREATOR") {
  mockGetServerSession.mockResolvedValue(id ? { user: { id, role } } : null);
}

const GOOD = { body: "Great hook, cut faster at 0:03", clientKey: "3f2a9c1e-key-0001" };

function req(body: unknown, creatorId = "creator-1", postId = "pp-1", query = "?orgKind=community") {
  return [
    new NextRequest(`http://localhost/api/org/members/${creatorId}/posts/${postId}/feedback${query}`, {
      method: "POST",
      body: typeof body === "string" ? body : JSON.stringify(body),
      headers: { "Content-Type": "application/json" },
    }),
    { params: Promise.resolve({ creatorId, postId }) },
  ] as const;
}

function nothingWritten() {
  expect(mockPrisma.postFeedback.create).not.toHaveBeenCalled();
  expect(mockInApp).not.toHaveBeenCalled();
  expect(mockSend).not.toHaveBeenCalled();
}

beforeEach(() => {
  vi.clearAllMocks();
  world.seats = [];
  world.rows = [];
  world.orgs = {
    "org-c": { role: "BRAND", orgType: "COMMUNITY", brandName: "User Generated Motion", name: null },
    "org-c2": { role: "BRAND", orgType: "COMMUNITY", brandName: "Other Community", name: null },
    "org-b": { role: "BRAND", orgType: "BRAND", brandName: "Acme", name: null },
  };
  world.members = new Set(["org-c|creator-1", "org-b|creator-1"]);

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
    async ({ where }: { where: { id: string; connectedAccount: { userId: string } } }) =>
      where.id === "pp-1" && where.connectedAccount.userId === "creator-1" ? POST_ROW : null,
  );
  mockPrisma.postFeedback.create.mockImplementation(async ({ data }: { data: Row }) => {
    if (world.rows.some((r) => r.authorUserId === data.authorUserId && r.clientKey === data.clientKey)) {
      throw Object.assign(new Error("Unique constraint failed"), { code: "P2002" });
    }
    const row = {
      ...data,
      id: `fb-${world.rows.length + 1}`,
      discordStatus: null,
      discordMessageId: null,
      createdAt: new Date("2026-10-23T12:00:00.000Z"),
      author: { name: "Coach Cam" },
    };
    world.rows.push(row);
    return { ...row };
  });
  mockPrisma.postFeedback.findUnique.mockImplementation(
    async ({ where }: { where: { authorUserId_clientKey: { authorUserId: string; clientKey: string } } }) => {
      const k = where.authorUserId_clientKey;
      const r = world.rows.find((x) => x.authorUserId === k.authorUserId && x.clientKey === k.clientKey);
      return r ? { ...r } : null;
    },
  );
  mockPrisma.postFeedback.update.mockImplementation(
    async ({ where, data }: { where: { id: string }; data: Record<string, unknown> }) => {
      const r = world.rows.find((x) => x.id === where.id)!;
      Object.assign(r, data);
      return { ...r };
    },
  );
  mockConn.mockResolvedValue(null);
  mockChannel.mockResolvedValue(null);
  mockSend.mockResolvedValue("msg-1");
  mockInApp.mockResolvedValue({ ok: true });
});

describe("POST · gate matrix (nothing is written on any refusal)", () => {
  it("400s a missing orgKind before auth", async () => {
    const res = await POST(...req(GOOD, "creator-1", "pp-1", ""));
    expect(res.status).toBe(400);
    expect(mockGetServerSession).not.toHaveBeenCalled();
    nothingWritten();
  });

  it("no session -> 401", async () => {
    signIn(null);
    expect((await POST(...req(GOOD))).status).toBe(401);
    nothingWritten();
  });

  it.each(["EDITOR", "HEAD_EDITOR", "VA"])("a %s seat -> 403", async (role) => {
    signIn("staff-1");
    world.seats = [{ userId: "staff-1", brandId: "org-c", role, orgType: "COMMUNITY" }];
    expect((await POST(...req(GOOD))).status).toBe(403);
    nothingWritten();
  });

  it("the creator themself -> 403 (with or without a MANAGER seat)", async () => {
    signIn("creator-1");
    expect((await POST(...req(GOOD))).status).toBe(403);
    world.seats = [{ userId: "creator-1", brandId: "org-c", role: "MANAGER", orgType: "COMMUNITY" }];
    expect((await POST(...req(GOOD))).status).toBe(403);
    nothingWritten();
  });

  it("another org -> 403", async () => {
    signIn("org-c2", "BRAND");
    expect((await POST(...req(GOOD))).status).toBe(403);
    signIn("org-b", "BRAND");
    expect((await POST(...req(GOOD, "creator-1", "pp-1", "?orgKind=community"))).status).toBe(403);
    nothingWritten();
  });

  it("a creator not on the roster -> 403", async () => {
    signIn("org-c", "BRAND");
    expect((await POST(...req(GOOD, "creator-9"))).status).toBe(403);
    nothingWritten();
  });

  it("a post outside the lens -> 404", async () => {
    signIn("org-c", "BRAND");
    expect((await POST(...req(GOOD, "creator-1", "pp-other"))).status).toBe(404);
    nothingWritten();
  });
});

describe("POST · input", () => {
  it.each([
    ["non-JSON", "not json"],
    ["an empty body", { ...GOOD, body: "" }],
    ["an all-whitespace body", { ...GOOD, body: "   \n " }],
    ["a 2001-char body", { ...GOOD, body: "x".repeat(2001) }],
    ["a short clientKey", { ...GOOD, clientKey: "abc" }],
    ["no clientKey", { body: "hi" }],
  ])("400s %s and writes nothing", async (_l, body) => {
    signIn("org-c", "BRAND");
    expect((await POST(...req(body))).status).toBe(400);
    nothingWritten();
  });
});

describe("POST · writes", () => {
  it("201 with the saved row and the Discord outcome; author is the real person", async () => {
    signIn("mgr-1");
    world.seats = [{ userId: "mgr-1", brandId: "org-c", role: "MANAGER", orgType: "COMMUNITY" }];
    const res = await POST(...req({ ...GOOD, body: `  ${GOOD.body}  ` }));
    expect(res.status).toBe(201);
    expect(await res.json()).toEqual({
      feedback: {
        id: "fb-1",
        body: GOOD.body,
        authorName: "Coach Cam",
        createdAt: "2026-10-23T12:00:00.000Z",
        discordStatus: "NOT_CONNECTED",
      },
      discord: { status: "NOT_CONNECTED" },
    });
    expect(world.rows[0]).toMatchObject({ orgId: "org-c", creatorId: "creator-1", authorUserId: "mgr-1", platformPostId: "pp-1" });
    expect(mockInApp).toHaveBeenCalledTimes(1);
    expect(mockSend).not.toHaveBeenCalled();
  });

  it("a replayed clientKey -> 200 with the stored row: one row, one notification, one send", async () => {
    signIn("org-c", "BRAND");
    mockConn.mockResolvedValue({ messagingId: "cm-1", botToken: "t", orgName: "UGM", isCommunity: true, guildId: "g" });
    mockChannel.mockResolvedValue("creator-ch");
    const first = await POST(...req(GOOD));
    const second = await POST(...req(GOOD));
    expect(first.status).toBe(201);
    expect(second.status).toBe(200);
    const replay = await second.json();
    expect(replay).toMatchObject({ feedback: { id: "fb-1", discordStatus: "SENT" }, discord: { status: "SENT" } });
    expect(world.rows).toHaveLength(1);
    expect(mockInApp).toHaveBeenCalledTimes(1);
    expect(mockSend).toHaveBeenCalledTimes(1);
    expect(mockSend.mock.calls[0][0]).toEqual({ botAccessToken: "t", channelId: "creator-ch" });
  });

  it("NO_CHANNEL saves + notifies, sends nothing, and still 201s", async () => {
    signIn("org-c", "BRAND");
    mockConn.mockResolvedValue({ messagingId: "cm-1", botToken: "t", orgName: "UGM", isCommunity: true, guildId: "g" });
    mockChannel.mockResolvedValue(null);
    const res = await POST(...req(GOOD));
    expect(res.status).toBe(201);
    expect((await res.json()).discord).toEqual({ status: "NO_CHANNEL" });
    expect(world.rows).toHaveLength(1);
    expect(mockInApp).toHaveBeenCalledTimes(1);
    expect(mockSend).not.toHaveBeenCalled();
  });

  it("a Discord failure never fails the POST", async () => {
    signIn("org-c", "BRAND");
    mockConn.mockResolvedValue({ messagingId: "cm-1", botToken: "t", orgName: "UGM", isCommunity: true, guildId: "g" });
    mockChannel.mockResolvedValue("creator-ch");
    mockSend.mockRejectedValue(new Error("socket hang up"));
    const res = await POST(...req(GOOD));
    expect(res.status).toBe(201);
    expect((await res.json()).discord).toEqual({ status: "FAILED", error: "Discord rejected the message" });
  });

  it("409 when the author's clientKey already belongs to feedback on another post", async () => {
    signIn("org-c", "BRAND");
    world.rows.push({ id: "fb-x", orgId: "org-c", creatorId: "creator-1", platformPostId: "pp-older", authorUserId: "org-c", clientKey: GOOD.clientKey, body: "old", discordStatus: "SENT", createdAt: new Date(), author: { name: null } });
    const res = await POST(...req(GOOD));
    expect(res.status).toBe(409);
    expect(mockInApp).not.toHaveBeenCalled();
    expect(mockSend).not.toHaveBeenCalled();
  });
});
