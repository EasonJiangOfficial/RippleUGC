/**
 * GET /api/oauth/discord — the brand bot-install flow.
 *
 * This route previously had ZERO test coverage, which is exactly how the
 * 2026-08-10 bug went unnoticed for months: the redirect worked, the bot
 * joined the guild, messages sent — the only symptom was an empty slash
 * command picker, because the URL requested `scope=bot` and never
 * `applications.commands`. The assertion that matters here is the scope,
 * not "some URL got returned".
 *
 * No network: this route only builds a URL and redirects.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { NextResponse } from "next/server";

const requireBrandSession = vi.fn();
vi.mock("@/lib/brand-auth", () => ({
  requireBrandSession: () => requireBrandSession(),
}));

import { GET } from "../route";
import { verifyBrandOAuthState } from "@/lib/messaging/oauth-state";

function locationOf(res: NextResponse): URL {
  return new URL(res.headers.get("location") ?? "https://invalid.example");
}

describe("GET /api/oauth/discord", () => {
  beforeEach(() => {
    process.env.NEXT_PUBLIC_APP_URL = "https://app.example.com";
    process.env.NEXTAUTH_SECRET = "test-secret";
    process.env.DISCORD_CLIENT_ID = "client-123";
    requireBrandSession
      .mockReset()
      .mockResolvedValue({ brandId: "brand-1", error: null });
  });
  afterEach(() => {
    delete process.env.NEXT_PUBLIC_APP_URL;
    delete process.env.NEXTAUTH_SECRET;
    delete process.env.DISCORD_CLIENT_ID;
    delete process.env.DISCORD_APP_ID;
  });

  it("requires a brand session", async () => {
    const err = NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    requireBrandSession.mockResolvedValueOnce({ brandId: null, error: err });
    const res = await GET();
    expect(res.status).toBe(401);
  });

  it("redirects to Discord's authorize endpoint", async () => {
    const url = locationOf(await GET());
    expect(url.origin + url.pathname).toBe("https://discord.com/oauth2/authorize");
    expect(url.searchParams.get("client_id")).toBe("client-123");
    expect(url.searchParams.get("response_type")).toBe("code");
    expect(url.searchParams.get("permissions")).toBe("19456");
  });

  // GUARD: the actual bug. `bot` alone joins the guild but registers no slash
  // commands. Assert the scope CONTAINS applications.commands (not that the
  // URL merely changed), so dropping it again fails this test immediately.
  it("guard: requests both bot and applications.commands scopes", async () => {
    const url = locationOf(await GET());
    const scope = url.searchParams.get("scope");
    expect(scope).toContain("bot");
    expect(scope).toContain("applications.commands");
  });

  it("encodes the scope's space as %20 in the raw redirect URL (Discord's documented delimiter)", async () => {
    const res = await GET();
    const raw = res.headers.get("location") ?? "";
    expect(raw).toContain("scope=bot%20applications.commands");
    expect(raw).not.toContain("scope=bot+applications.commands");
  });

  it("signs a state carrying the SESSION brandId", async () => {
    const url = locationOf(await GET());
    const state = url.searchParams.get("state");
    expect(state).toBeTruthy();
    expect(verifyBrandOAuthState(state)).toBe("brand-1");
  });

  it("500s when DISCORD_CLIENT_ID is unset", async () => {
    delete process.env.DISCORD_CLIENT_ID;
    const res = await GET();
    expect(res.status).toBe(500);
    expect((await res.json()).error).toContain("DISCORD_CLIENT_ID");
  });

  it("accepts DISCORD_APP_ID as the alias the rest of the repo also accepts", async () => {
    delete process.env.DISCORD_CLIENT_ID;
    process.env.DISCORD_APP_ID = "app-999";
    const url = locationOf(await GET());
    expect(url.searchParams.get("client_id")).toBe("app-999");
  });
});
