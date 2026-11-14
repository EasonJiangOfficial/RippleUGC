import { beforeEach, afterEach, expect, it, vi } from "vitest";
import { setupOAuth, mocks, issuer, clientId, redirectUri } from "./oauth-fixture";
import { POST } from "@/app/api/mcp-oauth/decision/route";
import { storeAuthRequest } from "../authorize";
let store: Map<string, string>;
let rid: string;
beforeEach(async () => {
  store = setupOAuth();
  rid = await storeAuthRequest({ clientId, clientKind: "claude", redirectUri, codeChallenge: "a".repeat(43), scopes: ["ripple:read", "ripple:write"], resource: `${issuer}/api/mcp`, state: "a +&☃" });
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); });
function decision(body: unknown = { rid, approve: true, write: true }, headers: Record<string, string> = {}) {
  return POST(new Request(`${issuer}/api/mcp-oauth/decision`, { method: "POST", headers: { origin: issuer, "content-type": "application/json", ...headers }, body: JSON.stringify(body) }));
}
it("SR-15 consumes the request once and binds a 60-second code to the raw user", async () => {
  const response = await decision();
  expect(response.status).toBe(200);
  const redirect = new URL((await response.json()).redirectTo);
  expect(redirect.searchParams.get("iss")).toBe(issuer);
  expect(redirect.searchParams.get("state")).toBe("a +&☃");
  expect(redirect.searchParams.get("code")).toMatch(/^rmcp_ac_[A-Za-z0-9_-]{43}$/);
  expect(mocks.redis.set).toHaveBeenLastCalledWith(expect.stringMatching(/^mcp:code:[a-f0-9]{64}$/), expect.any(String), "EX", 60);
  const code = JSON.parse([...store.entries()].find(([key]) => key.startsWith("mcp:code:"))![1]);
  expect(code.userId).toBe("user-1"); expect(code.scopes).toEqual(["ripple:read", "ripple:write"]);
  expect((await decision()).status).toBe(400);
  expect(mocks.rate).toHaveBeenCalledWith("mcp:dc:user-1", { maxRequests: 10, windowSec: 60 });
});
it("SR-7 denies with state and iss and issues no code", async () => {
  const response = await decision({ rid, approve: false, write: false });
  const redirect = new URL((await response.json()).redirectTo);
  expect(redirect.searchParams.get("error")).toBe("access_denied");
  expect(redirect.searchParams.get("iss")).toBe(issuer);
  expect(redirect.searchParams.get("state")).toBe("a +&☃");
  expect(store.size).toBe(0);
});
it("the write toggle narrows scopes and cannot add an unrequested scope", async () => {
  await decision({ rid, approve: true, write: false });
  expect(JSON.parse(mocks.redis.set.mock.lastCall![1]).scopes).toEqual(["ripple:read"]);
  rid = await storeAuthRequest({ clientId, clientKind: "claude", redirectUri, codeChallenge: "a".repeat(43), scopes: ["ripple:read"], resource: `${issuer}/api/mcp`, state: null });
  await decision();
  expect(JSON.parse(mocks.redis.set.mock.lastCall![1]).scopes).toEqual(["ripple:read"]);
});
it.each(["https://evil.example", "null", ""])("SR-15 rejects origin %s before consuming state", async origin => {
  expect((await decision(undefined, { origin })).status).toBe(403); expect(mocks.redis.getdel).not.toHaveBeenCalled();
});
it("SR-15 requires a raw browser session", async () => {
  mocks.session.mockResolvedValue(null);
  expect((await decision()).status).toBe(401); expect(mocks.redis.getdel).not.toHaveBeenCalled();
});
it.each(["acting", "guard", "admin_impersonation", "rc_impersonate", "rc_preview_role", "rc_student_view"])("SR-13 refuses %s without issuing a code", async mode => {
  if (mode === "acting") mocks.requireSession.mockResolvedValue({ actingAsTarget: true });
  if (mode === "guard") mocks.impersonation.mockResolvedValue(new Response(null, { status: 403 }));
  expect((await decision(undefined, { cookie: `${mode}=value` })).status).toBe(403);
  expect(mocks.redis.getdel).not.toHaveBeenCalled();
});
it("SR-14 staff, missing lens and creator plan refusals are checked again", async () => {
  mocks.staff.mockResolvedValue(true); expect((await decision()).status).toBe(403);
  mocks.staff.mockResolvedValue(false); mocks.creator.mockResolvedValue(false); expect((await decision()).status).toBe(403);
  mocks.creator.mockResolvedValue(true); mocks.plan.mockResolvedValue(false); expect((await decision()).status).toBe(403);
  mocks.coach.mockResolvedValue(true); expect((await decision()).status).toBe(200);
});
it.each(["OFF", "ADMIN"])("SR-3 refuses a regular user in mode %s", async mode => {
  mocks.settings.mockResolvedValue({ mcpConnectorMode: mode });
  expect((await decision()).status).toBe(503); expect(mocks.redis.getdel).not.toHaveBeenCalled();
});
it("SR-3 admits a raw DB admin in ADMIN mode", async () => {
  mocks.settings.mockResolvedValue({ mcpConnectorMode: "ADMIN" }); mocks.prisma.user.findUnique.mockResolvedValue({ adminRole: "ADMIN" });
  expect((await decision()).status).toBe(200);
});
it.each([null, {}, { approve: true, write: true }, { rid: "short", approve: true, write: true }])("rejects malformed decision %j", async body => {
  expect((await decision(body)).status).toBe(400);
});
it("fails closed on Redis state errors and enforces the decision limit", async () => {
  mocks.redis.getdel.mockRejectedValue(new Error("redis")); expect((await decision()).status).toBe(503);
  mocks.rate.mockResolvedValue({ allowed: false }); expect((await decision()).status).toBe(429);
});
