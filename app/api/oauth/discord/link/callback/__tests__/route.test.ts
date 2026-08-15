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
vi.mock("@/lib/messaging/http", () => ({
  httpRequest: (...a: unknown[]) => httpRequest(...a),
  MessagingApiError: class extends Error {},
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

/** Default happy-path Discord answers: token exchange, then /users/@me. */
function mockDiscordOk(id: string = SNOWFLAKE) {
  httpRequest
    .mockResolvedValueOnce({ access_token: "tok-abc" })
    .mockResolvedValueOnce({ id, username: "sam" });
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
});
