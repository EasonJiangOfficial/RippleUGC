import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { actor, call, issuer, mocks, request, setupMcp, token } from "./mcp-fixture";
import { authenticateMcpRequest, requireScopes, WRITE_TOOL_NAMES } from "../auth";

beforeEach(setupMcp);
afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks(); });
describe("ordered MCP authentication", () => {
  it("fails dark before mode, cookies and bearer", async () => {
    vi.stubEnv("MCP_ISSUER", "");
    expect((await authenticateMcpRequest(request()) as Response).status).toBe(404);
    expect(mocks.settings).not.toHaveBeenCalled();
  });
  it("checks OFF before cookies and credentials", async () => {
    mocks.settings.mockResolvedValue({ mcpConnectorMode: "OFF" });
    expect((await authenticateMcpRequest(request(undefined, { cookie: "rc_impersonate=x" })) as Response).status).toBe(503);
    expect(mocks.prisma.mcpToken.findUnique).not.toHaveBeenCalled();
  });
  it.each(["next-auth.session-token", "next-auth.session-token.1", "__Secure-next-auth.session-token", "__Secure-next-auth.session-token.0", "admin_impersonation", "rc_impersonate", "rc_preview_role", "rc_student_view"])("rejects %s before Origin and bearer", async cookie => {
    const res = await authenticateMcpRequest(request(undefined, { cookie: `harmless=yes; ${cookie}=forged`, origin: "https://evil.example" })) as Response;
    expect(res.status).toBe(400);
    expect(mocks.prisma.mcpToken.findUnique).not.toHaveBeenCalled();
  });
  it.each([issuer, "https://claude.ai", "https://claude.com", "https://chatgpt.com", "https://grok.com", "https://console.x.ai", "https://cursor.com", "https://www.cursor.com"])("accepts allowed Origin %s", async origin => {
    expect(await authenticateMcpRequest(request(undefined, { origin, cookie: "other=ok" }))).toHaveProperty("userId", "user-1");
  });
  it.each(["https://grok.com.evil.example", "http://grok.com", "https://x.ai", "https://evil.x.ai", "https://cursor.com.evil.example"])("refuses look-alike Origin %s", async origin => {
    expect((await authenticateMcpRequest(request(undefined, { origin })) as Response).status).toBe(403);
  });
  it("refuses a bad Origin before token lookup", async () => {
    expect((await authenticateMcpRequest(request(undefined, { origin: "https://evil.example" })) as Response).status).toBe(403);
    expect(mocks.prisma.mcpToken.findUnique).not.toHaveBeenCalled();
  });
  it("returns the exact challenge without a bearer and ignores query tokens", async () => {
    const req = request(undefined, { authorization: "" });
    const res = await authenticateMcpRequest(new Request(`${req.url}?access_token=secret`, req)) as Response;
    expect(res.status).toBe(401);
    expect(res.headers.get("www-authenticate")).toBe(`Bearer resource_metadata="${issuer}/.well-known/oauth-protected-resource/api/mcp", scope="ripple:read ripple:write"`);
  });
  it("runs the real per-request revocation check", async () => {
    const revoked = token();
    mocks.prisma.mcpToken.findUnique.mockResolvedValue({ ...revoked, grant: { ...revoked.grant, user: { ...revoked.grant.user, sessionsValidFrom: new Date("2026-02-01") } } });
    expect((await authenticateMcpRequest(request()) as Response).status).toBe(401);
  });
  it.each(["expired", "revoked", "resource", "missing user"])("refuses %s tokens", async reason => {
    const invalid = token();
    if (reason === "expired") invalid.expiresAt = new Date(0);
    if (reason === "resource") invalid.grant.resource = "https://evil.example/api/mcp";
    mocks.prisma.mcpToken.findUnique.mockResolvedValue({ ...invalid, grant: { ...invalid.grant,
      ...(reason === "revoked" ? { revokedAt: new Date() } : {}), ...(reason === "missing user" ? { user: null } : {}) } });
    expect((await authenticateMcpRequest(request()) as Response).status).toBe(401);
  });
  it("checks ADMIN after bearer and keeps session admin fields stripped", async () => {
    mocks.settings.mockResolvedValue({ mcpConnectorMode: "ADMIN" });
    expect((await authenticateMcpRequest(request()) as Response).status).toBe(503);
    mocks.prisma.user.findUnique.mockImplementation(async ({ where }) => ({ ...(await import("./mcp-fixture")).user(where.id), adminRole: "ADMIN" }));
    const a = await authenticateMcpRequest(request());
    expect(a).toHaveProperty("session.user.adminRole", "USER");
  });
  it("requires scope per message, including hidden write tools in arrays", async () => {
    const a = { ...await actor(), scopes: ["ripple:read"] as const };
    for (const name of WRITE_TOOL_NAMES) {
      const res = requireScopes([{ jsonrpc: "2.0", id: 2, method: "tools/list" }, call(name)], a)!;
      expect(res.status).toBe(403);
      expect(res.headers.get("www-authenticate")).toBe(`Bearer error="insufficient_scope", scope="ripple:read ripple:write", resource_metadata="${issuer}/.well-known/oauth-protected-resource/api/mcp"`);
    }
    expect(requireScopes(call(), a)).toBeNull();
  });
});
