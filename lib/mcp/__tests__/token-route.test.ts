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
  const decision = await decide(new Request(`${issuer}/api/mcp-oauth/decision`, { method: "POST", headers: { origin: issuer, "content-type": "application/json", cookie: authorization.headers.get("set-cookie")!.split(";")[0] }, body: JSON.stringify({ rid, approve: true, write: true }) }));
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
  expect(mocks.redis.set).toHaveBeenLastCalledWith(`mcp:codeused:${hashToken(code)}`, grant.id, "EX", 600, "GET");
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
  mocks.redis.eval.mockRejectedValue(new Error("redis rmcp_ac_secret rmcp_at_secret rmcp_rt_secret"));
  expect((await token()).status).toBe(503); expect(mocks.prisma.mcpGrant.create).not.toHaveBeenCalled();
  expect(console.error).toHaveBeenCalledExactlyOnceWith(JSON.stringify({ evt: "mcp.as_error", route: "token", error: "Error" }));
  expect(JSON.stringify(vi.mocked(console.error).mock.calls)).not.toContain("rmcp_");
});
it("tombstone write failure revokes minted credentials and releases no token", async () => {
  mocks.redis.set.mockRejectedValue(new Error("redis"));
  const response = await token(); expect(response.status).toBe(503); expect(await response.json()).toEqual({ error: "temporarily_unavailable" });
  expect(mocks.prisma.mcpGrant.updateMany).toHaveBeenCalledWith(expect.objectContaining({ data: { revokedAt: expect.any(Date), revokedReason: "code_reuse" } }));
});
it("a failed DB transaction releases no token and leaves only the pending marker", async () => {
  mocks.prisma.$transaction.mockRejectedValue(new Error("db"));
  expect((await token()).status).toBe(503);
  expect(JSON.parse(store.get(`mcp:codeused:${hashToken(code)}`)!)).toEqual({ state: "pending", clientId });
  expect(mocks.afterCbs).toHaveLength(0);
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

it.each([clientId, "https://chatgpt.com/metadata"])("code replay during the grant transaction is bound to client %s", async replayClient => {
  let entered!: () => void, release!: () => void;
  const inTransaction = new Promise<void>(resolve => { entered = resolve; });
  const continueTransaction = new Promise<void>(resolve => { release = resolve; });
  mocks.prisma.$transaction.mockImplementationOnce(async fn => {
    entered();
    await continueTransaction;
    return fn(mocks.prisma);
  });
  const winner = token();
  await inTransaction;
  const usedKey = `mcp:codeused:${hashToken(code)}`;
  expect(store.has(`mcp:code:${hashToken(code)}`)).toBe(false);
  expect(JSON.parse(store.get(usedKey)!)).toEqual({ state: "pending", clientId });
  const replay = await token({ client_id: replayClient });
  expect(replay.status).toBe(400);
  expect(await replay.json()).toEqual({ error: "invalid_grant" });
  expect(mocks.prisma.mcpGrant.updateMany).not.toHaveBeenCalled();
  const sameClient = replayClient === clientId;
  expect(JSON.parse(store.get(usedKey)!).state).toBe(sameClient ? "reused" : "pending");
  release();
  const response = await winner;
  expect(response.status).toBe(sameClient ? 400 : 200);
  if (sameClient) {
    expect(await response.json()).toEqual({ error: "invalid_grant" });
    expect(mocks.prisma.mcpGrant.updateMany).toHaveBeenCalledExactlyOnceWith({ where: { id: grant.id, revokedAt: null }, data: { revokedAt: expect.any(Date), revokedReason: "code_reuse" } });
    expect(mocks.prisma.mcpToken.deleteMany).toHaveBeenCalledExactlyOnceWith({ where: { grantId: grant.id } });
    expect(mocks.afterCbs).toHaveLength(0);
  } else {
    expect(mocks.prisma.mcpGrant.updateMany).not.toHaveBeenCalled();
    expect(mocks.prisma.mcpToken.deleteMany).not.toHaveBeenCalled();
  }
});
it("a used code replay from a different client does not revoke the grant", async () => {
  expect((await token()).status).toBe(200);
  const response = await token({ client_id: "https://chatgpt.com/metadata" });
  expect(response.status).toBe(400);
  expect(await response.json()).toEqual({ error: "invalid_grant" });
  expect(mocks.prisma.mcpGrant.updateMany).not.toHaveBeenCalled();
  expect(mocks.prisma.mcpToken.deleteMany).not.toHaveBeenCalled();
});
it("a random well-formed code writes no tombstone and revokes nothing", async () => {
  const before = [...store.entries()];
  mocks.redis.set.mockClear();
  const response = await token({ code: mintToken("CODE") });
  expect(response.status).toBe(400);
  expect(await response.json()).toEqual({ error: "invalid_grant" });
  expect([...store.entries()]).toEqual(before);
  expect(mocks.redis.set).not.toHaveBeenCalled();
  expect(mocks.prisma.mcpGrant.updateMany).not.toHaveBeenCalled();
  expect(mocks.prisma.mcpToken.deleteMany).not.toHaveBeenCalled();
});
it("claims the code and pending marker with both keys passed to one eval", async () => {
  await token();
  expect(mocks.redis.eval).toHaveBeenCalledExactlyOnceWith(expect.stringContaining("redis.call('GETDEL', KEYS[1])"), 2, `mcp:code:${hashToken(code)}`, `mcp:codeused:${hashToken(code)}`, clientId);
  expect(mocks.redis.eval.mock.calls[0][0]).toContain("redis.call('SET', KEYS[2]");
});
