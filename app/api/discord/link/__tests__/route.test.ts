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
vi.mock("@/lib/prisma", () => ({
  prisma: {
    user: {
      findUnique: (...a: unknown[]) => findUnique(...a),
      update: (...a: unknown[]) => update(...a),
    },
  },
}));

const httpRequest = vi.fn();
vi.mock("@/lib/messaging/http", () => ({
  httpRequest: (...a: unknown[]) => httpRequest(...a),
}));

import { GET, DELETE } from "../route";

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
    findUnique.mockReset();
    update.mockReset();
    httpRequest.mockReset();
  });
  afterEach(() => {
    delete process.env.DISCORD_CLIENT_ID;
    delete process.env.DISCORD_APP_ID;
    delete process.env.DISCORD_CLIENT_SECRET;
    delete process.env.NEXTAUTH_SECRET;
    delete process.env.DISCORD_BOT_TOKEN;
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
        where: { id: "user-42" },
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
        expect.objectContaining({ where: { id: "user-me" } }),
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
});
