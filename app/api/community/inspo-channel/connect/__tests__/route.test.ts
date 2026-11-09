/**
 * GET /api/community/inspo-channel/connect — "Connect Discord" on the
 * community Inspo channel card. Builds Discord's bot-install URL; no network.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { NextRequest, NextResponse } from "next/server";

const { requireCommunityLeader, guardAdminImpersonation } = vi.hoisted(() => ({
  requireCommunityLeader: vi.fn(),
  guardAdminImpersonation: vi.fn(),
}));
vi.mock("@/lib/community/auth", () => ({ requireCommunityLeader }));
vi.mock("@/lib/admin/impersonation", () => ({ guardAdminImpersonation }));

import { GET } from "../route";
import { verifyBrandOAuthState, verifyCommunityOAuthState } from "@/lib/messaging/oauth-state";

function req(cookie?: string): NextRequest {
  return new NextRequest("http://localhost/api/community/inspo-channel/connect", {
    method: "GET",
    ...(cookie ? { headers: { cookie } } : {}),
  });
}

describe("GET /api/community/inspo-channel/connect", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    process.env.NEXT_PUBLIC_APP_URL = "https://app.example.com";
    process.env.NEXTAUTH_SECRET = "test-secret";
    process.env.DISCORD_CLIENT_ID = "client-123";
    requireCommunityLeader.mockResolvedValue({
      userId: "leader-1",
      communityId: "community-1",
      teamRole: "MANAGER",
      error: null,
    });
    guardAdminImpersonation.mockResolvedValue(null);
  });
  afterEach(() => {
    delete process.env.NEXT_PUBLIC_APP_URL;
    delete process.env.NEXTAUTH_SECRET;
    delete process.env.DISCORD_CLIENT_ID;
  });

  it("redirects to Discord's bot install with the drop and leaderboard attachment permissions, the shared callback, and a community+user-bound state", async () => {
    const res = await GET(req());
    const location = res.headers.get("location") ?? "";
    const url = new URL(location);
    expect(url.origin + url.pathname).toBe("https://discord.com/oauth2/authorize");
    expect(url.searchParams.get("client_id")).toBe("client-123");
    expect(url.searchParams.get("permissions")).toBe("309237697536");
    expect(url.searchParams.get("response_type")).toBe("code");
    expect(url.searchParams.get("redirect_uri")).toBe("https://app.example.com/api/oauth/discord/callback");
    expect(location).toContain("&scope=bot%20applications.commands");

    const state = url.searchParams.get("state");
    expect(verifyCommunityOAuthState(state)).toEqual({ communityId: "community-1", userId: "leader-1" });
    expect(verifyBrandOAuthState(state)).toBeNull();
  });

  it("propagates requireCommunityLeader's refusal (not a leader seat of a community)", async () => {
    const refusal = NextResponse.json({ error: "Community access required" }, { status: 403 });
    requireCommunityLeader.mockResolvedValue({ userId: null, communityId: null, error: refusal });
    expect(await GET(req())).toBe(refusal);
  });

  it("is refused in a read-only preview and in an admin act-as: the GET leads to a write", async () => {
    const preview = await GET(req("rc_impersonate=x"));
    expect(preview.status).toBe(403);
    expect(preview.headers.get("location")).toBeNull();

    const actAs = NextResponse.json({ error: "act-as" }, { status: 403 });
    guardAdminImpersonation.mockResolvedValue(actAs);
    expect(await GET(req())).toBe(actAs);
  });

  it("500s, never crashes, when the Discord client id is not configured", async () => {
    delete process.env.DISCORD_CLIENT_ID;
    delete process.env.DISCORD_APP_ID;
    expect((await GET(req())).status).toBe(500);
  });
});
