import { beforeEach, afterEach, expect, it, vi } from "vitest";
import { setupOAuth, mocks, grant, clientId, form } from "./oauth-fixture";
import { POST } from "@/app/api/mcp-oauth/revoke/route";
import { mintToken } from "../tokens";
beforeEach(() => { setupOAuth(); });
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); });
it.each(["OFF", "ADMIN", "ALL"])("SR-21 refresh revoke works in %s", async mode => {
  mocks.settings.mockResolvedValue({ mcpConnectorMode: mode });
  mocks.prisma.mcpToken.findUnique.mockResolvedValue({ kind: "REFRESH", grantId: grant.id, grant });
  expect((await POST(form("revoke", { token: mintToken("REFRESH"), client_id: clientId }))).status).toBe(200);
  expect(mocks.prisma.mcpGrant.updateMany).toHaveBeenCalledWith(expect.objectContaining({ data: { revokedAt: expect.any(Date), revokedReason: "user" } }));
  expect(mocks.settings).not.toHaveBeenCalled();
  expect(mocks.rate).toHaveBeenCalledWith("mcp:rv:unknown", { maxRequests: 300, windowSec: 60 });
});
it("SR-21 an access token revokes only that token", async () => {
  mocks.prisma.mcpToken.findUnique.mockResolvedValue({ id: "token-1", kind: "ACCESS", grantId: grant.id, grant });
  expect((await POST(form("revoke", { token: mintToken("ACCESS"), client_id: clientId }))).status).toBe(200);
  expect(mocks.prisma.mcpToken.deleteMany).toHaveBeenCalledWith({ where: { id: "token-1" } }); expect(mocks.prisma.mcpGrant.updateMany).not.toHaveBeenCalled();
});
it("SR-21 a mismatched client or unknown token returns 200 without mutation", async () => {
  mocks.prisma.mcpToken.findUnique.mockResolvedValue({ id: "token", kind: "REFRESH", grantId: grant.id, grant });
  expect((await POST(form("revoke", { token: mintToken("REFRESH"), client_id: "other" }))).status).toBe(200);
  expect((await POST(form("revoke", { token: "invalid", client_id: clientId }))).status).toBe(200);
  mocks.prisma.mcpToken.findUnique.mockResolvedValue(null);
  expect((await POST(form("revoke", { token: mintToken("REFRESH"), client_id: clientId }))).status).toBe(200);
  expect(mocks.prisma.mcpGrant.updateMany).not.toHaveBeenCalled(); expect(mocks.prisma.mcpToken.deleteMany).not.toHaveBeenCalled();
});
it("SR-21 malformed input and internal failures return 200", async () => {
  mocks.prisma.mcpToken.findUnique.mockRejectedValue(new Error("db"));
  expect((await POST(form("revoke", { token: mintToken("REFRESH"), client_id: clientId }))).status).toBe(200);
  expect((await POST(form("revoke", {}))).status).toBe(200);
});

it("returns a no-store 429 and logs revoke_limited at the shared-IP limit", async () => {
  mocks.rate.mockResolvedValue({ allowed: false });
  const response = await POST(form("revoke", { token: mintToken("REFRESH"), client_id: clientId }));
  expect(response.status).toBe(429);
  expect(await response.json()).toEqual({ error: "slow_down" });
  expect(response.headers.get("cache-control")).toBe("no-store");
  expect(response.headers.get("pragma")).toBe("no-cache");
  expect(mocks.rate).toHaveBeenCalledWith("mcp:rv:unknown", { maxRequests: 300, windowSec: 60 });
  expect(console.info).toHaveBeenCalledExactlyOnceWith(JSON.stringify({ evt: "mcp.auth", event: "revoke_limited", clientAuth: "none" }));
  expect(mocks.prisma.mcpToken.findUnique).not.toHaveBeenCalled();
});
