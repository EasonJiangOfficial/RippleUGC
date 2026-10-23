/**
 * /api/discord/link — the user-facing read + undo for the Discord identity link.
 *
 * The assertions that matter are the security ones:
 *  - both verbs act on the SESSION user, and no id from the request is ever
 *    used to pick the row (the ownership check IS the session user id),
 *  - DELETE needs an explicit confirm body, so an accidental or replayed
 *    no-body DELETE is a 400 and not silent data loss,
 *  - unlink clears BOTH columns together (a dangling discordLinkedAt would make
 *    the card claim a date for a link that is gone),
 *  - the raw snowflake never leaves the server: the payload carries a display
 *    name or nothing,
 *  - missing config is reported by env NAME, never by value.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { NextRequest, NextResponse } from "next/server";

const requireSession = vi.fn();
vi.mock("@/lib/session", () => ({
  requireSession: () => requireSession(),
}));

const findUnique = vi.fn();
const update = vi.fn();
// The provisioning ledger the payload reads to answer "in the server, but are
// you SET UP yet?". It is a prisma read on a unique index and NOT another
// Discord call, so it never joins the `httpRequest` sequence below.
const provisionFindUnique = vi.fn();
vi.mock("@/lib/prisma", () => ({
  prisma: {
    user: {
      findUnique: (...a: unknown[]) => findUnique(...a),
      update: (...a: unknown[]) => update(...a),
      updateMany: (...a: unknown[]) => update(...a),
    },
    discordMemberProvision: {
      findUnique: (...a: unknown[]) => provisionFindUnique(...a),
    },
  },
}));

const httpRequest = vi.fn();
// The real error shape: `classifyDiscordError` (lib/discord/rest) branches on
// `status`, and the membership half of this payload is built from it. A bare
// Error here would collapse "not in the guild" and "Discord is down" into one
// answer, which is the exact distinction the card now depends on.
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

import { GET, DELETE } from "../route";
import { clearDiscordMembershipCache } from "@/lib/discord/membership";

const SNOWFLAKE = "123456789012345678";

function deleteReq(body: unknown | undefined): NextRequest {
  return new NextRequest("https://app.example.com/api/discord/link", {
    method: "DELETE",
    headers: { "Content-Type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

async function jsonOf(res: NextResponse): Promise<Record<string, unknown>> {
  return (await res.json()) as Record<string, unknown>;
}

describe("/api/discord/link", () => {
  beforeEach(() => {
    process.env.DISCORD_CLIENT_ID = "client-123";
    process.env.DISCORD_CLIENT_SECRET = "secret-123";
    process.env.NEXTAUTH_SECRET = "test-secret";
    delete process.env.DISCORD_BOT_TOKEN;
    requireSession.mockReset().mockResolvedValue({ userId: "user-1", error: null });
    provisionFindUnique.mockReset().mockResolvedValue(null);
    delete process.env.DISCORD_COMMUNITY_GUILD_ID;
    findUnique.mockReset();
    update.mockReset();
    httpRequest.mockReset();
    // The membership check memoises per process. Without this, one test's
    // answer would be served to the next one.
    clearDiscordMembershipCache();
  });
  afterEach(() => {
    delete process.env.DISCORD_CLIENT_ID;
    delete process.env.DISCORD_APP_ID;
    delete process.env.DISCORD_CLIENT_SECRET;
    delete process.env.NEXTAUTH_SECRET;
    delete process.env.DISCORD_BOT_TOKEN;
    delete process.env.DISCORD_COMMUNITY_GUILD_ID;
  });

  describe("GET", () => {
    it("requires a session", async () => {
      const err = NextResponse.json({ error: "Unauthorized" }, { status: 401 });
      requireSession.mockResolvedValueOnce({ userId: null, error: err });
      expect((await GET()).status).toBe(401);
      // Nothing was read at all — the session gate is before the query.
      expect(findUnique).not.toHaveBeenCalled();
    });

    it("reads ONLY the session user's own row (ownership is the session id)", async () => {
      requireSession.mockResolvedValue({ userId: "user-77", error: null });
      findUnique.mockResolvedValue({ discordUserId: null, discordLinkedAt: null });
      await GET();
      expect(findUnique).toHaveBeenCalledWith(
        expect.objectContaining({ where: { id: "user-77" } }),
      );
    });

    it("reports NOT connected with a start path when no link exists", async () => {
      findUnique.mockResolvedValue({ discordUserId: null, discordLinkedAt: null });
      const body = await jsonOf(await GET());
      expect(body.linked).toBe(false);
      expect(body.linkedAt).toBeNull();
      expect(body.discordUsername).toBeNull();
      expect(body.configured).toBe(true);
      expect(body.startPath).toBe("/api/oauth/discord/link");
    });

    it("reports CONNECTED with the linked date", async () => {
      findUnique.mockResolvedValue({
        discordUserId: SNOWFLAKE,
        discordLinkedAt: new Date("2026-08-09T12:00:00.000Z"),
      });
      const body = await jsonOf(await GET());
      expect(body.linked).toBe(true);
      expect(body.linkedAt).toBe("2026-08-09T12:00:00.000Z");
    });

    it("NEVER returns the raw snowflake, only a display name", async () => {
      process.env.DISCORD_BOT_TOKEN = "bot-token";
      httpRequest.mockResolvedValue({ username: "ripplefan", global_name: "Ripple Fan" });
      findUnique.mockResolvedValue({
        discordUserId: SNOWFLAKE,
        discordLinkedAt: new Date(),
      });
      const res = await GET();
      const body = await jsonOf(res);
      expect(body.discordUsername).toBe("Ripple Fan");
      // The id itself must not appear anywhere in the serialized payload.
      expect(JSON.stringify(body)).not.toContain(SNOWFLAKE);
      // And the bot token must not either.
      expect(JSON.stringify(body)).not.toContain("bot-token");
    });

    it("degrades to a nameless connected state when the bot lookup fails", async () => {
      process.env.DISCORD_BOT_TOKEN = "bot-token";
      httpRequest.mockRejectedValue(new Error("discord down"));
      findUnique.mockResolvedValue({
        discordUserId: SNOWFLAKE,
        discordLinkedAt: new Date(),
      });
      const body = await jsonOf(await GET());
      // Still linked: a name lookup failing must not read as "not connected",
      // which would invite a second link attempt.
      expect(body.linked).toBe(true);
      expect(body.discordUsername).toBeNull();
    });

    it("names the missing env vars, and never their values", async () => {
      delete process.env.DISCORD_CLIENT_SECRET;
      process.env.DISCORD_CLIENT_ID = "client-123";
      findUnique.mockResolvedValue({ discordUserId: null, discordLinkedAt: null });
      const body = await jsonOf(await GET());
      expect(body.configured).toBe(false);
      expect(body.missingConfig).toEqual(["DISCORD_CLIENT_SECRET"]);
      expect(JSON.stringify(body)).not.toContain("client-123");
    });

    it("503s rather than guessing when the database read fails", async () => {
      vi.spyOn(console, "error").mockImplementation(() => {});
      findUnique.mockRejectedValue(new Error("db down"));
      const res = await GET();
      // A "Connect" button shown to an already-linked user would send them
      // into a flow that can only end in already_linked.
      expect(res.status).toBe(503);
    });
  });

  describe("DELETE", () => {
    beforeEach(() => { findUnique.mockResolvedValue({discordUserId:SNOWFLAKE}); });
    it("requires a session", async () => {
      const err = NextResponse.json({ error: "Unauthorized" }, { status: 401 });
      requireSession.mockResolvedValueOnce({ userId: null, error: err });
      expect((await DELETE(deleteReq({ confirm: "DISCONNECT" }))).status).toBe(401);
      expect(update).not.toHaveBeenCalled();
    });

    it("refuses a DELETE with no confirmation body", async () => {
      const res = await DELETE(deleteReq(undefined));
      expect(res.status).toBe(400);
      expect(update).not.toHaveBeenCalled();
    });

    it("refuses a DELETE with the wrong confirmation value", async () => {
      const res = await DELETE(deleteReq({ confirm: "yes" }));
      expect(res.status).toBe(400);
      expect(update).not.toHaveBeenCalled();
    });

    it("clears BOTH columns, on the SESSION user only", async () => {
      requireSession.mockResolvedValue({ userId: "user-42", error: null });
      update.mockResolvedValue({});
      const res = await DELETE(deleteReq({ confirm: "DISCONNECT" }));
      expect(res.status).toBe(200);
      expect(update).toHaveBeenCalledWith({
        where: { id: "user-42", discordUserId: SNOWFLAKE },
        // A dangling discordLinkedAt would make the card say "Connected on
        // <date>" about a link that no longer exists.
        data: { discordUserId: null, discordLinkedAt: null },
      });
    });

    it("IGNORES a userId supplied in the body: ownership is the session, never a parameter", async () => {
      requireSession.mockResolvedValue({ userId: "user-me", error: null });
      update.mockResolvedValue({});
      await DELETE(
        deleteReq({ confirm: "DISCONNECT", userId: "victim", id: "victim" }),
      );
      expect(update).toHaveBeenCalledWith(
        expect.objectContaining({ where: { id: "user-me", discordUserId: SNOWFLAKE } }),
      );
      expect(JSON.stringify(update.mock.calls)).not.toContain("victim");
    });

    it("answers with a cleared payload so the card flips without a refetch", async () => {
      update.mockResolvedValue({});
      const body = await jsonOf(await DELETE(deleteReq({ confirm: "DISCONNECT" })));
      expect(body.linked).toBe(false);
      expect(body.linkedAt).toBeNull();
      expect(body.discordUsername).toBeNull();
    });

    it("500s when the write fails, and says nothing about the error internals", async () => {
      vi.spyOn(console, "error").mockImplementation(() => {});
      update.mockRejectedValue(new Error("db down"));
      const res = await DELETE(deleteReq({ confirm: "DISCONNECT" }));
      expect(res.status).toBe(500);
      expect(JSON.stringify(await jsonOf(res))).not.toContain("db down");
    });
  });

  // ═══ THE SERVER HALF ═════════════════════════════════════════════════════
  //
  // Being paid needs a LINK **and** a place in the guild, and the payout gate
  // refuses on either. The card cannot say which half is missing unless this
  // payload carries it, so these assert that it does, verbatim from the one
  // membership check, and that a check we could not RUN is never reported as
  // something the person failed to do.
  describe("GET — which half is missing", () => {
    const GUILD = "987654321098765432";

    function guildConfigured() {
      process.env.DISCORD_BOT_TOKEN = "bot-token";
      process.env.DISCORD_COMMUNITY_GUILD_ID = GUILD;
    }
    function linkedRow() {
      findUnique.mockResolvedValue({
        discordUserId: SNOWFLAKE,
        discordLinkedAt: new Date("2026-08-09T12:00:00.000Z"),
      });
    }

    it("says IN THE SERVER when Discord confirms the membership", async () => {
      guildConfigured();
      linkedRow();
      httpRequest
        .mockResolvedValueOnce({ global_name: "Ripple Fan" }) // username lookup
        .mockResolvedValueOnce({ user: { id: SNOWFLAKE } }); // guild member
      const body = await jsonOf(await GET());
      expect(body.linked).toBe(true);
      expect(body.inGuild).toBe(true);
      expect(body.membershipReason).toBe("member");
      expect(body.membershipUserActionable).toBe(false);
    });

    /**
     * ⛔ THE BUG THIS FIELD EXISTS FOR. The owner connected a second Discord
     * account, the card said "both halves are done", and then: *"I dont see
     * the new channel for me created"*. `guilds.join` adds a member with NO
     * role and NO channels; the sweep grants both up to ten minutes later. So
     * "member" alone must never be reported as "set up".
     */
    it("says a confirmed member is NOT set up until the sweep has stamped them", async () => {
      guildConfigured();
      linkedRow();
      provisionFindUnique.mockResolvedValue({ provisionedAt: null });
      httpRequest
        .mockResolvedValueOnce({ global_name: "Ripple Fan" })
        .mockResolvedValueOnce({ user: { id: SNOWFLAKE } });
      const body = await jsonOf(await GET());
      expect(body.inGuild).toBe(true);
      expect(body.provisioned).toBe(false);
      // A member the sweep has never seen is "still coming", not "unknown".
      expect(provisionFindUnique).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { guildId_discordUserId: { guildId: GUILD, discordUserId: SNOWFLAKE } },
        }),
      );
    });

    it("says set up once the sweep has stamped provisionedAt", async () => {
      guildConfigured();
      linkedRow();
      provisionFindUnique.mockResolvedValue({
        provisionedAt: new Date("2026-08-29T09:00:00.000Z"),
      });
      httpRequest
        .mockResolvedValueOnce({ global_name: "Ripple Fan" })
        .mockResolvedValueOnce({ user: { id: SNOWFLAKE } });
      expect((await jsonOf(await GET())).provisioned).toBe(true);
    });

    it("claims NOTHING about set-up for somebody who is not in the guild", async () => {
      // Null, not false: "not set up" would read as a wait that is not the
      // thing standing between them and their channels. Joining is.
      guildConfigured();
      linkedRow();
      httpRequest
        .mockResolvedValueOnce({ global_name: "Ripple Fan" })
        .mockRejectedValueOnce(new MockMessagingApiError("404", 404, {}));
      const body = await jsonOf(await GET());
      expect(body.inGuild).toBe(false);
      expect(body.provisioned).toBeNull();
      expect(provisionFindUnique).not.toHaveBeenCalled();
    });

    it("?fields=membership skips the uncached username lookup (the app-shell rejoin row)", async () => {
      guildConfigured();
      linkedRow();
      httpRequest.mockRejectedValueOnce(new MockMessagingApiError("404", 404, {})); // guild member only
      const body = await jsonOf(
        await GET(new NextRequest("http://localhost/api/discord/link?fields=membership")),
      );
      expect(httpRequest).toHaveBeenCalledTimes(1);
      expect(String(httpRequest.mock.calls[0][0])).not.toContain("/users/");
      expect(body.discordUsername).toBeNull();
      expect(body.membershipReason).toBe("not_in_guild");
    });

    it("says NOT IN THE SERVER, and that the person can fix it", async () => {
      guildConfigured();
      linkedRow();
      httpRequest
        .mockResolvedValueOnce({ global_name: "Ripple Fan" })
        .mockRejectedValueOnce(new MockMessagingApiError("404", 404, {}));
      const body = await jsonOf(await GET());
      expect(body.linked).toBe(true);
      expect(body.inGuild).toBe(false);
      expect(body.membershipReason).toBe("not_in_guild");
      // THEIR action, not ours: this is the one the invite link answers.
      expect(body.membershipUserActionable).toBe(true);
    });

    it("NEVER blames the person when WE could not check", async () => {
      // A 403 is our bot missing an intent or a permission. Telling somebody
      // "you have not joined" on the strength of it is a false accusation
      // attached to their money.
      guildConfigured();
      linkedRow();
      httpRequest
        .mockResolvedValueOnce({ global_name: "Ripple Fan" })
        .mockRejectedValueOnce(new MockMessagingApiError("403", 403, {}));
      const body = await jsonOf(await GET());
      expect(body.linked).toBe(true);
      expect(body.inGuild).toBe(false);
      expect(body.membershipReason).toBe("bot_misconfigured");
      expect(body.membershipUserActionable).toBe(false);
    });

    it("reports `not_configured` when this deployment has no community guild", async () => {
      linkedRow();
      const body = await jsonOf(await GET());
      expect(body.membershipReason).toBe("not_configured");
      // Not the person's fault either.
      expect(body.membershipUserActionable).toBe(false);
    });

    it("asks Discord NOTHING about an unlinked account", async () => {
      // There is no membership question about an account with no id, and
      // asking would be a wasted request on every settings page load.
      guildConfigured();
      findUnique.mockResolvedValue({ discordUserId: null, discordLinkedAt: null });
      const body = await jsonOf(await GET());
      expect(body.membershipReason).toBe("not_linked");
      expect(body.inGuild).toBe(false);
      expect(httpRequest).not.toHaveBeenCalled();
    });

    it("DELETE answers with the unlinked half too, so the card cannot go stale", async () => {
      guildConfigured();
      update.mockResolvedValue({});
      const body = await jsonOf(await DELETE(deleteReq({ confirm: "DISCONNECT" })));
      expect(body.linked).toBe(false);
      expect(body.inGuild).toBe(false);
      expect(body.membershipReason).toBe("not_linked");
    });
  });

  describe("entitled — the sweep's own predicate, for the session user", () => {
    const NOW = Date.now();
    const plainFree = {
      id: "user-1", discordUserId: SNOWFLAKE, role: "CREATOR", isCreatorEnabled: false, adminRole: "USER", adminCapabilities: [],
      isCoachingAccount: false, plan: "FREE", creatorTrialAcceptedAt: null, creatorTrialCompletedAt: null, trialEndsAt: null,
      stripeSubscriptionId: null, stripePriceId: null, planExpiresAt: null, trialDecisionMade: true, creatorTrialGrantedAt: null,
      scheduledPosts: [], teamMemberships: [], editorProfile: null,
    };
    /** The link-row read answers the row; the access read (selects `role`) answers `access`. */
    function reads(access: unknown) {
      findUnique.mockImplementation(async (args: { where: { id: string }; select: Record<string, unknown> }) => {
        if (args.select.role) {
          if (access instanceof Error) throw access;
          return access;
        }
        return { discordUserId: SNOWFLAKE, discordLinkedAt: new Date("2026-10-01T00:00:00.000Z") };
      });
    }

    it("is FALSE for a linked free-tier user, read for the SESSION user", async () => {
      reads(plainFree);
      const body = await jsonOf(await GET());
      expect(body.entitled).toBe(false);
      expect(findUnique).toHaveBeenCalledWith(expect.objectContaining({ where: { id: "user-1" }, select: expect.objectContaining({ role: true }) }));
    });

    it("is TRUE for a paid user", async () => {
      reads({ ...plainFree, plan: "PRO", stripeSubscriptionId: "sub_paid" });
      expect((await jsonOf(await GET())).entitled).toBe(true);
    });

    it("is TRUE for a live trial", async () => {
      reads({ ...plainFree, trialDecisionMade: false, creatorTrialAcceptedAt: new Date(NOW - 2 * 86_400_000) });
      expect((await jsonOf(await GET())).entitled).toBe(true);
    });

    it("fails OPEN to TRUE when the access read fails (unknown means keep)", async () => {
      reads(new Error("db down"));
      const res = await GET();
      expect(res.status).toBe(200);
      expect((await jsonOf(res)).entitled).toBe(true);
    });

    it("DELETE answers with it too, so a free user's card cannot regain the invite", async () => {
      reads(plainFree);
      update.mockResolvedValue({});
      expect((await jsonOf(await DELETE(deleteReq({ confirm: "DISCONNECT" })))).entitled).toBe(false);
    });
  });
});

vi.mock("@/lib/discord/identity-lock", () => ({ withDiscordIdentityLock: async (_id: string, fn: (tx: unknown) => Promise<unknown>) => fn((await import("@/lib/prisma")).prisma), discordIdentitySignal: () => undefined }));
