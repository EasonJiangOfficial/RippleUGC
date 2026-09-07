/**
 * Tests for the creator About fields on GET/PATCH /api/user/profile.
 *
 * The route is SELF-SCOPED (`requireSession`): a user can only ever read/write
 * their OWN record — there is no id param, and unknown body keys (a smuggled
 * `id`) are stripped by the zod schema, so `where.id` is ALWAYS the session
 * user. Length caps mirror the DB columns; blanks normalize to null.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { NextRequest } from "next/server";
import {
  DEFAULT_DISCORD_COMMUNITY_INVITE_URL,
  discordCommunityInviteUrl,
} from "@/lib/discord/community-config";

const mockRequireSession = vi.hoisted(() => vi.fn());
vi.mock("@/lib/session", () => ({
  requireSession: () => mockRequireSession(),
}));

const mockPrisma = vi.hoisted(() => ({
  user: { update: vi.fn(), findUnique: vi.fn() },
  portfolio: { findMany: vi.fn() },
}));
vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));

import { GET, PATCH } from "@/app/api/user/profile/route";

function patchReq(body: unknown): NextRequest {
  return new NextRequest("http://localhost/api/user/profile", {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  mockRequireSession.mockResolvedValue({ userId: "creator-1", error: null });
  mockPrisma.user.update.mockResolvedValue({ id: "creator-1", name: "C", creatorHeadline: null, creatorBio: null });
  mockPrisma.user.findUnique.mockResolvedValue({
    id: "creator-1",
    name: "C",
    email: "c@example.com",
    image: null,
    plan: "FREE",
    role: "CREATOR",
    creatorHeadline: "hi",
    creatorBio: "bio",
    onboardingCompleted: true,
    createdAt: new Date("2026-01-01T00:00:00Z"),
    emailOnPostSuccess: true,
    emailOnPostFailure: true,
    emailOnPostReminder: true,
    emailOnCreatorAlerts: true,
    emailOnPerformance: true,
    autoLoadTrendingFormats: true,
    hideDashboardRoadmap: false,
    hideDashboardTodos: false,
    joinDiscordDismissed: false,
    _count: { connectedAccounts: 0, scheduledPosts: 0, campaigns: 0 },
  });
  mockPrisma.portfolio.findMany.mockResolvedValue([]);
});

describe("PATCH /api/user/profile · creator About (happy path)", () => {
  it("persists a valid headline + bio scoped to the session user", async () => {
    const res = await PATCH(patchReq({ creatorHeadline: "UGC pro", creatorBio: "I film demos." }));
    expect(res.status).toBe(200);
    const args = mockPrisma.user.update.mock.calls[0][0];
    expect(args.where).toEqual({ id: "creator-1" });
    expect(args.data.creatorHeadline).toBe("UGC pro");
    expect(args.data.creatorBio).toBe("I film demos.");
  });

  it("normalizes a blank/whitespace About to null (never persists '')", async () => {
    await PATCH(patchReq({ creatorHeadline: "   ", creatorBio: "" }));
    const args = mockPrisma.user.update.mock.calls[0][0];
    expect(args.data.creatorHeadline).toBeNull();
    expect(args.data.creatorBio).toBeNull();
  });

  it("accepts an explicit null to clear a field", async () => {
    await PATCH(patchReq({ creatorBio: null }));
    const args = mockPrisma.user.update.mock.calls[0][0];
    expect(args.data.creatorBio).toBeNull();
  });
});

describe("PATCH /api/user/profile · creator About (negative)", () => {
  it("rejects an over-limit bio (1001 chars) with 400 and no write", async () => {
    const res = await PATCH(patchReq({ creatorBio: "x".repeat(1001) }));
    expect(res.status).toBe(400);
    expect(mockPrisma.user.update).not.toHaveBeenCalled();
  });

  it("rejects an over-limit headline (161 chars) with 400", async () => {
    const res = await PATCH(patchReq({ creatorHeadline: "x".repeat(161) }));
    expect(res.status).toBe(400);
    expect(mockPrisma.user.update).not.toHaveBeenCalled();
  });

  it("stays self-scoped — a smuggled body `id` is ignored, write targets the session user", async () => {
    await PATCH(patchReq({ id: "victim-999", creatorBio: "mine" }));
    const args = mockPrisma.user.update.mock.calls[0][0];
    expect(args.where).toEqual({ id: "creator-1" });
    expect(args.data).not.toHaveProperty("id");
  });

  it("rejects an empty body (no fields to update) with 400", async () => {
    const res = await PATCH(patchReq({}));
    expect(res.status).toBe(400);
    expect(mockPrisma.user.update).not.toHaveBeenCalled();
  });

  it("returns the guard error for an unauthenticated caller", async () => {
    const forbidden = new Response(JSON.stringify({ error: "unauth" }), { status: 401 });
    mockRequireSession.mockResolvedValue({ userId: null, error: forbidden });
    const res = await PATCH(patchReq({ creatorBio: "x" }));
    expect(res).toBe(forbidden);
    expect(mockPrisma.user.update).not.toHaveBeenCalled();
  });
});

describe("PATCH /api/user/profile · dashboard-blocks self-hide (2026-07-17)", () => {
  it("persists hideDashboardRoadmap=true scoped to the session user", async () => {
    mockPrisma.user.update.mockResolvedValue({ id: "creator-1", hideDashboardRoadmap: true });
    const res = await PATCH(patchReq({ hideDashboardRoadmap: true }));
    expect(res.status).toBe(200);
    const args = mockPrisma.user.update.mock.calls[0][0];
    expect(args.where).toEqual({ id: "creator-1" });
    expect(args.data).toEqual({ hideDashboardRoadmap: true });
  });

  it("persists hideDashboardTodos=true independently of hideDashboardRoadmap", async () => {
    mockPrisma.user.update.mockResolvedValue({ id: "creator-1", hideDashboardTodos: true });
    const res = await PATCH(patchReq({ hideDashboardTodos: true }));
    expect(res.status).toBe(200);
    const args = mockPrisma.user.update.mock.calls[0][0];
    expect(args.data).toEqual({ hideDashboardTodos: true });
  });

  it("re-enabling (false) is a valid, distinct write — not treated as 'no fields'", async () => {
    mockPrisma.user.update.mockResolvedValue({ id: "creator-1", hideDashboardRoadmap: false });
    const res = await PATCH(patchReq({ hideDashboardRoadmap: false }));
    expect(res.status).toBe(200);
    expect(mockPrisma.user.update.mock.calls[0][0].data).toEqual({
      hideDashboardRoadmap: false,
    });
  });

  it("rejects a non-boolean value (400, nothing written)", async () => {
    const res = await PATCH(patchReq({ hideDashboardTodos: "yes" }));
    expect(res.status).toBe(400);
    expect(mockPrisma.user.update).not.toHaveBeenCalled();
  });

  it("is self-scoped — a smuggled body `id`/`userId` is ignored, write targets the session user only (a creator cannot flip another creator's preference)", async () => {
    await PATCH(patchReq({ id: "victim-999", userId: "victim-999", hideDashboardRoadmap: true }));
    const args = mockPrisma.user.update.mock.calls[0][0];
    expect(args.where).toEqual({ id: "creator-1" });
    expect(args.data).not.toHaveProperty("id");
    expect(args.data).not.toHaveProperty("userId");
  });

  it("returns the guard error for an unauthenticated caller; nothing written", async () => {
    const forbidden = new Response(JSON.stringify({ error: "unauth" }), { status: 401 });
    mockRequireSession.mockResolvedValue({ userId: null, error: forbidden });
    const res = await PATCH(patchReq({ hideDashboardRoadmap: true }));
    expect(res).toBe(forbidden);
    expect(mockPrisma.user.update).not.toHaveBeenCalled();
  });
});

describe("PATCH /api/user/profile · joinDiscordDismissed (permanent Discord popup dismissal)", () => {
  it("persists joinDiscordDismissed=true scoped to the session user", async () => {
    mockPrisma.user.update.mockResolvedValue({ id: "creator-1", joinDiscordDismissed: true });
    const res = await PATCH(patchReq({ joinDiscordDismissed: true }));
    expect(res.status).toBe(200);
    const args = mockPrisma.user.update.mock.calls[0][0];
    expect(args.where).toEqual({ id: "creator-1" });
    expect(args.data).toEqual({ joinDiscordDismissed: true });
  });

  it("rejects a non-boolean value (400, nothing written)", async () => {
    const res = await PATCH(patchReq({ joinDiscordDismissed: "yes" }));
    expect(res.status).toBe(400);
    expect(mockPrisma.user.update).not.toHaveBeenCalled();
  });

  it("is self-scoped — a smuggled body `id`/`userId` is ignored, write targets the session user only", async () => {
    await PATCH(patchReq({ id: "victim-999", userId: "victim-999", joinDiscordDismissed: true }));
    const args = mockPrisma.user.update.mock.calls[0][0];
    expect(args.where).toEqual({ id: "creator-1" });
    expect(args.data).not.toHaveProperty("id");
    expect(args.data).not.toHaveProperty("userId");
  });

  it("returns the guard error for an unauthenticated caller; nothing written", async () => {
    const forbidden = new Response(JSON.stringify({ error: "unauth" }), { status: 401 });
    mockRequireSession.mockResolvedValue({ userId: null, error: forbidden });
    const res = await PATCH(patchReq({ joinDiscordDismissed: true }));
    expect(res).toBe(forbidden);
    expect(mockPrisma.user.update).not.toHaveBeenCalled();
  });
});

describe("GET /api/user/profile · dashboard-blocks self-hide fields", () => {
  it("selects and returns hideDashboardRoadmap/hideDashboardTodos", async () => {
    mockPrisma.user.findUnique.mockResolvedValue({
      id: "creator-1",
      name: "C",
      email: "c@example.com",
      image: null,
      plan: "FREE",
      role: "CREATOR",
      creatorHeadline: null,
      creatorBio: null,
      onboardingCompleted: true,
      createdAt: new Date("2026-01-01T00:00:00Z"),
      emailOnPostSuccess: true,
      emailOnPostFailure: true,
      emailOnPostReminder: true,
      emailOnCreatorAlerts: true,
      emailOnPerformance: true,
      autoLoadTrendingFormats: true,
      hideDashboardRoadmap: true,
      hideDashboardTodos: false,
      joinDiscordDismissed: true,
      _count: { connectedAccounts: 0, scheduledPosts: 0, campaigns: 0 },
    });
    const res = await GET();
    const body = await res.json();
    expect(body.hideDashboardRoadmap).toBe(true);
    expect(body.hideDashboardTodos).toBe(false);
    expect(body.joinDiscordDismissed).toBe(true);
    expect(mockPrisma.user.findUnique).toHaveBeenCalledWith(
      expect.objectContaining({
        select: expect.objectContaining({
          hideDashboardRoadmap: true,
          hideDashboardTodos: true,
          joinDiscordDismissed: true,
        }),
      }),
    );
  });
});

describe("GET /api/user/profile · About + marketplace source", () => {
  it("returns the creator About fields and a self-only marketplaceAbout", async () => {
    mockPrisma.portfolio.findMany.mockResolvedValue([
      {
        userId: "creator-1",
        headline: "Marketplace headline",
        formData: {
          email: "c@example.com",
          displayName: "C",
          preferredSlug: "creator",
          niches: ["beauty"],
          handles: [{ platform: "TIKTOK", handle: "c" }],
          bio: "market bio",
        },
      },
    ]);
    const res = await GET();
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body.creatorHeadline).toBe("hi");
    expect(body.creatorBio).toBe("bio");
    expect(body.marketplaceAbout).toEqual({
      headline: "Marketplace headline",
      bio: "market bio",
    });
    // The marketplace source is scoped to the SESSION user only.
    expect(mockPrisma.portfolio.findMany.mock.calls[0][0].where.userId).toEqual({
      in: ["creator-1"],
    });
  });

  it("marketplaceAbout is null when the caller has no listed profile", async () => {
    const res = await GET();
    const body = await res.json();
    expect(body.marketplaceAbout).toBeNull();
  });
});

describe("GET /api/user/profile · Discord invite follows the env accessor", () => {
  const ORIGINAL = process.env.DISCORD_COMMUNITY_INVITE_URL;

  afterEach(() => {
    if (ORIGINAL === undefined) delete process.env.DISCORD_COMMUNITY_INVITE_URL;
    else process.env.DISCORD_COMMUNITY_INVITE_URL = ORIGINAL;
  });

  it("ships discordCommunityInviteUrl from discordCommunityInviteUrl()", async () => {
    process.env.DISCORD_COMMUNITY_INVITE_URL = "https://discord.gg/rotated-by-operator";
    const res = await GET();
    const body = await res.json();
    expect(body.discordCommunityInviteUrl).toBe("https://discord.gg/rotated-by-operator");
    expect(body.discordCommunityInviteUrl).toBe(discordCommunityInviteUrl());
  });

  it("falls back to the documented default when the env is unset", async () => {
    delete process.env.DISCORD_COMMUNITY_INVITE_URL;
    const res = await GET();
    const body = await res.json();
    expect(body.discordCommunityInviteUrl).toBe(DEFAULT_DISCORD_COMMUNITY_INVITE_URL);
  });
});
