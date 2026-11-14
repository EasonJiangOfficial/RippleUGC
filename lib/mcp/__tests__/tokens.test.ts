import { beforeEach, afterEach, expect, it, vi } from "vitest";
import { setupOAuth, mocks, grant, user, clientId } from "./oauth-fixture";
import { hashToken, mintToken, verifyAccessToken, rotateRefreshToken, verifyPkce } from "../tokens";
import { redactMcpSecrets } from "../redact";
import { createHash } from "node:crypto";
let access: string, refresh: string;
const now = new Date("2026-11-13T12:00:00Z");
function row(kind = "ACCESS") { return { id: "token-1", grantId: grant.id, tokenHash: hashToken(kind === "ACCESS" ? access : refresh), kind, expiresAt: new Date(now.getTime() + 3600_000), usedAt: null, grant: { ...grant, user: { ...user } } }; }
beforeEach(() => { setupOAuth(); vi.useFakeTimers(); vi.setSystemTime(now); access = mintToken("ACCESS"); refresh = mintToken("REFRESH"); mocks.prisma.mcpToken.findUnique.mockResolvedValue(row()); });
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); vi.restoreAllMocks(); });
function rotate(scope?: string) { return rotateRefreshToken(new URLSearchParams({ refresh_token: refresh, client_id: clientId, ...(scope !== undefined ? { scope } : {}) })); }
it("SR-17 mints independent opaque 32-byte tokens and sha256 hashes; redacts all prefixes", () => {
  const code = mintToken("CODE");
  expect(access).toMatch(/^rmcp_at_[A-Za-z0-9_-]{43}$/); expect(refresh).toMatch(/^rmcp_rt_[A-Za-z0-9_-]{43}$/); expect(code).toMatch(/^rmcp_ac_[A-Za-z0-9_-]{43}$/);
  expect(mintToken("ACCESS")).not.toBe(access); expect(hashToken(access)).toMatch(/^[a-f0-9]{64}$/);
  expect(redactMcpSecrets(`${access} ${refresh} ${code}`)).toBe("[redacted] [redacted] [redacted]");
});
it("SR-9 requires verifier syntax, length and the S256 digest", () => {
  const verifier = "a".repeat(43), challenge = createHash("sha256").update(verifier).digest("base64url");
  expect(verifyPkce(verifier, challenge)).toBe(true);
  expect(verifyPkce("a".repeat(42), challenge)).toBe(false); expect(verifyPkce("b".repeat(43), challenge)).toBe(false); expect(verifyPkce("a".repeat(129), challenge)).toBe(false);
});
it("SR-22 verifies by hash, runs staff check under the actor, throttles lastUsedAt", async () => {
  expect(await verifyAccessToken(access)).toMatchObject({ grant: { id: grant.id }, user });
  expect(mocks.prisma.mcpToken.findUnique).toHaveBeenCalledWith({ where: { tokenHash: hashToken(access) }, include: { grant: { include: { user: true } } } });
  expect(mocks.runActor).toHaveBeenCalled();
  expect(mocks.prisma.mcpGrant.updateMany).toHaveBeenCalledWith(expect.objectContaining({ where: { id: grant.id, revokedAt: null, OR: [{ lastUsedAt: null }, { lastUsedAt: { lt: new Date(now.getTime() - 300_000) } }] } }));
});
it.each(["expired", "revoked", "resource", "user", "password_reset", "kind", "missing"])("SR-22 rejects %s", async reason => {
  const token = row();
  if (reason === "expired") token.expiresAt = now;
  if (reason === "revoked") Object.assign(token.grant, { revokedAt: now, revokedReason: "password_change" });
  if (reason === "resource") token.grant.resource = "https://evil.test/api/mcp";
  if (reason === "user") Object.assign(token.grant, { user: null });
  if (reason === "password_reset") Object.assign(token.grant.user, { sessionsValidFrom: new Date(grant.createdAt.getTime() + 1) });
  if (reason === "kind") token.kind = "REFRESH";
  mocks.prisma.mcpToken.findUnique.mockResolvedValue(reason === "missing" ? null : token);
  expect(await verifyAccessToken(access)).toBeNull();
});
it("SR-14 revokes staff-only access and refresh grants", async () => {
  mocks.staff.mockResolvedValue(true);
  expect(await verifyAccessToken(access)).toBeNull();
  expect(mocks.prisma.mcpGrant.updateMany).toHaveBeenCalledWith(expect.objectContaining({ data: { revokedAt: now, revokedReason: "role_change" } }));
  mocks.prisma.mcpToken.findUnique.mockResolvedValue(row("REFRESH"));
  await expect(rotate()).rejects.toMatchObject({ error: "invalid_grant" });
});
it("SR-19 rotates with a conditional claim and stores only hashes with exact lifetimes", async () => {
  mocks.prisma.mcpToken.findUnique.mockResolvedValue(row("REFRESH"));
  const result = await rotate();
  expect(result.expires_in).toBe(3600); expect(result.refresh_token).not.toBe(refresh);
  const data = mocks.prisma.mcpToken.createMany.mock.lastCall![0].data;
  expect(data).toEqual([
    { grantId: grant.id, kind: "ACCESS", tokenHash: hashToken(result.access_token), expiresAt: new Date(now.getTime() + 3600_000) },
    { grantId: grant.id, kind: "REFRESH", tokenHash: hashToken(result.refresh_token), expiresAt: new Date(now.getTime() + 30 * 86400_000) },
  ]);
  expect(JSON.stringify(data)).not.toContain("rmcp_");
  expect(mocks.prisma.mcpToken.updateMany).toHaveBeenCalledWith({ where: { id: "token-1", usedAt: null, expiresAt: { gt: now } }, data: { usedAt: now } });
  expect(mocks.prisma.mcpToken.deleteMany).toHaveBeenCalledWith({ where: { grantId: grant.id, expiresAt: { lte: now } } });
});
it.each([0, 59000, 60000])("SR-19 lost claim or reuse at %d ms mints within grace", async age => {
  const token = { ...row("REFRESH"), usedAt: new Date(now.getTime() - age) };
  mocks.prisma.mcpToken.findUnique.mockResolvedValue(token); mocks.prisma.mcpToken.updateMany.mockResolvedValue({ count: 0 });
  expect((await rotate()).access_token).toMatch(/^rmcp_at_/);
});
it("SR-19 reuse after grace commits revocation and deletes all tokens before invalid_grant", async () => {
  mocks.prisma.mcpToken.findUnique.mockResolvedValue({ ...row("REFRESH"), usedAt: new Date(now.getTime() - 60001) }); mocks.prisma.mcpToken.updateMany.mockResolvedValue({ count: 0 });
  await expect(rotate()).rejects.toMatchObject({ error: "invalid_grant" });
  expect(mocks.prisma.mcpGrant.updateMany).toHaveBeenCalledWith(expect.objectContaining({ data: { revokedAt: now, revokedReason: "refresh_reuse" } }));
  expect(mocks.prisma.mcpToken.deleteMany).toHaveBeenCalledWith({ where: { grantId: grant.id } }); expect(mocks.prisma.mcpToken.createMany).not.toHaveBeenCalled();
});
it("SR-19 scope may narrow but cannot restore a removed permission", async () => {
  mocks.prisma.mcpToken.findUnique.mockResolvedValue(row("REFRESH"));
  expect((await rotate("ripple:read offline_access")).scope).toBe("ripple:read");
  mocks.prisma.mcpGrant.findUnique.mockResolvedValue({ ...grant, user, scopes: ["ripple:read"] });
  await expect(rotate("ripple:write")).rejects.toMatchObject({ error: "invalid_scope" });
  await expect(rotate("openid")).rejects.toMatchObject({ error: "invalid_scope" });
});
it.each(["OFF", "ADMIN"])("SR-3 refresh survives mode %s and a lapsed plan without lens checks", async mode => {
  mocks.settings.mockResolvedValue({ mcpConnectorMode: mode }); mocks.plan.mockResolvedValue(false); mocks.creator.mockResolvedValue(false);
  mocks.prisma.mcpToken.findUnique.mockResolvedValue(row("REFRESH"));
  expect((await rotate()).refresh_token).toMatch(/^rmcp_rt_/);
  expect(mocks.settings).not.toHaveBeenCalled(); expect(mocks.plan).not.toHaveBeenCalled(); expect(mocks.creator).not.toHaveBeenCalled();
});
it.each(["client", "expired", "revoked", "resource", "reset", "missing"])("SR-19 rejects refresh %s before minting", async failure => {
  const token = row("REFRESH");
  if (failure === "client") token.grant.clientId = "other";
  if (failure === "expired") token.expiresAt = now;
  if (failure === "revoked") Object.assign(token.grant, { revokedAt: now });
  if (failure === "resource") token.grant.resource = "other";
  if (failure === "reset") Object.assign(token.grant.user, { sessionsValidFrom: now });
  mocks.prisma.mcpToken.findUnique.mockResolvedValue(failure === "missing" ? null : token);
  await expect(rotate()).rejects.toMatchObject({ error: "invalid_grant" }); expect(mocks.prisma.mcpToken.createMany).not.toHaveBeenCalled();
});
it("does not rotate a grant revoked while waiting for its row lock", async () => {
  mocks.prisma.mcpToken.findUnique.mockResolvedValue(row("REFRESH")); mocks.prisma.mcpGrant.updateMany.mockResolvedValue({ count: 0 });
  await expect(rotate()).rejects.toMatchObject({ error: "invalid_grant" }); expect(mocks.prisma.mcpToken.createMany).not.toHaveBeenCalled();
});

it.each(["", "offline_access", "   "])("rejects refresh with an empty Ripple scope set without changing the grant: %j", async scope => {
  mocks.prisma.mcpToken.findUnique.mockResolvedValue(row("REFRESH"));
  await expect(rotate(scope)).rejects.toMatchObject({ error: "invalid_scope" });
  expect(mocks.prisma.$transaction).not.toHaveBeenCalled();
  expect(mocks.prisma.mcpGrant.updateMany).not.toHaveBeenCalled();
  expect(mocks.prisma.mcpToken.updateMany).not.toHaveBeenCalled();
  expect(mocks.prisma.mcpToken.createMany).not.toHaveBeenCalled();
});
it("keeps mandatory read when refreshing with write alone", async () => {
  mocks.prisma.mcpToken.findUnique.mockResolvedValue(row("REFRESH"));
  expect((await rotate("ripple:write")).scope).toBe("ripple:read ripple:write");
});
