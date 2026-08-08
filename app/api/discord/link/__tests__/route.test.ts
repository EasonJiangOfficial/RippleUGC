/**
 * /api/discord/link — the read + undo half of the identity link.
 *
 * Two properties matter here and neither is cosmetic:
 *
 *  1. UNLINK MUST ACTUALLY EXIST AND MUST CLEAR BOTH COLUMNS. `discordUserId`
 *     is @unique, so a creator who authorised the wrong Discord account had
 *     bricked BOTH accounts before this route: their own pointed at a
 *     non-member, and the right Discord account could never be linked because
 *     the unique index would send every attempt to `?discord=already_linked`.
 *  2. IT MUST DROP THE MEMBERSHIP CACHE. That cache holds `member: true` for
 *     up to five minutes keyed on the DISCORD id; without the flush an unlink
 *     leaves the auto-editing gate open for an account that is no longer
 *     attached to anybody.
 *
 * Nothing here reaches Discord or a database — prisma and the cache are mocked.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { NextRequest, NextResponse } from "next/server";

const requireSession = vi.fn();
vi.mock("@/lib/session", () => ({ requireSession: () => requireSession() }));

const prismaMock = vi.hoisted(() => ({
  user: { findUnique: vi.fn(), update: vi.fn() },
}));
vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }));

const clearDiscordMembershipCache = vi.fn();
vi.mock("@/lib/discord/membership", () => ({
  clearDiscordMembershipCache: () => clearDiscordMembershipCache(),
}));

import { GET, DELETE } from "../route";

const LINKED_AT = new Date("2026-08-05T10:00:00.000Z");
const DISCORD_ID = "222222222222222222";

function del(body: unknown | undefined): NextRequest {
  return new NextRequest("https://app/api/discord/link", {
    method: "DELETE",
    ...(body === undefined
      ? {}
      : { body: JSON.stringify(body), headers: { "Content-Type": "application/json" } }),
  });
}

let saved: Record<string, string | undefined>;

beforeEach(() => {
  vi.clearAllMocks();
  saved = {
    DISCORD_CLIENT_ID: process.env.DISCORD_CLIENT_ID,
    DISCORD_APP_ID: process.env.DISCORD_APP_ID,
    NEXTAUTH_SECRET: process.env.NEXTAUTH_SECRET,
  };
  process.env.DISCORD_CLIENT_ID = "client-id-1";
  process.env.NEXTAUTH_SECRET = "test-secret";
  delete process.env.DISCORD_APP_ID;
  requireSession.mockResolvedValue({ userId: "user-1", session: {}, error: null });
  prismaMock.user.findUnique.mockResolvedValue({
    discordUserId: null,
    discordLinkedAt: null,
  });
  prismaMock.user.update.mockResolvedValue({});
});

afterEach(() => {
  for (const [k, v] of Object.entries(saved)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
});

describe("GET /api/discord/link", () => {
  it("reports NOT linked for a fresh account, and where to start", async () => {
    const res = await GET();
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.linked).toBe(false);
    expect(body.linkedAt).toBeNull();
    expect(body.discordUserId).toBeNull();
    expect(body.startPath).toBe("/api/oauth/discord/link");
  });

  it("reports LINKED with the timestamp, so a button never still says Connect", async () => {
    prismaMock.user.findUnique.mockResolvedValue({
      discordUserId: DISCORD_ID,
      discordLinkedAt: LINKED_AT,
    });
    const body = await (await GET()).json();
    expect(body.linked).toBe(true);
    expect(body.linkedAt).toBe(LINKED_AT.toISOString());
    expect(body.discordUserId).toBe(DISCORD_ID);
  });

  it("reads the SESSION user, never a client-supplied id", async () => {
    await GET();
    expect(prismaMock.user.findUnique).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: "user-1" } }),
    );
  });

  it("selects ONLY the two link columns", async () => {
    await GET();
    const arg = prismaMock.user.findUnique.mock.calls[0][0];
    expect(Object.keys(arg.select).sort()).toEqual(["discordLinkedAt", "discordUserId"]);
  });

  it("says the deployment is UNCONFIGURED, and names what is missing", async () => {
    delete process.env.DISCORD_CLIENT_ID;
    const body = await (await GET()).json();
    expect(body.configured).toBe(false);
    expect(body.missingConfig).toEqual(["DISCORD_CLIENT_ID"]);
  });

  it("accepts DISCORD_APP_ID as the client-id alias, exactly as the link route does", async () => {
    delete process.env.DISCORD_CLIENT_ID;
    process.env.DISCORD_APP_ID = "app-id-1";
    const body = await (await GET()).json();
    expect(body.configured).toBe(true);
    expect(body.missingConfig).toEqual([]);
  });

  it("never returns a SECRET value — only the missing NAMES", async () => {
    delete process.env.DISCORD_CLIENT_ID;
    delete process.env.NEXTAUTH_SECRET;
    const text = await (await GET()).text();
    expect(text).toContain("NEXTAUTH_SECRET");
    expect(text).not.toContain("test-secret");
    expect(text).not.toContain("client-id-1");
  });

  it("503s rather than guessing when the database is unreachable", async () => {
    // Answering "not linked" on a read failure would show a Connect button to
    // someone already linked, who would then link a second time.
    prismaMock.user.findUnique.mockRejectedValue(new Error("db down"));
    const res = await GET();
    expect(res.status).toBe(503);
  });

  it("never caches the per-user answer at the HTTP layer", async () => {
    expect((await GET()).headers.get("cache-control")).toBe("no-store");
  });

  it("requires a session", async () => {
    requireSession.mockResolvedValue({
      userId: null,
      session: null,
      error: NextResponse.json({ error: "Unauthorized" }, { status: 401 }),
    });
    expect((await GET()).status).toBe(401);
    expect(prismaMock.user.findUnique).not.toHaveBeenCalled();
  });
});

describe("DELETE /api/discord/link — the unlink the backend never had", () => {
  it("clears BOTH columns for the session user", async () => {
    const res = await DELETE(del({ confirm: "DISCONNECT" }));
    expect(res.status).toBe(200);
    expect(prismaMock.user.update).toHaveBeenCalledWith({
      where: { id: "user-1" },
      data: { discordUserId: null, discordLinkedAt: null },
    });
  });

  it("drops the membership cache, so the gate cannot stay open on a stale hit", async () => {
    await DELETE(del({ confirm: "DISCONNECT" }));
    expect(clearDiscordMembershipCache).toHaveBeenCalledTimes(1);
  });

  it("answers with the fresh, UNLINKED status so the card re-renders honestly", async () => {
    const body = await (await DELETE(del({ confirm: "DISCONNECT" }))).json();
    expect(body).toMatchObject({ linked: false, linkedAt: null, discordUserId: null });
  });

  it("REFUSES a DELETE with no confirmation body", async () => {
    const res = await DELETE(del(undefined));
    expect(res.status).toBe(400);
    expect(prismaMock.user.update).not.toHaveBeenCalled();
    expect(clearDiscordMembershipCache).not.toHaveBeenCalled();
  });

  it("REFUSES a DELETE whose confirmation is wrong", async () => {
    for (const confirm of ["disconnect", "DELETE", "", true, null]) {
      vi.clearAllMocks();
      requireSession.mockResolvedValue({ userId: "user-1", session: {}, error: null });
      const res = await DELETE(del({ confirm }));
      expect(res.status, String(confirm)).toBe(400);
      expect(prismaMock.user.update).not.toHaveBeenCalled();
    }
  });

  it("requires a session", async () => {
    requireSession.mockResolvedValue({
      userId: null,
      session: null,
      error: NextResponse.json({ error: "Unauthorized" }, { status: 401 }),
    });
    const res = await DELETE(del({ confirm: "DISCONNECT" }));
    expect(res.status).toBe(401);
    expect(prismaMock.user.update).not.toHaveBeenCalled();
  });

  it("does NOT flush the cache when the write failed", async () => {
    prismaMock.user.update.mockRejectedValue(new Error("db down"));
    const res = await DELETE(del({ confirm: "DISCONNECT" }));
    expect(res.status).toBe(500);
    expect(clearDiscordMembershipCache).not.toHaveBeenCalled();
  });
});
