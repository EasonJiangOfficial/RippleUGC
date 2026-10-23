/**
 * The per-user Discord link flow — start + callback.
 *
 * This flow is NEW and is the only reason a membership check is possible at
 * all, so the tests are about what it must never do: request more scope than
 * the two it needs (`identify` to know who they are, `guilds.join` to put them
 * in OUR server in the same click), accept a state minted for the OTHER Discord
 * OAuth flow, bind a Discord account to the wrong Ripple user, or store a
 * Discord token.
 *
 * All HTTP is mocked. Nothing here reaches discord.com.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { NextRequest, NextResponse } from "next/server";

const requireSession = vi.fn();
vi.mock("@/lib/session", () => ({ requireSession: () => requireSession() }));

const httpRequest = vi.fn();
vi.mock("@/lib/messaging/http", () => ({
  httpRequest: (...a: unknown[]) => httpRequest(...a),
  MessagingApiError: class extends Error {},
}));

const prismaMock = vi.hoisted(() => ({
  user: { findUnique: vi.fn(), update: vi.fn() },
}));
vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }));

import { GET as START_HANDLER } from "../route";
import { GET as CALLBACK } from "../callback/route";
import { createDiscordLinkState } from "@/lib/discord/link-state";
import { createBrandOAuthState } from "@/lib/messaging/oauth-state";

const DISCORD_ID = "222222222222222222";

function req(params: Record<string, string> = {}): NextRequest {
  const url = new URL("https://app/api/oauth/discord/link/callback");
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
  return new NextRequest(url, { method: "GET" });
}

function locationOf(res: NextResponse): string {
  return res.headers.get("location") ?? "";
}

let saved: Record<string, string | undefined>;

beforeEach(() => {
  vi.clearAllMocks();
  saved = {
    NEXTAUTH_URL: process.env.NEXTAUTH_URL,
    NEXT_PUBLIC_APP_URL: process.env.NEXT_PUBLIC_APP_URL,
    NEXTAUTH_SECRET: process.env.NEXTAUTH_SECRET,
    DISCORD_CLIENT_ID: process.env.DISCORD_CLIENT_ID,
    DISCORD_CLIENT_SECRET: process.env.DISCORD_CLIENT_SECRET,
    DISCORD_APP_ID: process.env.DISCORD_APP_ID,
  };
  delete process.env.NEXT_PUBLIC_APP_URL;
  process.env.NEXTAUTH_URL = "https://app";
  process.env.NEXTAUTH_SECRET = "test-secret";
  process.env.DISCORD_CLIENT_ID = "client-id-1";
  process.env.DISCORD_CLIENT_SECRET = "client-secret-1";
  requireSession.mockResolvedValue({ userId: "user-1", session: {}, error: null });
  prismaMock.user.findUnique.mockResolvedValue(null);
  prismaMock.user.update.mockResolvedValue({});
});

afterEach(() => {
  for (const [k, v] of Object.entries(saved)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
});

/**
 * The start route now reads `?returnTo=` off the request (owner 2026-08-27:
 * *"joining the discord should be in their settings too"* — an editor who
 * connects from /editor/settings must come back to /editor/settings, not to the
 * callback's hard-coded editor default). So it takes the `NextRequest` Next has
 * always passed it. Every pre-existing assertion is UNCHANGED; this shim only
 * supplies the argument the signature now names.
 */
const START = (returnTo?: string) =>
  START_HANDLER(
    new NextRequest(
      returnTo === undefined
        ? "https://test.local/api/oauth/discord/link"
        : `https://test.local/api/oauth/discord/link?returnTo=${encodeURIComponent(returnTo)}`,
    ),
  );

describe("GET /api/oauth/discord/link — starting the flow", () => {
  /**
   * ⚠️ THE ALLOWLIST IS THE ONLY THING BETWEEN A SIGNED `returnTo` AND AN OPEN
   * REDIRECT. The callback trusts the value BECAUSE it was allowlisted before
   * it was signed. If these two ever go green with an arbitrary path, the
   * callback is a redirector.
   */
  it("signs an ALLOWLISTED returnTo into the state", async () => {
    const url = new URL(locationOf((await START("/editor/settings")) as NextResponse));
    const { verifyDiscordLinkStatePayload } = await import("@/lib/discord/link-state");
    expect(verifyDiscordLinkStatePayload(url.searchParams.get("state"))).toMatchObject({
      userId: "user-1",
      returnTo: "/editor/settings",
    });
  });

  it("DROPS a returnTo that is not on the allowlist", async () => {
    for (const evil of ["https://evil.example", "//evil.example", "/admin", "/editor/settings/../../x"]) {
      const url = new URL(locationOf((await START(evil)) as NextResponse));
      const { verifyDiscordLinkStatePayload } = await import("@/lib/discord/link-state");
      expect(
        verifyDiscordLinkStatePayload(url.searchParams.get("state"))?.returnTo,
      ).toBeNull();
    }
  });

  it("requests identify AND guilds.join, and nothing else", async () => {
    // `guilds.join` is what makes connecting ONE step: the callback uses the
    // same token to PUT the person into the community guild. Without it a
    // person can link and still be unpayable, having never joined.
    const res = await START();
    const url = new URL(locationOf(res as NextResponse));
    const scope = url.searchParams.get("scope") ?? "";
    expect(scope.split(" ").sort()).toEqual(["guilds.join", "identify"]);
  });

  it("does NOT request email, the guild LIST, or guilds.members.read", async () => {
    // `guilds` would list every server the person is in — a large privacy ask
    // for one bit about one server, which the bot token already answers.
    // `guilds.join` only lets us ADD them to a server; it reads nothing.
    const scope = new URL(locationOf((await START()) as NextResponse)).searchParams.get("scope") ?? "";
    const requested = scope.split(" ");
    expect(requested).not.toContain("email");
    expect(requested).not.toContain("guilds");
    expect(requested).not.toContain("guilds.members.read");
    expect(requested).not.toContain("bot");
  });

  it("sends a signed state bound to the SESSION user", async () => {
    const url = new URL(locationOf((await START()) as NextResponse));
    const { verifyDiscordLinkState } = await import("@/lib/discord/link-state");
    expect(verifyDiscordLinkState(url.searchParams.get("state"))).toBe("user-1");
  });

  it("uses the canonical app URL for redirect_uri (no trailing-slash drift)", async () => {
    process.env.NEXTAUTH_URL = "https://app/";
    const url = new URL(locationOf((await START()) as NextResponse));
    expect(url.searchParams.get("redirect_uri")).toBe(
      "https://app/api/oauth/discord/link/callback",
    );
  });

  it("refuses unauthenticated callers", async () => {
    requireSession.mockResolvedValue({
      userId: null,
      session: null,
      error: NextResponse.json({ error: "Unauthorized" }, { status: 401 }),
    });
    expect((await START()).status).toBe(401);
  });

  /**
   * Ported from main's copy of this suite at the production -> V2 merge
   * (2026-08-10). The epic reads the client id through
   * `discordLinkClientId()`, which accepts DISCORD_APP_ID as an alias; main
   * read `process.env.DISCORD_CLIENT_ID || process.env.DISCORD_APP_ID`
   * inline. The shared helper won, so the alias needs a test on THIS side or
   * the behaviour main guarded becomes unguarded by the merge.
   */
  it("accepts DISCORD_APP_ID as the alias the rest of the repo also accepts", async () => {
    delete process.env.DISCORD_CLIENT_ID;
    process.env.DISCORD_APP_ID = "app-999";
    const url = new URL(locationOf((await START()) as NextResponse));
    expect(url.searchParams.get("client_id")).toBe("app-999");
  });

  it("fails closed with a clear 503 when DISCORD_CLIENT_ID is unset", async () => {
    delete process.env.DISCORD_CLIENT_ID;
    delete process.env.DISCORD_APP_ID;
    const res = await START();
    expect(res.status).toBe(503);
    expect((await res.json()).error).toMatch(/DISCORD_CLIENT_ID/);
  });

  it("fails closed when it cannot SIGN the state", async () => {
    delete process.env.NEXTAUTH_SECRET;
    const res = await START();
    expect(res.status).toBe(503);
    expect((await res.json()).error).toMatch(/NEXTAUTH_SECRET/);
  });
});

describe("GET /api/oauth/discord/link/callback", () => {
  function happyDiscord(id = DISCORD_ID) {
    httpRequest
      .mockResolvedValueOnce({ access_token: "user-access-token" })
      .mockResolvedValueOnce({ id });
  }

  it("stores the Discord snowflake on the signed-in user", async () => {
    happyDiscord();
    const res = await CALLBACK(req({ code: "c", state: createDiscordLinkState("user-1") }));
    expect(locationOf(res)).toBe("https://app/settings?discord=linked");
    expect(prismaMock.user.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "user-1" },
        data: expect.objectContaining({ discordUserId: DISCORD_ID }),
      }),
    );
  });

  it("stores NO Discord access or refresh token", async () => {
    happyDiscord();
    await CALLBACK(req({ code: "c", state: createDiscordLinkState("user-1") }));
    const written = prismaMock.user.update.mock.calls[0][0].data as Record<string, unknown>;
    expect(Object.keys(written).sort()).toEqual(["discordLinkedAt", "discordUserId"]);
  });

  it("REJECTS a state minted for another user (IDOR)", async () => {
    const res = await CALLBACK(req({ code: "c", state: createDiscordLinkState("user-99") }));
    expect(locationOf(res)).toContain("discord=invalid_state");
    expect(prismaMock.user.update).not.toHaveBeenCalled();
  });

  it("REJECTS a brand bot-install state replayed here", async () => {
    const res = await CALLBACK(req({ code: "c", state: createBrandOAuthState("user-1") }));
    expect(locationOf(res)).toContain("discord=invalid_state");
    expect(prismaMock.user.update).not.toHaveBeenCalled();
  });

  it("REJECTS a missing state", async () => {
    const res = await CALLBACK(req({ code: "c" }));
    expect(locationOf(res)).toContain("discord=invalid_state");
  });

  it("refuses a Discord account already linked to a DIFFERENT Ripple user", async () => {
    // Two Ripple accounts sharing one guild membership would both pass the
    // auto-editing gate.
    happyDiscord();
    prismaMock.user.findUnique.mockResolvedValue({ id: "someone-else" });
    const res = await CALLBACK(req({ code: "c", state: createDiscordLinkState("user-1") }));
    expect(locationOf(res)).toContain("discord=already_linked");
    expect(prismaMock.user.update).not.toHaveBeenCalled();
  });

  it("allows RE-linking the same Discord account to the same user", async () => {
    happyDiscord();
    prismaMock.user.findUnique.mockResolvedValue({ id: "user-1" });
    const res = await CALLBACK(req({ code: "c", state: createDiscordLinkState("user-1") }));
    expect(locationOf(res)).toContain("discord=linked");
    expect(prismaMock.user.update).toHaveBeenCalled();
  });

  it("handles the user denying consent", async () => {
    const res = await CALLBACK(req({ error: "access_denied" }));
    expect(locationOf(res)).toContain("discord=denied");
    expect(httpRequest).not.toHaveBeenCalled();
  });

  it("redirects (never 500s) when the token exchange fails", async () => {
    httpRequest.mockRejectedValueOnce(new Error("bad code"));
    const res = await CALLBACK(req({ code: "c", state: createDiscordLinkState("user-1") }));
    expect(locationOf(res)).toContain("discord=exchange_failed");
    expect(prismaMock.user.update).not.toHaveBeenCalled();
  });

  it("redirects when /users/@me returns something that is not a snowflake", async () => {
    httpRequest
      .mockResolvedValueOnce({ access_token: "t" })
      .mockResolvedValueOnce({ id: "not-an-id" });
    const res = await CALLBACK(req({ code: "c", state: createDiscordLinkState("user-1") }));
    expect(locationOf(res)).toContain("discord=identify_failed");
    expect(prismaMock.user.update).not.toHaveBeenCalled();
  });

  it("fails closed when the client credentials are unset", async () => {
    delete process.env.DISCORD_CLIENT_SECRET;
    const res = await CALLBACK(req({ code: "c", state: createDiscordLinkState("user-1") }));
    expect(locationOf(res)).toContain("discord=not_configured");
    expect(httpRequest).not.toHaveBeenCalled();
  });

  it("uses the SAME redirect_uri in the exchange as the authorize step", async () => {
    happyDiscord();
    await CALLBACK(req({ code: "c", state: createDiscordLinkState("user-1") }));
    const body = String((httpRequest.mock.calls[0][1] as { body: string }).body);
    expect(body).toContain(
      encodeURIComponent("https://app/api/oauth/discord/link/callback"),
    );
  });

  it("refuses unauthenticated callers", async () => {
    requireSession.mockResolvedValue({
      userId: null,
      session: null,
      error: NextResponse.json({ error: "Unauthorized" }, { status: 401 }),
    });
    expect((await CALLBACK(req({ code: "c" }))).status).toBe(401);
  });
});

// The real advisory-lock races run against disposable Postgres; this HTTP
// fixture keeps identity ownership writes on its mocked transaction client.
vi.mock("@/lib/discord/identity-lock", () => ({
  withDiscordIdentityLock: async (_id: string, operation: (tx: unknown) => Promise<unknown>) => operation(prismaMock),
  discordIdentitySignal: () => undefined,
}));
