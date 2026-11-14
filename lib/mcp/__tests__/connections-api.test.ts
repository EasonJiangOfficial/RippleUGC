import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest, NextResponse } from "next/server";
import { grant, issuer, mocks, setupOAuth, user } from "./oauth-fixture";
import { GET } from "@/app/api/user/mcp-connections/route";
import { DELETE } from "@/app/api/user/mcp-connections/[id]/route";
import { hashToken, mintToken, verifyAccessToken } from "../tokens";
import type { McpConnectionsResponse } from "../connections-types";

const now = new Date("2026-11-13T12:00:00Z");
const findMany = vi.hoisted(() => vi.fn());
function request(cookie?: string) {
  return new NextRequest(`${issuer}/api/user/mcp-connections`, {
    headers: cookie === undefined ? {} : { cookie },
  });
}
function revoke(id = grant.id) {
  return DELETE(new NextRequest(`${issuer}/api/user/mcp-connections/${id}`, { method: "DELETE" }), {
    params: Promise.resolve({ id }),
  });
}

beforeEach(() => {
  setupOAuth();
  vi.useFakeTimers();
  vi.setSystemTime(now);
  Object.assign(mocks.prisma.mcpGrant, { findMany });
  findMany.mockResolvedValue([{ ...grant }]);
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); vi.restoreAllMocks(); });

describe("GET /api/user/mcp-connections", () => {
  it("SR-42 selects only this user's live refresh-backed grants, newest first, and returns the exact public shape", async () => {
    const res = await GET(request());
    expect(res.status).toBe(200);
    const body: McpConnectionsResponse = await res.json();
    expect(body).toEqual({
      available: true, eligible: true, reason: null, impersonating: false,
      serverUrl: `${issuer}/api/mcp`,
      connections: [{ id: grant.id, clientKind: "claude", host: "claude.ai",
        scopes: grant.scopes, createdAt: grant.createdAt.toISOString(), lastUsedAt: null }],
    });
    expect(findMany).toHaveBeenCalledWith({
      where: { userId: user.id, revokedAt: null, tokens: { some: { kind: "REFRESH", expiresAt: { gt: now } } } },
      orderBy: { createdAt: "desc" },
      select: { id: true, clientKind: true, redirectUri: true, scopes: true, createdAt: true, lastUsedAt: true },
    });
    expect(res.headers.get("cache-control")).toBe("no-store");
  });

  it.each(["127.0.0.1", "[::1]", "localhost"])("shows %s as localhost and serializes lastUsedAt", async host => {
    findMany.mockResolvedValue([{ ...grant, clientKind: "local", redirectUri: `http://${host}:53682/callback`, lastUsedAt: now }]);
    const body = await (await GET(request())).json();
    expect(body.connections[0]).toEqual({ id: grant.id, clientKind: "local", host: "localhost", scopes: grant.scopes,
      createdAt: grant.createdAt.toISOString(), lastUsedAt: now.toISOString() });
  });

  it("MCP_ISSUER unset returns 200, unavailable, no server URL and no connections", async () => {
    vi.stubEnv("MCP_ISSUER", "");
    const res = await GET(request());
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ available: false, eligible: false, reason: null, impersonating: false, serverUrl: null, connections: [] });
    expect(findMany).not.toHaveBeenCalled();
    expect(mocks.creator).not.toHaveBeenCalled(); // no lens queries while dark
  });

  it("a malformed MCP_ISSUER reads dark (200), never a 500 on every page", async () => {
    vi.stubEnv("MCP_ISSUER", "http://example.com");
    const res = await GET(request());
    expect(res.status).toBe(200);
    expect((await res.json()).available).toBe(false);
  });

  it.each(["OFF", "ADMIN"])("mode %s hides availability for a normal user while preserving revoke rows", async mode => {
    mocks.settings.mockResolvedValue({ mcpConnectorMode: mode });
    const body = await (await GET(request())).json();
    expect(body.available).toBe(false);
    expect(body.eligible).toBe(true);
    expect(body.connections).toHaveLength(1);
  });

  it("ADMIN mode admits an admin", async () => {
    mocks.settings.mockResolvedValue({ mcpConnectorMode: "ADMIN" });
    mocks.prisma.user.findUnique.mockResolvedValue({ ...user, adminRole: "ADMIN" });
    expect((await (await GET(request())).json()).available).toBe(true);
  });

  it.each([
    ["needs_plan", "plan"], ["staff", "staff"], ["brand_only", "brand_only"],
  ])("maps principal refusal %s to %s", async (refusal, reason) => {
    if (refusal === "needs_plan") mocks.plan.mockResolvedValue(false);
    if (refusal === "staff") mocks.staff.mockResolvedValue(true);
    if (refusal === "brand_only") { mocks.creator.mockResolvedValue(false); mocks.coach.mockResolvedValue(false); }
    const body = await (await GET(request())).json();
    expect(body.reason).toBe(reason);
    expect(body.eligible).toBe(false);
    expect(body.connections).toHaveLength(1);
  });

  it("admits a community-only coach without a creator plan", async () => {
    mocks.creator.mockResolvedValue(false);
    mocks.coach.mockResolvedValue(true);
    mocks.plan.mockResolvedValue(false);
    expect((await (await GET(request())).json()).eligible).toBe(true);
  });

  it.each(["admin_impersonation", "rc_impersonate", "rc_preview_role", "rc_student_view"])("detects even an empty %s cookie", async name => {
    expect((await (await GET(request(`${name}=`))).json()).impersonating).toBe(true);
  });
  it("detects requireSession actingAsTarget", async () => {
    mocks.requireSession.mockResolvedValue({ userId: user.id, actingAsTarget: true, error: null });
    const body = await (await GET(request())).json();
    expect(body.impersonating).toBe(true);
    expect(body.connections).toEqual([]); // the target's rows never leave the server
    expect(findMany).not.toHaveBeenCalled();
  });
  it("detects the admin impersonation guard", async () => {
    mocks.impersonation.mockResolvedValue(NextResponse.json({}, { status: 403 }));
    expect((await (await GET(request())).json()).impersonating).toBe(true);
  });
  it("returns 401 if principalRefusal finds a deleted user", async () => {
    mocks.actor.mockResolvedValue(null);
    expect((await GET(request())).status).toBe(401);
    expect(findMany).not.toHaveBeenCalled();
  });
});

describe("DELETE /api/user/mcp-connections/[id]", () => {
  it("SR-41 revokes atomically, deletes tokens, logs once, and the real verifier rejects the access token", async () => {
    const storedGrant = { ...grant, user: { ...user } };
    const raw = mintToken("ACCESS");
    const token = { kind: "ACCESS", tokenHash: hashToken(raw), expiresAt: new Date(now.getTime() + 3600_000), grant: storedGrant };
    let deleted = false;
    mocks.prisma.mcpToken.findUnique.mockImplementation(async () => deleted ? null : token);
    mocks.prisma.mcpGrant.updateMany.mockImplementation(async ({ where, data }) => {
      if (where.userId && where.userId !== storedGrant.userId) return { count: 0 };
      Object.assign(storedGrant, data);
      return { count: 1 };
    });
    mocks.prisma.mcpToken.deleteMany.mockImplementation(async () => { deleted = true; return { count: 2 }; });
    expect(await verifyAccessToken(raw)).not.toBeNull();
    mocks.prisma.mcpGrant.updateMany.mockClear();
    const res = await revoke();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
    expect(mocks.prisma.$transaction).toHaveBeenCalledTimes(1);
    expect(mocks.prisma.mcpGrant.updateMany).toHaveBeenCalledWith({
      where: { id: grant.id, userId: user.id, revokedAt: null }, data: { revokedAt: now, revokedReason: "user" },
    });
    expect(mocks.prisma.mcpToken.deleteMany).toHaveBeenCalledWith({ where: { grantId: grant.id } });
    expect(console.info).toHaveBeenCalledTimes(1);
    expect(JSON.parse(vi.mocked(console.info).mock.calls[0][0])).toMatchObject({ event: "revoke", userId: user.id, grantId: grant.id });
    expect(await verifyAccessToken(raw)).toBeNull();
    // A stale token row is also rejected by the durable grant revocation.
    mocks.prisma.mcpToken.findUnique.mockResolvedValue(token);
    expect(await verifyAccessToken(raw)).toBeNull();
  });

  it.each(["another-users-grant", "random-id", "already-revoked"])("SR-42 returns the same 404 for %s", async id => {
    mocks.prisma.mcpGrant.updateMany.mockResolvedValue({ count: 0 });
    const res = await revoke(id);
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: "Not found" });
    expect(mocks.prisma.mcpGrant.updateMany).toHaveBeenCalledWith(expect.objectContaining({ where: { id, userId: user.id, revokedAt: null } }));
    expect(mocks.prisma.mcpToken.deleteMany).not.toHaveBeenCalled();
    expect(console.info).not.toHaveBeenCalled();
  });

  it("allows access-removing revocation under admin act-as (C24)", async () => {
    mocks.requireSession.mockResolvedValue({ userId: "target-user", actingAsTarget: true, error: null });
    expect((await revoke()).status).toBe(200);
    expect(mocks.prisma.mcpGrant.updateMany).toHaveBeenCalledWith(expect.objectContaining({ where: { id: grant.id, userId: "target-user", revokedAt: null } }));
    expect(mocks.impersonation).not.toHaveBeenCalled();
  });
  it("does not log success if token deletion fails", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    mocks.prisma.mcpToken.deleteMany.mockRejectedValue(new Error("delete failed"));
    expect((await revoke()).status).toBe(500);
    expect(console.info).not.toHaveBeenCalled();
  });
});

it("SR-42 both settings endpoints return the session's 401 before accessing grants", async () => {
  mocks.requireSession.mockImplementation(async () => ({ userId: null, error: NextResponse.json({ error: "Unauthorized" }, { status: 401 }) }));
  expect((await GET(request())).status).toBe(401);
  expect((await revoke()).status).toBe(401);
  expect(findMany).not.toHaveBeenCalled();
  expect(mocks.prisma.$transaction).not.toHaveBeenCalled();
});
