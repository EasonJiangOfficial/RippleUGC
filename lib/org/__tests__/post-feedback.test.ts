/**
 * The coach feedback write path (lib/org/post-feedback.ts).
 *
 * The REAL resolveOrgDiscordConnection / resolveDigestChannelId run against a
 * fake prisma, so "no shared-channel fallback" is proven on the code that picks
 * the channel, not on a stub. Everything that could reach Discord is mocked:
 * local dev holds the live bot token.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

type Row = {
  id: string;
  orgId: string;
  creatorId: string;
  platformPostId: string;
  authorUserId: string;
  body: string;
  clientKey: string;
  discordStatus: string | null;
  discordMessageId: string | null;
  createdAt: Date;
  author: { name: string | null };
};

const db = vi.hoisted(() => ({ rows: [] as Row[], seq: 0 }));

const mockPrisma = vi.hoisted(() => ({
  postFeedback: { create: vi.fn(), findUnique: vi.fn(), update: vi.fn() },
  campaignMessaging: { findFirst: vi.fn() },
  creatorApprovalChannel: { findUnique: vi.fn() },
  user: { findUnique: vi.fn() },
}));
vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));

vi.mock("@/lib/messaging/discord-bot-token", () => ({
  resolveDiscordBotToken: () => "bot-token",
}));

const mockSend = vi.hoisted(() => vi.fn());
vi.mock("@/lib/messaging/discord", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/messaging/discord")>()),
  sendDigestMessage: (...args: unknown[]) => mockSend(...args),
}));

const mockMedia = vi.hoisted(() => vi.fn());
vi.mock("@/lib/alerts/post-media", () => ({
  resolveAlertPostMedia: (...args: unknown[]) => mockMedia(...args),
}));

const mockInApp = vi.hoisted(() => vi.fn());
const mockCreateNotification = vi.hoisted(() => vi.fn());
vi.mock("@/lib/notification-service", () => ({
  createInAppNotification: (...args: unknown[]) => mockInApp(...args),
  createNotification: (...args: unknown[]) => mockCreateNotification(...args),
}));

vi.mock("@/lib/community/discord-digest", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/community/discord-digest")>();
  return {
    ...real,
    resolveOrgDiscordConnection: vi.fn(real.resolveOrgDiscordConnection),
    resolveDigestChannelId: vi.fn(real.resolveDigestChannelId),
  };
});

import { MessagingApiError } from "@/lib/messaging/http";
import {
  resolveDigestChannelId,
  resolveOrgDiscordConnection,
} from "@/lib/community/discord-digest";
import {
  buildFeedbackEmbed,
  createPostFeedback,
  parseFeedbackInput,
} from "@/lib/org/post-feedback";
import type { OrgMemberGate, PostInLens } from "@/lib/org/post-detail";

const GATE: OrgMemberGate = {
  orgId: "org-1",
  orgKind: "COMMUNITY",
  orgName: "User Generated Motion",
  userId: "coach-1",
};
const VIDEO_URL = "https://www.tiktok.com/@francis/video/7300000000000000001";

function makePost(over: Partial<PostInLens> = {}): PostInLens {
  return {
    id: "pp-1",
    platform: "TIKTOK",
    platformPostId: "7300000000000000001",
    caption: "My hook test",
    mediaUrl: "https://cdn.example/x.jpg",
    permalinkUrl: null,
    mediaType: "VIDEO",
    viewCount: 12345,
    likeCount: 678,
    commentCount: 9,
    shareCount: 3,
    savedCount: 0,
    postedAt: new Date("2026-10-20T15:00:00.000Z"),
    viewsSyncedAt: new Date("2026-10-23T10:00:00.000Z"),
    scheduledPostTargetId: "pt-1",
    scheduledPostTarget: { scheduledPostId: "sp-1" },
    unifiedVideoLink: null,
    connectedAccount: { username: "francis" },
    ...over,
  } as PostInLens;
}

function run(over: { post?: PostInLens; body?: string; clientKey?: string } = {}) {
  return createPostFeedback({
    gate: GATE,
    creatorId: "creator-1",
    post: over.post ?? makePost(),
    body: over.body ?? "Great hook.\nTry a faster cut at 0:03.",
    clientKey: over.clientKey ?? "key-00000001",
  });
}

/** The org has Discord connected; its master row also carries SHARED channels. */
function connected() {
  mockPrisma.campaignMessaging.findFirst.mockResolvedValue({
    id: "cm-1",
    botAccessToken: "enc-token",
    guildId: "guild-1",
    channelId: "shared-ch",
    feedbackChannelId: "feedback-ch",
  });
}
function mapped(channelId: string | null) {
  mockPrisma.creatorApprovalChannel.findUnique.mockResolvedValue(
    channelId ? { channelId } : null,
  );
}

function sentChannelIds(): string[] {
  return mockSend.mock.calls.map((c) => (c[0] as { channelId: string }).channelId);
}

beforeEach(() => {
  vi.clearAllMocks();
  // clearAllMocks keeps queued *Once values; a test that leaves one unconsumed
  // must not leak it into the next.
  for (const m of [mockSend, mockMedia, mockInApp, mockPrisma.postFeedback.create, mockPrisma.campaignMessaging.findFirst]) {
    m.mockReset();
  }
  db.rows = [];
  db.seq = 0;
  mockPrisma.postFeedback.create.mockImplementation(
    async ({ data }: { data: Omit<Row, "id" | "createdAt" | "author" | "discordStatus" | "discordMessageId"> }) => {
      if (db.rows.some((r) => r.authorUserId === data.authorUserId && r.clientKey === data.clientKey)) {
        throw Object.assign(new Error("Unique constraint failed"), {
          code: "P2002",
          meta: { target: ["authorUserId", "clientKey"] },
        });
      }
      db.seq += 1;
      const row: Row = {
        ...data,
        id: `fb-${db.seq}`,
        discordStatus: null,
        discordMessageId: null,
        createdAt: new Date("2026-10-23T12:00:00.000Z"),
        author: { name: "Coach Cam" },
      };
      db.rows.push(row);
      return { ...row };
    },
  );
  mockPrisma.postFeedback.findUnique.mockImplementation(
    async ({ where }: { where: { authorUserId_clientKey: { authorUserId: string; clientKey: string } } }) => {
      const k = where.authorUserId_clientKey;
      const r = db.rows.find((x) => x.authorUserId === k.authorUserId && x.clientKey === k.clientKey);
      return r ? { ...r } : null;
    },
  );
  mockPrisma.postFeedback.update.mockImplementation(
    async ({ where, data }: { where: { id: string }; data: Partial<Row> }) => {
      const r = db.rows.find((x) => x.id === where.id)!;
      Object.assign(r, data);
      return { ...r };
    },
  );
  mockPrisma.user.findUnique.mockResolvedValue({
    brandName: "User Generated Motion",
    name: null,
    orgType: "COMMUNITY",
  });
  mockPrisma.campaignMessaging.findFirst.mockResolvedValue(null);
  mockPrisma.creatorApprovalChannel.findUnique.mockResolvedValue(null);
  mockMedia.mockResolvedValue({ kind: "thumbnail", imageUrl: "https://media.example/t.jpg" });
  mockSend.mockResolvedValue("msg-1");
  mockInApp.mockResolvedValue({ ok: true, notificationId: "n-1" });
});

describe("parseFeedbackInput", () => {
  it.each([
    ["no object", null],
    ["an array", []],
    ["a missing body", { clientKey: "key-00000001" }],
    ["an empty body", { body: "", clientKey: "key-00000001" }],
    ["an all-whitespace body", { body: " \n\t ", clientKey: "key-00000001" }],
    ["a 2001-char body", { body: "x".repeat(2001), clientKey: "key-00000001" }],
    ["a missing clientKey", { body: "hi" }],
    ["a 7-char clientKey", { body: "hi", clientKey: "1234567" }],
    ["a 65-char clientKey", { body: "hi", clientKey: "k".repeat(65) }],
  ])("refuses %s", (_label, raw) => {
    expect(parseFeedbackInput(raw).error).not.toBeNull();
  });

  it("trims the body and accepts exactly 2000 characters", () => {
    const r = parseFeedbackInput({ body: `  ${"x".repeat(2000)}  `, clientKey: "k".repeat(64) });
    expect(r.error).toBeNull();
    expect(r.body).toHaveLength(2000);
  });
});

describe("createPostFeedback · notification", () => {
  it("notifies the creator in-app (never createNotification, which emails), deduped on the feedback id", async () => {
    await run();
    expect(mockCreateNotification).not.toHaveBeenCalled();
    expect(mockInApp).toHaveBeenCalledTimes(1);
    expect(mockInApp).toHaveBeenCalledWith({
      userId: "creator-1",
      type: "POST_FEEDBACK",
      title: "User Generated Motion sent feedback on your post",
      body: "Great hook.\nTry a faster cut at 0:03.",
      linkUrl: "/posts/sp-1",
      dedupeKey: "post-feedback:fb-1",
    });
  });

  it("an imported post (no ScheduledPost) gets no link", async () => {
    await run({ post: makePost({ scheduledPostTargetId: null, scheduledPostTarget: null }) });
    expect(mockInApp.mock.calls[0][0].linkUrl).toBeUndefined();
  });

  it("stamps the real signed-in person as the author, never the org", async () => {
    await run();
    expect(mockPrisma.postFeedback.create.mock.calls[0][0].data).toEqual({
      orgId: "org-1",
      creatorId: "creator-1",
      platformPostId: "pp-1",
      authorUserId: "coach-1",
      body: "Great hook.\nTry a faster cut at 0:03.",
      clientKey: "key-00000001",
    });
  });
});

describe("createPostFeedback · Discord routing", () => {
  it("NOT_CONNECTED: saves + notifies, sends nothing", async () => {
    const r = await run();
    expect(r).toMatchObject({ kind: "created", discord: { status: "NOT_CONNECTED" } });
    expect(db.rows).toHaveLength(1);
    expect(db.rows[0].discordStatus).toBe("NOT_CONNECTED");
    expect(mockInApp).toHaveBeenCalledTimes(1);
    expect(mockSend).not.toHaveBeenCalled();
    expect(mockMedia).not.toHaveBeenCalled();
  });

  it("NO_CHANNEL: saves + notifies, never falls back to the org's shared channelId / feedbackChannelId", async () => {
    connected();
    mapped(null);
    const r = await run();
    expect(r).toMatchObject({ kind: "created", discord: { status: "NO_CHANNEL" } });
    expect(db.rows[0].discordStatus).toBe("NO_CHANNEL");
    expect(mockInApp).toHaveBeenCalledTimes(1);
    expect(mockSend).not.toHaveBeenCalled();
    expect(sentChannelIds()).not.toContain("shared-ch");
    expect(sentChannelIds()).not.toContain("feedback-ch");
  });

  it("resolves the connection with resolveOrgDiscordConnection and only the creator's OWN mapping", async () => {
    connected();
    mapped("creator-ch");
    await run();
    expect(resolveOrgDiscordConnection).toHaveBeenCalledWith("org-1");
    expect(resolveDigestChannelId).toHaveBeenCalledWith(
      expect.objectContaining({ messagingId: "cm-1", botToken: "bot-token" }),
      "creator-1",
    );
    expect(mockPrisma.creatorApprovalChannel.findUnique.mock.calls[0][0].where).toEqual({
      campaignMessagingId_creatorUserId: { campaignMessagingId: "cm-1", creatorUserId: "creator-1" },
    });
    expect(sentChannelIds()).toEqual(["creator-ch"]);
  });

  it("SENT: one send to the mapped channel with the thumbnail as the embed image, status + message id stored", async () => {
    connected();
    mapped("creator-ch");
    const r = await run();
    expect(mockMedia).toHaveBeenCalledWith("pp-1", "org-1", "creator-1");
    expect(mockSend).toHaveBeenCalledTimes(1);
    const [target, embed, file] = mockSend.mock.calls[0];
    expect(target).toEqual({ botAccessToken: "bot-token", channelId: "creator-ch" });
    expect(file).toBeUndefined();
    expect(embed.image).toEqual({ url: "https://media.example/t.jpg" });
    expect(db.rows[0]).toMatchObject({ discordStatus: "SENT", discordMessageId: "msg-1" });
    expect(r).toMatchObject({
      kind: "created",
      feedback: { id: "fb-1", authorName: "Coach Cam", discordStatus: "SENT" },
      discord: { status: "SENT" },
    });
  });

  it("a video within the cap rides along as the file", async () => {
    connected();
    mapped("creator-ch");
    const bytes = new Uint8Array([1, 2, 3]);
    mockMedia.mockResolvedValue({ kind: "video", filename: "post-preview.mp4", bytes, contentType: "video/mp4" });
    await run();
    const [, embed, file] = mockSend.mock.calls[0];
    expect(file).toEqual({ filename: "post-preview.mp4", bytes, contentType: "video/mp4" });
    expect(embed.image).toBeUndefined();
  });

  it("a 403 with a file attached retries ONCE without the file", async () => {
    connected();
    mapped("creator-ch");
    mockMedia.mockResolvedValue({ kind: "video", filename: "post-preview.mp4", bytes: new Uint8Array([1]), contentType: "video/mp4" });
    mockSend
      .mockRejectedValueOnce(new MessagingApiError("Missing Permissions", 403))
      .mockResolvedValueOnce("msg-2");
    const r = await run();
    expect(mockSend).toHaveBeenCalledTimes(2);
    expect(mockSend.mock.calls[0][2]).toBeDefined();
    expect(mockSend.mock.calls[1][2]).toBeUndefined();
    expect(mockSend.mock.calls[1][1]).toEqual(mockSend.mock.calls[0][1]);
    expect(r).toMatchObject({ discord: { status: "SENT" } });
    expect(db.rows[0]).toMatchObject({ discordStatus: "SENT", discordMessageId: "msg-2" });
  });

  it("a 403 with NO file does not retry and maps to FAILED with the permission reason", async () => {
    connected();
    mapped("creator-ch");
    mockSend.mockRejectedValueOnce(new MessagingApiError("Missing Access", 403));
    const r = await run();
    expect(mockSend).toHaveBeenCalledTimes(1);
    expect(r).toMatchObject({ discord: { status: "FAILED", error: expect.stringContaining("can't post in that channel") } });
  });

  it.each([
    [404, "That channel no longer exists. Pick another one."],
    [429, "Discord is rate limiting us right now. Try again in a moment."],
  ])("a %s maps to FAILED with the describeDiscordSendError text; the feedback stays saved", async (status, message) => {
    connected();
    mapped("creator-ch");
    mockSend.mockRejectedValueOnce(new MessagingApiError("nope", status));
    const r = await run();
    expect(mockSend).toHaveBeenCalledTimes(1);
    expect(r).toMatchObject({ kind: "created", discord: { status: "FAILED", error: message } });
    expect(db.rows).toHaveLength(1);
    expect(db.rows[0]).toMatchObject({ discordStatus: "FAILED", discordMessageId: null });
  });

  it("a retry that also fails reports the retry's error", async () => {
    connected();
    mapped("creator-ch");
    mockMedia.mockResolvedValue({ kind: "video", filename: "post-preview.mp4", bytes: new Uint8Array([1]), contentType: "video/mp4" });
    mockSend
      .mockRejectedValueOnce(new MessagingApiError("Missing Permissions", 403))
      .mockRejectedValueOnce(new MessagingApiError("Unknown Channel", 404));
    const r = await run();
    expect(mockSend).toHaveBeenCalledTimes(2);
    expect(r).toMatchObject({ discord: { status: "FAILED", error: "That channel no longer exists. Pick another one." } });
  });

  it("an unexpected lookup error is FAILED, never a thrown request", async () => {
    mockPrisma.campaignMessaging.findFirst.mockRejectedValue(new Error("db down"));
    const r = await run();
    expect(r).toMatchObject({ kind: "created", discord: { status: "FAILED", error: "Discord rejected the message" } });
    expect(mockSend).not.toHaveBeenCalled();
  });
});

describe("createPostFeedback · replayed clientKey", () => {
  it("one row, one notification, one send; the replay returns the stored row", async () => {
    connected();
    mapped("creator-ch");
    const first = await run();
    const second = await run();
    expect(first.kind).toBe("created");
    expect(second).toMatchObject({
      kind: "replayed",
      feedback: { id: "fb-1", discordStatus: "SENT" },
      discord: { status: "SENT" },
    });
    expect(db.rows).toHaveLength(1);
    expect(mockInApp).toHaveBeenCalledTimes(1);
    expect(mockSend).toHaveBeenCalledTimes(1);
  });

  it("a replay while the first send is still in flight (status null) reads PENDING", async () => {
    await run();
    db.rows[0].discordStatus = null;
    const second = await run();
    expect(second).toMatchObject({ kind: "replayed", feedback: { discordStatus: null }, discord: { status: "PENDING" } });
  });

  it("the same key on a DIFFERENT post is a conflict, not that post's row", async () => {
    await run();
    const r = await run({ post: makePost({ id: "pp-2" }) });
    expect(r).toEqual({ kind: "conflict" });
    expect(db.rows).toHaveLength(1);
  });

  it("a non-unique DB error still throws", async () => {
    mockPrisma.postFeedback.create.mockRejectedValueOnce(new Error("connection reset"));
    await expect(run()).rejects.toThrow("connection reset");
    expect(mockInApp).not.toHaveBeenCalled();
  });
});

describe("buildFeedbackEmbed", () => {
  it("quotes the feedback, links the video, shows Views/Likes/Comments inline and signs it from the org", () => {
    const embed = buildFeedbackEmbed({
      post: makePost(),
      body: "Great hook.\nTry a faster cut.",
      orgName: "User Generated Motion",
      imageUrl: null,
    });
    expect(embed.title).toBe("Feedback on your TikTok post");
    expect(embed.url).toBe(VIDEO_URL);
    expect(embed.description).toBe(
      `> Great hook.\n> Try a faster cut.\n\n[Watch the video](${VIDEO_URL})`,
    );
    expect(embed.fields).toEqual([
      { name: "Views", value: "12.3K", inline: true },
      { name: "Likes", value: "678", inline: true },
      { name: "Comments", value: "9", inline: true },
      { name: "Caption", value: "My hook test" },
    ]);
    expect(embed.footer).toEqual({ text: "From User Generated Motion" });
    expect(embed.image).toBeUndefined();
  });

  it("no working video link -> no url and no Watch line", () => {
    const embed = buildFeedbackEmbed({
      post: makePost({ connectedAccount: { username: "" } }),
      body: "Nice",
      orgName: "Org",
      imageUrl: null,
    });
    expect(embed.url).toBeUndefined();
    expect(embed.description).toBe("> Nice");
  });

  it("clamps the caption to 300 and keeps the description under Discord's 4096 cap with the link intact", () => {
    const embed = buildFeedbackEmbed({
      post: makePost({ caption: "c".repeat(500) }),
      body: "a\n".repeat(1000).trim(),
      orgName: "Org",
      imageUrl: null,
    });
    const caption = embed.fields!.find((f) => f.name === "Caption")!;
    expect(caption.value).toHaveLength(300);
    expect(embed.description!.length).toBeLessThanOrEqual(4096);
    expect(embed.description!.endsWith(`[Watch the video](${VIDEO_URL})`)).toBe(true);
  });
});
