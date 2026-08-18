/**
 * GET /api/oauth/discord/link — start the per-user identity link.
 *
 * The assertions that matter: `scope=identify` and NOTHING wider, the redirect
 * URI is built through appUrl() (so it matches the registered one byte for
 * byte), the state is signed and purpose-tagged, and a missing credential is a
 * clean 503 rather than a redirect into a Discord page that 400s.
 *
 * No network: this route only builds a URL.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { NextResponse } from "next/server";

const requireSession = vi.fn();
vi.mock("@/lib/session", () => ({
  requireSession: () => requireSession(),
}));

import { GET, discordLinkRedirectUri } from "../route";
import { verifyDiscordLinkState } from "@/lib/discord/link-state";

function locationOf(res: NextResponse): URL {
  return new URL(res.headers.get("location") ?? "https://invalid.example");
}

describe("GET /api/oauth/discord/link", () => {
  beforeEach(() => {
    process.env.NEXT_PUBLIC_APP_URL = "https://app.example.com";
    process.env.NEXTAUTH_SECRET = "test-secret";
    process.env.DISCORD_CLIENT_ID = "client-123";
    requireSession.mockReset().mockResolvedValue({ userId: "user-1", error: null });
  });
  afterEach(() => {
    delete process.env.NEXT_PUBLIC_APP_URL;
    delete process.env.NEXTAUTH_SECRET;
    delete process.env.DISCORD_CLIENT_ID;
    delete process.env.DISCORD_APP_ID;
  });

  it("requires a session", async () => {
    const err = NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    requireSession.mockResolvedValueOnce({ userId: null, error: err });
    const res = await GET();
    expect(res.status).toBe(401);
  });

  it("redirects to Discord with scope=identify and NOTHING wider", async () => {
    const url = locationOf(await GET());
    expect(url.origin + url.pathname).toBe("https://discord.com/oauth2/authorize");
    // `email` would be a scarier consent screen for zero gain; `guilds` lists
    // every server the person is in; a write scope has no business here.
    expect(url.searchParams.get("scope")).toBe("identify");
    expect(url.searchParams.get("client_id")).toBe("client-123");
    expect(url.searchParams.get("response_type")).toBe("code");
    // Someone who linked the WRONG Discord account must be able to fix it.
    expect(url.searchParams.get("prompt")).toBe("consent");
  });

  it("builds the redirect_uri through appUrl(), matching the registered one", async () => {
    const url = locationOf(await GET());
    expect(url.searchParams.get("redirect_uri")).toBe(
      "https://app.example.com/api/oauth/discord/link/callback",
    );
    expect(discordLinkRedirectUri()).toBe(
      url.searchParams.get("redirect_uri"),
    );
  });

  it("strips a trailing slash from the configured app URL (the bug that broke the brand flow)", async () => {
    process.env.NEXT_PUBLIC_APP_URL = "https://app.example.com/";
    const url = locationOf(await GET());
    expect(url.searchParams.get("redirect_uri")).toBe(
      "https://app.example.com/api/oauth/discord/link/callback",
    );
  });

  it("signs a purpose-tagged state carrying the SESSION user id", async () => {
    const url = locationOf(await GET());
    const state = url.searchParams.get("state");
    expect(state).toBeTruthy();
    expect(verifyDiscordLinkState(state)).toBe("user-1");
    // The raw user id is never in the query string in the clear.
    expect(state).not.toContain("user-1");
  });

  it("503s when DISCORD_CLIENT_ID is unset (never a redirect that 400s)", async () => {
    delete process.env.DISCORD_CLIENT_ID;
    const res = await GET();
    expect(res.status).toBe(503);
    expect((await res.json()).error).toContain("DISCORD_CLIENT_ID");
  });

  it("accepts DISCORD_APP_ID as the alias the rest of the repo also accepts", async () => {
    delete process.env.DISCORD_CLIENT_ID;
    process.env.DISCORD_APP_ID = "app-999";
    const url = locationOf(await GET());
    expect(url.searchParams.get("client_id")).toBe("app-999");
  });

  it("503s when NEXTAUTH_SECRET is unset — a flow it cannot finish is not started", async () => {
    delete process.env.NEXTAUTH_SECRET;
    const res = await GET();
    expect(res.status).toBe(503);
    expect((await res.json()).error).toContain("NEXTAUTH_SECRET");
  });
});
