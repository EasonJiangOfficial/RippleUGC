import { beforeEach, afterEach, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
import { setupOAuth, mocks, issuer, clientId, redirectUri, form, grant, user } from "./oauth-fixture";
import { POST } from "@/app/api/mcp-oauth/token/route";
import { GET as authorize } from "@/app/api/mcp-oauth/authorize/route";
import { POST as decide } from "@/app/api/mcp-oauth/decision/route";
import { hashToken, mintCode, mintToken } from "../tokens";
let code: string, store: Map<string, string>;
const verifier = "a".repeat(43);
beforeEach(async () => {
  store = setupOAuth();
  code = await mintCode({ userId: user.id, clientId, clientKind: "claude", redirectUri, codeChallenge: createHash("sha256").update(verifier).digest("base64url"), scopes: ["ripple:read", "ripple:write"], resource: `${issuer}/api/mcp` });
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); vi.unstubAllGlobals(); });
function token(extra: Record<string, string> = {}) { return POST(form("token", { grant_type: "authorization_code", code, code_verifier: verifier, client_id: clientId, redirect_uri: redirectUri, ...extra })); }
it("runs authorize → consent decision → code exchange with actual route handlers", async () => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({ client_id: clientId, redirect_uris: [redirectUri] })));
  const authorization = await authorize(new Request(`${issuer}/api/mcp-oauth/authorize?${new URLSearchParams({ client_id: clientId, redirect_uri: redirectUri, response_type: "code", code_challenge_method: "S256", code_challenge: createHash("sha256").update(verifier).digest("base64url"), state: "round-trip" })}`));
  expect(authorization.status).toBe(302);
  const rid = new URL(authorization.headers.get("location")!).searchParams.get("req");
  const decision = await decide(new Request(`${issuer}/api/mcp-oauth/decision`, { method: "POST", headers: { origin: issuer, "content-type": "application/json" }, body: JSON.stringify({ rid, approve: true, write: true }) }));
  expect(decision.status).toBe(200);
  const destination = new URL((await decision.json()).redirectTo);
  expect(destination.searchParams.get("state")).toBe("round-trip");
  code = destination.searchParams.get("code")!;
  expect((await token()).status).toBe(200);
  expect((await token()).status).toBe(400);
});
it("SR-18/20 exchanges a code with public PKCE, ignores assertions, writes the tombstone", async () => {
  const response = await token({ client_assertion: "SECRET_ASSERTION", client_assertion_type: "private_key_jwt" });
  expect(response.status).toBe(200); expect(response.headers.get("cache-control")).toBe("no-store"); expect(response.headers.get("pragma")).toBe("no-cache");
  expect(await response.json()).toEqual({ access_token: expect.stringMatching(/^rmcp_at_[A-Za-z0-9_-]{43}$/), token_type: "Bearer", expires_in: 3600, refresh_token: expect.stringMatching(/^rmcp_rt_[A-Za-z0-9_-]{43}$/), scope: "ripple:read ripple:write" });
  expect(mocks.prisma.$transaction).toHaveBeenCalledTimes(1);
  expect(store.get(`mcp:codeused:${hashToken(code)}`)).toBe(grant.id);
  expect(mocks.redis.set).toHaveBeenLastCalledWith(`mcp:codeused:${hashToken(code)}`, grant.id, "EX", 600);
  const logs = vi.mocked(console.info).mock.calls.flat().join(" ");
  expect(logs).toContain('"clientAuth":"assertion_ignored"'); expect(logs).not.toContain("SECRET_ASSERTION"); expect(logs).not.toContain(code); expect(logs).not.toContain(verifier);
  expect(mocks.rate).toHaveBeenCalledWith("mcp:tk:unknown", { maxRequests: 300, windowSec: 60 });
});
it("SR-18 code reuse revokes the grant and returns invalid_grant", async () => {
  expect((await token()).status).toBe(200);
  const reused = await token(); expect(reused.status).toBe(400); expect(await reused.json()).toEqual({ error: "invalid_grant" });
  expect(mocks.prisma.mcpGrant.updateMany).toHaveBeenCalledWith({ where: { id: grant.id, revokedAt: null }, data: { revokedAt: expect.any(Date), revokedReason: "code_reuse" } });
  expect(mocks.prisma.mcpToken.deleteMany).toHaveBeenCalledWith({ where: { grantId: grant.id } });
  expect(mocks.prisma.mcpGrant.create).toHaveBeenCalledTimes(1);
});
const invalidBindings: Record<string, string>[] = [
  { code_verifier: "b".repeat(43), client_assertion: "junk" },
  { client_id: "https://chatgpt.com/metadata" }, { redirect_uri: "https://claude.com/api/mcp/auth_callback" },
  { resource: "https://evil.test/api/mcp" }, { code: "rmcp_ac_" + "x".repeat(43) },
];
it.each(invalidBindings)("SR-18 rechecks code bindings %j", async extra => {
  const response = await token(extra); expect(await response.json()).toEqual({ error: "invalid_grant" }); expect(mocks.prisma.mcpGrant.create).not.toHaveBeenCalled();
});
it("SR-18 permits a different loopback port in the token exchange", async () => {
  code = await mintCode({ userId: user.id, clientId, clientKind: "claude-code", redirectUri: "http://localhost:3000/callback", codeChallenge: createHash("sha256").update(verifier).digest("base64url"), scopes: ["ripple:read"], resource: `${issuer}/api/mcp` });
  expect((await token({ redirect_uri: "http://localhost:4000/callback", resource: `${issuer}/api/mcp/` })).status).toBe(200);
});
it("SR-20 rejects JSON, malformed/oversized forms and duplicate parameters", async () => {
  const json = await POST(new Request(`${issuer}/api/mcp-oauth/token`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" }));
  expect(json.status).toBe(400); expect(await json.json()).toEqual({ error: "invalid_request" });
  const duplicate = form("token", { grant_type: "authorization_code" });
  const duplicateRequest = new Request(duplicate.url, { method: "POST", headers: duplicate.headers, body: "grant_type=authorization_code&grant_type=refresh_token" });
  expect((await POST(duplicateRequest)).status).toBe(400);
  expect((await token({ client_assertion: "a".repeat(17000) })).status).toBe(400);
});
it.each(["OFF", "ADMIN"])("SR-3 refuses code exchange in mode %s for a regular user", async mode => {
  mocks.settings.mockResolvedValue({ mcpConnectorMode: mode });
  const response = await token(); expect(response.status).toBe(503); expect(await response.json()).toEqual({ error: "temporarily_unavailable" }); expect(mocks.prisma.mcpGrant.create).not.toHaveBeenCalled();
});
it("SR-3 admits raw DB admins under ADMIN", async () => {
  mocks.settings.mockResolvedValue({ mcpConnectorMode: "ADMIN" }); mocks.prisma.user.findUnique.mockResolvedValue({ adminRole: "ADMIN" });
  expect((await token()).status).toBe(200);
});
it.each(["OFF", "ADMIN"])("SR-3 refresh route works in mode %s", async mode => {
  mocks.settings.mockResolvedValue({ mcpConnectorMode: mode });
  mocks.prisma.mcpToken.findUnique.mockResolvedValue({ id: "rt", grantId: grant.id, kind: "REFRESH", expiresAt: new Date(Date.now() + 60000), usedAt: null, grant: { ...grant, user } });
  expect((await token({ grant_type: "refresh_token", refresh_token: mintToken("REFRESH") })).status).toBe(200);
  expect(mocks.settings).not.toHaveBeenCalled();
});
it.each(["staff", "no_lens", "missing_user", "plan"])("SR-14 code exchange refuses %s under the actor", async failure => {
  if (failure === "staff") mocks.staff.mockResolvedValue(true);
  if (failure === "no_lens") mocks.creator.mockResolvedValue(false);
  if (failure === "missing_user") mocks.actor.mockResolvedValue(null);
  if (failure === "plan") mocks.plan.mockResolvedValue(false);
  expect((await token()).status).toBe(400); expect(mocks.prisma.mcpGrant.create).not.toHaveBeenCalled();
});
it("Redis failure before exchange fails closed", async () => {
  mocks.redis.getdel.mockRejectedValue(new Error("redis"));
  expect((await token()).status).toBe(503); expect(mocks.prisma.mcpGrant.create).not.toHaveBeenCalled();
});
it("tombstone write failure revokes minted credentials and releases no token", async () => {
  mocks.redis.set.mockRejectedValue(new Error("redis"));
  const response = await token(); expect(response.status).toBe(503); expect(await response.json()).toEqual({ error: "temporarily_unavailable" });
  expect(mocks.prisma.mcpGrant.updateMany).toHaveBeenCalledWith(expect.objectContaining({ data: { revokedAt: expect.any(Date), revokedReason: "code_reuse" } }));
});
it("a failed DB transaction releases no token or tombstone", async () => {
  mocks.prisma.$transaction.mockRejectedValue(new Error("db"));
  expect((await token()).status).toBe(503); expect(store.has(`mcp:codeused:${hashToken(code)}`)).toBe(false);
});
it("SR-16 enqueues the new-connection mail after the response, once per grant", async () => {
  const response = await token();
  expect(response.status).toBe(200);
  expect(mocks.enqueueEmail).not.toHaveBeenCalled();
  expect(mocks.afterCbs).toHaveLength(1);
  await mocks.afterCbs[0]();
  expect(mocks.enqueueEmail).toHaveBeenCalledWith(expect.objectContaining({ messageKey: `mcp-new-connection:${grant.id}`, to: user.email, costOwnerUserId: user.id, subject: "Claude was connected to your RippleUGC account" }));
  expect(mocks.enqueueEmail.mock.calls[0][0].html).toContain(`${issuer}/settings#ai`);
});
it("SR-16 a failed enqueue never surfaces; refresh and failed exchanges send nothing", async () => {
  mocks.enqueueEmail.mockRejectedValue(new Error("db down"));
  vi.spyOn(console, "error").mockImplementation(() => {});
  expect((await token()).status).toBe(200);
  await expect(mocks.afterCbs[0]()).resolves.toBeUndefined();
  mocks.afterCbs.length = 0;
  expect((await token()).status).toBe(400);
  expect(mocks.afterCbs).toHaveLength(0);
});
