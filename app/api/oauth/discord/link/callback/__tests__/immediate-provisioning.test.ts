/**
 * GET /api/oauth/discord/link/callback — the IMMEDIATE set-up fast path.
 *
 * Owner, 2026-08-29: *"I want it to be instantaneous or at least mention the
 * delay in the ui"*, after connecting a second Discord account and reporting
 * *"I dont see the new channel for me created"*.
 *
 * Connecting already put somebody in the guild in about a second, but their
 * role and their two private channels waited for the ten-minute sweep, so the
 * connect looked like it had done nothing. The callback now calls the SAME
 * `provisionMemberChannels` the sweep calls, once, for the person who just
 * connected.
 *
 * ═══ WHAT THESE TESTS ARE ACTUALLY PROTECTING ══════════════════════════════
 * The fast path must never be able to damage the link. A link that succeeded
 * is a fact; provisioning is follow-up work that the sweep will redo. So the
 * cases below are mostly about what must NOT change when provisioning goes
 * wrong — and about the editor/creator distinction, because getting that wrong
 * grants somebody the wrong role in a real Discord server.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { NextRequest } from "next/server";

const requireSession = vi.fn();
vi.mock("@/lib/session", () => ({ requireSession: () => requireSession() }));

const userFindUnique = vi.fn();
const userUpdate = vi.fn();
const brandTeamMemberFindFirst = vi.fn();
vi.mock("@/lib/prisma", () => ({
  prisma: {
    user: {
      findUnique: (...a: unknown[]) => userFindUnique(...a),
      update: (...a: unknown[]) => userUpdate(...a),
    },
    brandTeamMember: {
      findFirst: (...a: unknown[]) => brandTeamMemberFindFirst(...a),
    },
  },
}));

const httpRequest = vi.fn();
const { MockMessagingApiError } = vi.hoisted(() => {
  class MockMessagingApiError extends Error {
    readonly status?: number;
    constructor(message: string, status?: number) {
      super(message);
      this.name = "MessagingApiError";
      this.status = status;
    }
  }
  return { MockMessagingApiError };
});
vi.mock("@/lib/messaging/http", () => ({
  httpRequest: (...a: unknown[]) => httpRequest(...a),
  MessagingApiError: MockMessagingApiError,
}));

// The two Discord reads the fast path makes, plus the join.
const addGuildMember = vi.fn();
const fetchGuildMember = vi.fn();
const listGuildChannels = vi.fn();
vi.mock("@/lib/discord/rest", async (importOriginal) => {
  const actual = (await importOriginal()) as Record<string, unknown>;
  return {
    ...actual,
    addGuildMember: (...a: unknown[]) => addGuildMember(...a),
    fetchGuildMember: (...a: unknown[]) => fetchGuildMember(...a),
    listGuildChannels: (...a: unknown[]) => listGuildChannels(...a),
  };
});

const provisionMemberChannels = vi.fn();
vi.mock("@/lib/discord/provisioning", () => ({
  provisionMemberChannels: (...a: unknown[]) => provisionMemberChannels(...a),
}));

import { GET } from "../route";
import { createDiscordLinkState } from "@/lib/discord/link-state";

const SNOWFLAKE = "123456789012345678";
const USER_ID = "ripple-user-1";
const GUILD = "999888777666555444";
const MEMBER = { user: { id: SNOWFLAKE }, roles: [] as string[] };

function req(state: string) {
  const url = new URL("https://app/api/oauth/discord/link/callback");
  url.searchParams.set("code", "c");
  url.searchParams.set("state", state);
  return new NextRequest(url, { method: "GET" });
}

/** The editors map handed to `provisionMemberChannels` (5th positional arg). */
function editorsArg(): Map<string, string> {
  return provisionMemberChannels.mock.calls[0]?.[3] as Map<string, string>;
}

beforeEach(() => {
  vi.clearAllMocks();
  process.env.DISCORD_BOT_TOKEN = "bot-token";
  process.env.DISCORD_COMMUNITY_GUILD_ID = GUILD;
  process.env.DISCORD_COMMUNITY_STAFF_ROLE_IDS = "111111111111111111";
  process.env.NEXTAUTH_SECRET = "test-secret";
  process.env.NEXT_PUBLIC_APP_URL = "https://app.example.com";
  process.env.DISCORD_CLIENT_ID = "client";
  process.env.DISCORD_CLIENT_SECRET = "secret";

  requireSession.mockResolvedValue({ userId: USER_ID, error: null });
  userFindUnique.mockResolvedValue(null);
  userUpdate.mockResolvedValue({ id: USER_ID });
  // token exchange, then GET /users/@me
  httpRequest
    .mockResolvedValueOnce({ access_token: "user-token" })
    .mockResolvedValueOnce({ id: SNOWFLAKE, username: "someone" });
  addGuildMember.mockResolvedValue({ ok: true, value: null });
  fetchGuildMember.mockResolvedValue({ ok: true, value: MEMBER });
  listGuildChannels.mockResolvedValue({ ok: true, value: [] });
  provisionMemberChannels.mockResolvedValue({ status: "created" });
  brandTeamMemberFindFirst.mockResolvedValue(null);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("connecting sets the person up immediately", () => {
  it("provisions right away instead of leaving them to the ten-minute sweep", async () => {
    const res = await GET(req(createDiscordLinkState(USER_ID)));

    expect(provisionMemberChannels).toHaveBeenCalledTimes(1);
    expect(res.status).toBe(307);
  });

  it("an EDITOR is provisioned as an editor", async () => {
    brandTeamMemberFindFirst.mockResolvedValue({ id: "seat-1" });

    await GET(req(createDiscordLinkState(USER_ID)));

    // A non-empty editors map is what makes provisionMemberChannels grant the
    // Editor role and file the channels under the editor category.
    expect(editorsArg().get(SNOWFLAKE)).toBe(USER_ID);
  });

  it("⛔ a NON-editor is never provisioned as one", async () => {
    brandTeamMemberFindFirst.mockResolvedValue(null);

    await GET(req(createDiscordLinkState(USER_ID)));

    // Empty map ⇒ ordinary member channel, creator role. Getting this wrong
    // grants a real role in a real server, which is why it is asserted
    // separately from the editor case rather than inferred from it.
    expect(editorsArg().size).toBe(0);
  });

  it("passes live channel capacity, so a FULL category is skipped not failed into", async () => {
    // Two of the owner's categories already sit at the 50-channel cap, so a
    // null capacity here would file people into a category with no room.
    await GET(req(createDiscordLinkState(USER_ID)));

    expect(listGuildChannels).toHaveBeenCalled();
    expect(provisionMemberChannels.mock.calls[0]?.[5]).not.toBeNull();
  });
});

describe("entry gate — a free-tier member is not set up", () => {
  const FREE_USER = {
    id: USER_ID, discordUserId: SNOWFLAKE, role: "CREATOR", isCreatorEnabled: false,
    adminRole: "USER", adminCapabilities: [], isCoachingAccount: false,
    plan: "FREE", creatorTrialAcceptedAt: null, creatorTrialCompletedAt: null, trialEndsAt: null,
    stripeSubscriptionId: null, trialDecisionMade: true, creatorTrialGrantedAt: null, scheduledPosts: [],
    teamMemberships: [], editorProfile: null,
  };
  /** Identity lookup (by discordUserId) finds nobody; the entitlement read (by id) returns `user`. */
  function readsUser(user: unknown) {
    userFindUnique.mockImplementation(async (args: { where: { discordUserId?: string } }) =>
      args.where.discordUserId ? null : user,
    );
  }

  it("not entitled: link stored, no addGuildMember, no provisionNow, discord=not_entitled", async () => {
    readsUser(FREE_USER);

    const res = await GET(req(createDiscordLinkState(USER_ID)));

    expect(userUpdate).toHaveBeenCalledTimes(1);
    expect(addGuildMember).not.toHaveBeenCalled();
    expect(fetchGuildMember).not.toHaveBeenCalled();
    expect(provisionMemberChannels).not.toHaveBeenCalled();
    expect(res.headers.get("location")).toContain("discord=not_entitled");
  });

  it("entitled: joins and provisions exactly as before", async () => {
    readsUser({ ...FREE_USER, plan: "PRO" });

    const res = await GET(req(createDiscordLinkState(USER_ID)));

    expect(addGuildMember).toHaveBeenCalledTimes(1);
    expect(provisionMemberChannels).toHaveBeenCalledTimes(1);
    expect(res.headers.get("location")).toContain("discord=linked");
  });

  it("read failure: fails open, joins and provisions as before", async () => {
    userFindUnique.mockImplementation(async (args: { where: { discordUserId?: string } }) => {
      if (args.where.discordUserId) return null;
      throw new Error("db down");
    });

    const res = await GET(req(createDiscordLinkState(USER_ID)));

    expect(addGuildMember).toHaveBeenCalledTimes(1);
    expect(provisionMemberChannels).toHaveBeenCalledTimes(1);
    expect(res.headers.get("location")).toContain("discord=linked");
  });
});

describe("⛔ the fast path can never cost somebody their link", () => {
  it("still links when provisioning throws", async () => {
    provisionMemberChannels.mockRejectedValue(new Error("discord exploded"));

    const res = await GET(req(createDiscordLinkState(USER_ID)));

    expect(userUpdate).toHaveBeenCalled();
    expect(res.status).toBe(307);
    expect(res.headers.get("location")).toContain("discord=linked");
  });

  it("still links when the member read fails", async () => {
    fetchGuildMember.mockResolvedValue({ ok: false, failure: { kind: "unavailable" } });

    const res = await GET(req(createDiscordLinkState(USER_ID)));

    expect(provisionMemberChannels).not.toHaveBeenCalled();
    expect(res.headers.get("location")).toContain("discord=linked");
  });

  it("does not try to provision somebody the join could not put in the guild", async () => {
    // 403 ⇒ our bot lacks the permission. They are NOT in the guild, so
    // provisioning them would just fail slower and burn two API calls.
    addGuildMember.mockResolvedValue({
      ok: false,
      failure: { kind: "forbidden", message: "missing access" },
    });

    const res = await GET(req(createDiscordLinkState(USER_ID)));

    expect(provisionMemberChannels).not.toHaveBeenCalled();
    expect(res.headers.get("location")).toContain("discord=linked_join_blocked");
  });
});

vi.mock("@/lib/discord/identity-lock", () => ({ withDiscordIdentityLock: async (_id: string, fn: (tx: unknown) => Promise<unknown>) => fn((await import("@/lib/prisma")).prisma), discordIdentitySignal: () => undefined }));
