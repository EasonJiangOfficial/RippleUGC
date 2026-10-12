/**
 * GET /api/oauth/discord/link/callback — finish the per-user identity link.
 *
 * This route is where a Discord snowflake becomes a Ripple identity, so the
 * tests are about the ways that must NOT be possible:
 *   · a state whose userId differs from the SESSION user (a stolen/forged state
 *     binding someone else's Discord account, or this one to someone else);
 *   · a BRAND bot-install state replayed here (purpose tag);
 *   · a snowflake already held by ANOTHER Ripple user being silently stolen;
 *   · a non-snowflake `id` from /users/@me being written as an identity;
 *   · a Discord TOKEN reaching the database.
 * `httpRequest` is mocked — nothing here calls Discord.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { NextRequest, NextResponse } from "next/server";

const requireSession = vi.fn();
vi.mock("@/lib/session", () => ({ requireSession: () => requireSession() }));

const userFindUnique = vi.fn();
const userUpdate = vi.fn();
vi.mock("@/lib/prisma", () => ({
  prisma: {
    user: {
      findUnique: (...a: unknown[]) => userFindUnique(...a),
      update: (...a: unknown[]) => userUpdate(...a),
    },
  },
}));

const httpRequest = vi.fn();
// The REAL shape, not a bare Error: `classifyDiscordError` in lib/discord/rest
// branches on `status`, and a mock that dropped it would make every join
// failure look like a network blip and hide the operator-fault split.
// `vi.hoisted` because `vi.mock`'s factory is hoisted above every const in this
// file, and the factory has to hand back this exact class.
const { MockMessagingApiError } = vi.hoisted(() => {
  class MockMessagingApiError extends Error {
    readonly status?: number;
    readonly body?: unknown;
    constructor(message: string, status?: number, body?: unknown) {
      super(message);
      this.name = "MessagingApiError";
      this.status = status;
      this.body = body;
    }
  }
  return { MockMessagingApiError };
});
vi.mock("@/lib/messaging/http", () => ({
  httpRequest: (...a: unknown[]) => httpRequest(...a),
  MessagingApiError: MockMessagingApiError,
}));

import { GET } from "../route";
import { createDiscordLinkState } from "@/lib/discord/link-state";
import { createBrandOAuthState } from "@/lib/messaging/oauth-state";

const SNOWFLAKE = "123456789012345678";

function req(params: Record<string, string>): NextRequest {
  const url = new URL("https://app/api/oauth/discord/link/callback");
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
  return new NextRequest(url, { method: "GET" });
}

function location(res: NextResponse): string {
  return res.headers.get("location") ?? "";
}

/**
 * Default happy-path Discord answers: token exchange, then /users/@me.
 *
 * NOTE it stops there. With no DISCORD_BOT_TOKEN / DISCORD_COMMUNITY_GUILD_ID
 * in the environment the automatic guild join is SKIPPED entirely, which is
 * what most of these cases want: they are about the link, not the join.
 */
function mockDiscordOk(id: string = SNOWFLAKE) {
  httpRequest
    .mockResolvedValueOnce({ access_token: "tok-abc" })
    .mockResolvedValueOnce({ id, username: "sam" });
}

/** Turn the community guild ON, so the join is attempted. */
function configureGuild() {
  process.env.DISCORD_BOT_TOKEN = "bot-token";
  process.env.DISCORD_COMMUNITY_GUILD_ID = "987654321098765432";
}

describe("GET /api/oauth/discord/link/callback", () => {
  beforeEach(() => {
    process.env.NEXT_PUBLIC_APP_URL = "https://app.example.com";
    process.env.NEXTAUTH_SECRET = "test-secret";
    process.env.DISCORD_CLIENT_ID = "cid";
    process.env.DISCORD_CLIENT_SECRET = "csecret";
    requireSession.mockReset().mockResolvedValue({ userId: "user-1", error: null });
    userFindUnique.mockReset().mockResolvedValue(null);
    userUpdate.mockReset().mockResolvedValue({ id: "user-1" });
    httpRequest.mockReset();
  });
  afterEach(() => {
    delete process.env.DISCORD_BOT_TOKEN;
    delete process.env.DISCORD_COMMUNITY_GUILD_ID;
    delete process.env.NEXT_PUBLIC_APP_URL;
    delete process.env.NEXTAUTH_SECRET;
    delete process.env.DISCORD_CLIENT_ID;
    delete process.env.DISCORD_CLIENT_SECRET;
  });

  it("links the snowflake and lands on /settings?discord=linked", async () => {
    mockDiscordOk();
    const res = await GET(req({ code: "c", state: createDiscordLinkState("user-1") }));
    expect(location(res)).toBe("https://app.example.com/settings?discord=linked");
    expect(userUpdate).toHaveBeenCalledTimes(1);
    expect(userUpdate.mock.calls[0][0].where).toEqual({ id: "user-1" });
    expect(userUpdate.mock.calls[0][0].data.discordUserId).toBe(SNOWFLAKE);
    expect(userUpdate.mock.calls[0][0].data.discordLinkedAt).toBeInstanceOf(Date);
  });

  // ── THE LANDING PAGE MUST BE ONE THE SESSION CAN ACTUALLY REACH ──────────
  //
  // `middleware.ts` confines an editor to /editor|/api/editor. A
  // `/settings?discord=…` redirect is therefore bounced straight to /editor,
  // losing the outcome and dropping the editor on a page that says nothing
  // about the link they just made. Every one of the nine outcomes has to honour
  // this, not just the happy path, so the landing is resolved once from the
  // session before any Discord call.
  describe("landing page by session type", () => {
    const EDITOR_SESSION = {
      userId: "user-1",
      error: null,
      session: {
        user: { role: "CREATOR", teamMemberships: [{ role: "EDITOR", orgType: "BRAND" }] },
      },
    };

    it("an EDITOR lands on /editor/onboarding, never /settings", async () => {
      requireSession.mockResolvedValue(EDITOR_SESSION);
      mockDiscordOk();
      const res = await GET(req({ code: "c", state: createDiscordLinkState("user-1") }));
      expect(location(res)).toBe(
        "https://app.example.com/editor/onboarding?discord=linked",
      );
    });

    it("an EDITOR lands there on a FAILURE outcome too", async () => {
      requireSession.mockResolvedValue(EDITOR_SESSION);
      const res = await GET(req({ error: "access_denied" }));
      expect(location(res)).toBe(
        "https://app.example.com/editor/onboarding?discord=denied",
      );
    });

    it("an EDITOR lands there on an INVALID STATE, before any Discord call", async () => {
      requireSession.mockResolvedValue(EDITOR_SESSION);
      const res = await GET(req({ code: "c", state: createDiscordLinkState("someone-else") }));
      expect(location(res)).toBe(
        "https://app.example.com/editor/onboarding?discord=invalid_state",
      );
      expect(httpRequest).not.toHaveBeenCalled();
    });

    it("a plain CREATOR still lands on /settings — the Discord card lives there", async () => {
      requireSession.mockResolvedValue({
        userId: "user-1",
        error: null,
        session: { user: { role: "CREATOR", teamMemberships: [] } },
      });
      mockDiscordOk();
      const res = await GET(req({ code: "c", state: createDiscordLinkState("user-1") }));
      expect(location(res)).toBe("https://app.example.com/settings?discord=linked");
    });

    it("a BRAND owner with an editor membership is NOT treated as an editor", async () => {
      // `sessionIsEditor` short-circuits on role === "BRAND" — the same
      // predicate middleware confines on, so the two cannot disagree and land
      // somebody on a page they are bounced off.
      requireSession.mockResolvedValue({
        userId: "user-1",
        error: null,
        session: {
          user: { role: "BRAND", teamMemberships: [{ role: "EDITOR", orgType: "BRAND" }] },
        },
      });
      mockDiscordOk();
      const res = await GET(req({ code: "c", state: createDiscordLinkState("user-1") }));
      expect(location(res)).toBe("https://app.example.com/settings?discord=linked");
    });
  });

  it("STORES NO DISCORD TOKEN — the access token never reaches the database", async () => {
    mockDiscordOk();
    await GET(req({ code: "c", state: createDiscordLinkState("user-1") }));
    expect(JSON.stringify(userUpdate.mock.calls[0][0])).not.toContain("tok-abc");
    expect(Object.keys(userUpdate.mock.calls[0][0].data).sort()).toEqual([
      "discordLinkedAt",
      "discordUserId",
    ]);
  });

  it("requires a session", async () => {
    const err = NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    requireSession.mockResolvedValueOnce({ userId: null, error: err });
    const res = await GET(req({ code: "c", state: "x" }));
    expect(res.status).toBe(401);
    expect(userUpdate).not.toHaveBeenCalled();
  });

  it("REFUSES a state minted for a DIFFERENT user (stolen-state IDOR)", async () => {
    const res = await GET(
      req({ code: "c", state: createDiscordLinkState("user-victim") }),
    );
    expect(location(res)).toContain("discord=invalid_state");
    expect(userUpdate).not.toHaveBeenCalled();
    expect(httpRequest).not.toHaveBeenCalled();
  });

  it("REFUSES a BRAND bot-install state replayed here (purpose tag)", async () => {
    // Same NEXTAUTH_SECRET signs both flows; only the purpose tag separates them.
    const res = await GET(req({ code: "c", state: createBrandOAuthState("user-1") }));
    expect(location(res)).toContain("discord=invalid_state");
    expect(userUpdate).not.toHaveBeenCalled();
  });

  it("refuses a missing / junk state", async () => {
    for (const state of ["", "junk", "a.b"]) {
      const res = await GET(req({ code: "c", state }));
      expect(location(res)).toContain("discord=invalid_state");
    }
    expect(userUpdate).not.toHaveBeenCalled();
  });

  it("handles a denied consent screen", async () => {
    const res = await GET(req({ error: "access_denied" }));
    expect(location(res)).toContain("discord=denied");
    expect(userUpdate).not.toHaveBeenCalled();
  });

  it("handles a missing code", async () => {
    const res = await GET(req({ state: createDiscordLinkState("user-1") }));
    expect(location(res)).toContain("discord=no_code");
  });

  it("REFUSES to steal a snowflake already linked to another Ripple user", async () => {
    mockDiscordOk();
    userFindUnique.mockResolvedValueOnce({ id: "user-other" });
    const res = await GET(req({ code: "c", state: createDiscordLinkState("user-1") }));
    expect(location(res)).toContain("discord=already_linked");
    expect(userUpdate).not.toHaveBeenCalled();
  });

  it("allows RE-linking the same snowflake to the same user", async () => {
    mockDiscordOk();
    userFindUnique.mockResolvedValueOnce({ id: "user-1" });
    const res = await GET(req({ code: "c", state: createDiscordLinkState("user-1") }));
    expect(location(res)).toContain("discord=linked");
    expect(userUpdate).toHaveBeenCalledTimes(1);
  });

  it("refuses to write a NON-snowflake id as an identity", async () => {
    for (const bad of ["", "not-a-snowflake", "123", null]) {
      httpRequest.mockReset();
      userUpdate.mockClear();
      httpRequest
        .mockResolvedValueOnce({ access_token: "tok" })
        .mockResolvedValueOnce({ id: bad });
      const res = await GET(req({ code: "c", state: createDiscordLinkState("user-1") }));
      expect(location(res), String(bad)).toContain("discord=identify_failed");
      expect(userUpdate).not.toHaveBeenCalled();
    }
  });

  it("uses the SAME redirect_uri in the token exchange as the authorize step", async () => {
    mockDiscordOk();
    await GET(req({ code: "c", state: createDiscordLinkState("user-1") }));
    const body = httpRequest.mock.calls[0][1].body as string;
    expect(new URLSearchParams(body).get("redirect_uri")).toBe(
      "https://app.example.com/api/oauth/discord/link/callback",
    );
  });

  it("redirects (never crashes) when the token exchange fails", async () => {
    httpRequest.mockRejectedValueOnce(new Error("boom"));
    const res = await GET(req({ code: "c", state: createDiscordLinkState("user-1") }));
    expect(location(res)).toContain("discord=exchange_failed");
    expect(userUpdate).not.toHaveBeenCalled();
  });

  it("redirects when the exchange returns no access_token", async () => {
    httpRequest.mockResolvedValueOnce({});
    const res = await GET(req({ code: "c", state: createDiscordLinkState("user-1") }));
    expect(location(res)).toContain("discord=exchange_failed");
  });

  it("redirects when /users/@me fails", async () => {
    httpRequest
      .mockResolvedValueOnce({ access_token: "tok" })
      .mockRejectedValueOnce(new Error("boom"));
    const res = await GET(req({ code: "c", state: createDiscordLinkState("user-1") }));
    expect(location(res)).toContain("discord=identify_failed");
  });

  it("redirects when the client credentials are unset", async () => {
    delete process.env.DISCORD_CLIENT_ID;
    delete process.env.DISCORD_CLIENT_SECRET;
    const res = await GET(req({ code: "c", state: createDiscordLinkState("user-1") }));
    expect(location(res)).toContain("discord=not_configured");
    expect(httpRequest).not.toHaveBeenCalled();
  });

  it("redirects when the write fails", async () => {
    mockDiscordOk();
    userUpdate.mockRejectedValueOnce(new Error("db down"));
    const res = await GET(req({ code: "c", state: createDiscordLinkState("user-1") }));
    expect(location(res)).toContain("discord=save_failed");
  });

  it("never logs the client secret on an exchange failure", async () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    httpRequest.mockRejectedValueOnce(new Error("csecret leaked in body"));
    await GET(req({ code: "c", state: createDiscordLinkState("user-1") }));
    const logged = spy.mock.calls.flat().map(String).join(" ");
    expect(logged).not.toContain("csecret");
    spy.mockRestore();
  });

  // ═══ THE AUTOMATIC GUILD JOIN ════════════════════════════════════════════
  //
  // Being paid needs BOTH halves: a link AND a place in the guild. The join
  // therefore happens in this same callback — and it is BEST EFFORT, because a
  // Discord outage must never cost somebody the link they just completed.
  describe("guilds.join — one click does both halves", () => {
    /** The join call, if one was made. Third httpRequest: exchange, me, join. */
    function joinCall() {
      return httpRequest.mock.calls[2];
    }

    it("PUTs the user into the guild with the BOT token and the USER token", async () => {
      configureGuild();
      mockDiscordOk();
      httpRequest.mockResolvedValueOnce(undefined); // 204, no body
      const res = await GET(req({ code: "c", state: createDiscordLinkState("user-1") }));

      expect(location(res)).toBe("https://app.example.com/settings?discord=linked");
      const [url, init] = joinCall();
      expect(url).toBe(
        `${process.env.DISCORD_API_BASE?.trim() || "https://discord.com/api/v10"}/guilds/987654321098765432/members/${SNOWFLAKE}`,
      );
      expect(init.method).toBe("PUT");
      expect(init.headers.Authorization).toBe("Bot bot-token");
      expect(JSON.parse(init.body as string)).toEqual({ access_token: "tok-abc" });
    });

    it("counts an ALREADY-A-MEMBER answer (204, empty body) as success", async () => {
      // Discord's PUT members is idempotent. Reading the empty 204 as a failure
      // would tell somebody standing in the server that they failed to join it.
      configureGuild();
      mockDiscordOk();
      httpRequest.mockResolvedValueOnce(undefined);
      const res = await GET(req({ code: "c", state: createDiscordLinkState("user-1") }));
      expect(location(res)).toContain("discord=linked");
      expect(location(res)).not.toContain("join");
    });

    it("STILL LINKS when the join is refused for a permission (and says it is ours)", async () => {
      configureGuild();
      mockDiscordOk();
      httpRequest.mockRejectedValueOnce(
        new MockMessagingApiError("403", 403, { message: "Missing Permissions", code: 50013 }),
      );
      const res = await GET(req({ code: "c", state: createDiscordLinkState("user-1") }));

      // The LINK is not rolled back. That is the whole rule.
      expect(userUpdate).toHaveBeenCalledTimes(1);
      expect(userUpdate.mock.calls[0][0].data.discordUserId).toBe(SNOWFLAKE);
      expect(location(res)).toContain("discord=linked_join_blocked");
    });

    it("STILL LINKS on a 5xx, a rate limit, and a network failure", async () => {
      const cases: [string, unknown][] = [
        ["5xx", new MockMessagingApiError("502", 502, { message: "boom" })],
        ["rate limit", new MockMessagingApiError("429", 429, { retry_after: 2 })],
        ["network", new Error("ECONNRESET")],
      ];
      for (const [label, thrown] of cases) {
        configureGuild();
        httpRequest.mockReset();
        userUpdate.mockClear();
        mockDiscordOk();
        httpRequest.mockRejectedValueOnce(thrown);
        const res = await GET(req({ code: "c", state: createDiscordLinkState("user-1") }));
        expect(userUpdate, label).toHaveBeenCalledTimes(1);
        expect(location(res), label).toContain("discord=linked_join_failed");
      }
    });

    it("does not attempt a join at all when no community guild is configured", async () => {
      // DISCORD_BOT_TOKEN / DISCORD_COMMUNITY_GUILD_ID unset: there is no guild
      // to join, which is not a failure and must not be reported as one.
      mockDiscordOk();
      const res = await GET(req({ code: "c", state: createDiscordLinkState("user-1") }));
      expect(httpRequest).toHaveBeenCalledTimes(2);
      expect(location(res)).toContain("discord=linked");
    });

    it("NEVER logs the user access token, on any join outcome", async () => {
      const spy = vi.spyOn(console, "error").mockImplementation(() => {});
      for (const thrown of [
        new MockMessagingApiError("403", 403, { message: "Missing Permissions" }),
        new MockMessagingApiError("400", 400, { message: "Bad request" }),
        new Error("ECONNRESET"),
      ]) {
        configureGuild();
        httpRequest.mockReset();
        httpRequest
          .mockResolvedValueOnce({ access_token: "SUPER-SECRET-TOKEN" })
          .mockResolvedValueOnce({ id: SNOWFLAKE })
          .mockRejectedValueOnce(thrown);
        await GET(req({ code: "c", state: createDiscordLinkState("user-1") }));
      }
      const logged = spy.mock.calls.flat().map(String).join(" ");
      expect(logged).not.toContain("SUPER-SECRET-TOKEN");
      spy.mockRestore();
    });

    it("NEVER persists the user access token, even on a successful join", async () => {
      configureGuild();
      httpRequest
        .mockResolvedValueOnce({ access_token: "SUPER-SECRET-TOKEN" })
        .mockResolvedValueOnce({ id: SNOWFLAKE })
        .mockResolvedValueOnce(undefined);
      await GET(req({ code: "c", state: createDiscordLinkState("user-1") }));
      expect(JSON.stringify(userUpdate.mock.calls[0][0])).not.toContain(
        "SUPER-SECRET-TOKEN",
      );
      expect(Object.keys(userUpdate.mock.calls[0][0].data).sort()).toEqual([
        "discordLinkedAt",
        "discordUserId",
      ]);
    });

    it("does NOT join, or link, a Discord account held by another Ripple user", async () => {
      // The unique-index refusal must survive the new step: no link, and no
      // join either, or we would put a stranger in the server on their behalf.
      configureGuild();
      mockDiscordOk();
      userFindUnique.mockResolvedValueOnce({ id: "user-other" });
      const res = await GET(req({ code: "c", state: createDiscordLinkState("user-1") }));
      expect(location(res)).toContain("discord=already_linked");
      expect(userUpdate).not.toHaveBeenCalled();
      expect(httpRequest).toHaveBeenCalledTimes(2);
    });
  });

  // ═══ THE ENTRY GATE ══════════════════════════════════════════════════════
  //
  // A free-tier member keeps the stored link but is not put in the guild.
  describe("entry gate — free tier keeps the link, not the join", () => {
    /** A plain FREE creator: the one shape `losesDiscordAccess` removes. */
    const FREE_USER = {
      id: "user-1", discordUserId: SNOWFLAKE, role: "CREATOR", isCreatorEnabled: false,
      adminRole: "USER", adminCapabilities: [], isCoachingAccount: false,
      plan: "FREE", creatorTrialAcceptedAt: null, creatorTrialCompletedAt: null, trialEndsAt: null,
      stripeSubscriptionId: null, trialDecisionMade: true, creatorTrialGrantedAt: null, scheduledPosts: [],
      teamMemberships: [], editorProfile: null,
    };
    /** The identity lookup (by discordUserId) finds nobody; the entitlement read (by id) returns `user`. */
    function readsUser(user: unknown) {
      userFindUnique.mockImplementation(async (args: { where: { discordUserId?: string } }) =>
        args.where.discordUserId ? null : user,
      );
    }

    const joinCalls = () =>
      httpRequest.mock.calls.filter(
        (c: unknown[]) => (c[1] as { method?: string } | undefined)?.method === "PUT" && /\/guilds\/987654321098765432\/members\//.test(String(c[0])),
      );

    it("not entitled: link stored, NO join, redirect discord=not_entitled", async () => {
      configureGuild();
      mockDiscordOk();
      readsUser(FREE_USER);
      const res = await GET(req({ code: "c", state: createDiscordLinkState("user-1") }));
      expect(location(res)).toBe("https://app.example.com/settings?discord=not_entitled");
      expect(userUpdate).toHaveBeenCalledTimes(1);
      expect(userUpdate.mock.calls[0][0].data.discordUserId).toBe(SNOWFLAKE);
      expect(httpRequest).toHaveBeenCalledTimes(2); // exchange + me, no join
      expect(joinCalls()).toHaveLength(0);
    });

    it("entitled: unchanged, joins and lands on discord=linked", async () => {
      configureGuild();
      mockDiscordOk();
      readsUser({ ...FREE_USER, plan: "PRO" });
      httpRequest.mockResolvedValueOnce(undefined);
      const res = await GET(req({ code: "c", state: createDiscordLinkState("user-1") }));
      expect(location(res)).toBe("https://app.example.com/settings?discord=linked");
      // The join itself, not a total count: immediate provisioning may add
      // reads when a member category is configured (the sealed QA env sets one).
      expect(joinCalls()).toHaveLength(1);
    });

    it("entitlement read fails: fails OPEN to today's behaviour", async () => {
      configureGuild();
      mockDiscordOk();
      userFindUnique.mockImplementation(async (args: { where: { discordUserId?: string } }) => {
        if (args.where.discordUserId) return null;
        throw new Error("db down");
      });
      httpRequest.mockResolvedValueOnce(undefined);
      const res = await GET(req({ code: "c", state: createDiscordLinkState("user-1") }));
      expect(location(res)).toBe("https://app.example.com/settings?discord=linked");
      // The join itself, not a total count: immediate provisioning may add
      // reads when a member category is configured (the sealed QA env sets one).
      expect(joinCalls()).toHaveLength(1);
    });
  });
});

vi.mock("@/lib/discord/identity-lock", () => ({ withDiscordIdentityLock: async (_id: string, fn: (tx: unknown) => Promise<unknown>) => fn((await import("@/lib/prisma")).prisma), discordIdentitySignal: () => undefined }));
