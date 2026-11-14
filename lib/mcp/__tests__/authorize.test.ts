import { beforeEach, afterEach, expect, it, vi } from "vitest";
import { setupOAuth, mocks, issuer, clientId, redirectUri } from "./oauth-fixture";
import { GET } from "@/app/api/mcp-oauth/authorize/route";
import { authRequestBoundTo, readAuthRequest, refusalFor, validateRedirect, redirectUrisMatch } from "../authorize";
const challenge = "a".repeat(43);
let store: Map<string, string>;
beforeEach(() => {
  store = setupOAuth();
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({ client_id: clientId, redirect_uris: [redirectUri] })));
});
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });
function authorize(extra: Record<string, string> = {}) {
  return GET(new Request(`${issuer}/api/mcp-oauth/authorize?${new URLSearchParams({ client_id: clientId, redirect_uri: redirectUri, response_type: "code", code_challenge: challenge, code_challenge_method: "S256", state: " +☃&=%", ...extra })}`));
}
it("SR-6 rejects an untrusted client as plain text without a redirect or fetch", async () => {
  const response = await authorize({ client_id: "https://evil.example/c", redirect_uri: "https://evil.example/cb" });
  expect(response.status).toBe(400);
  expect(response.headers.get("content-type")).toContain("text/plain");
  expect(response.headers.get("x-robots-tag")).toBe("noindex, nofollow");
  expect(response.headers.has("location")).toBe(false);
  expect(await response.text()).not.toContain("<html");
  expect(fetch).not.toHaveBeenCalled();
});
it("SR-10/12 stores a pending request for 15 min and exposes only a random id to consent", async () => {
  const response = await authorize({ resource: `${issuer}/api/mcp/`, scope: "ripple:read offline_access" });
  expect(response.status).toBe(302);
  const location = new URL(response.headers.get("location")!);
  expect(location.pathname).toBe("/connect/ai");
  const rid = location.searchParams.get("req")!;
  expect(rid).toMatch(/^[A-Za-z0-9_-]{22}$/);
  expect(response.headers.get("set-cookie")).toBe(`mcp_ar=${rid}; HttpOnly; SameSite=Lax; Path=/; Secure; Max-Age=900`);
  expect([...location.searchParams.keys()]).toEqual(["req"]);
  expect(await readAuthRequest(rid)).toMatchObject({ clientId, clientKind: "claude", redirectUri, resource: `${issuer}/api/mcp`, scopes: ["ripple:read"], state: " +☃&=%" });
  expect(mocks.redis.set).toHaveBeenLastCalledWith(`mcp:authreq:${rid}`, expect.any(String), "EX", 900);
  expect(store.size).toBe(2);
});
it.each([
  [{ resource: "https://evil.test/api/mcp" }, "invalid_target"],
  [{ scope: "openid" }, "invalid_scope"],
  [{ code_challenge_method: "plain" }, "invalid_request"],
  [{ code_challenge: "" }, "invalid_request"],
  [{ response_type: "token" }, "invalid_request"],
])("SR-7/8/9 redirects validated errors with exact state and issuer: %j", async (extra, error) => {
  const response = await authorize(extra);
  const location = new URL(response.headers.get("location")!);
  expect(location.searchParams.get("error")).toBe(error);
  expect(location.searchParams.get("state")).toBe(" +☃&=%");
  expect(location.searchParams.get("iss")).toBe(issuer);
  expect(mocks.redis.set.mock.calls.some(([key]) => key.startsWith("mcp:authreq:"))).toBe(false);
});
it.each([
  [clientId, redirectUri, "claude"],
  [clientId, "https://claude.com/api/mcp/auth_callback", "claude"],
  [clientId, "http://127.0.0.1:53682/callback", "claude-code"],
  [clientId, "http://127.0.0.1:80/callback", "claude-code"],
  ["https://chatgpt.com/metadata", "http://localhost:4000/callback", "local"],
  ["https://chatgpt.com/metadata", "https://chatgpt.com/connector/oauth/test_ID-1", "chatgpt"],
  ["https://chatgpt.com/metadata", "https://chatgpt.com/connector_platform_oauth_redirect", "chatgpt"],
  [clientId, "https://chatgpt.com/connector_platform_oauth_redirect", null],
  [clientId, "https://evil.example/cb", null],
  [clientId, "https://claude.ai.evil.com/api/mcp/auth_callback", null],
  [clientId, `${redirectUri}?x=1`, null],
  [clientId, `${redirectUri}#fragment`, null],
  [clientId, `${redirectUri}?`, null],
  [clientId, "http://localhost/not-callback", null],
  [clientId, "https://localhost/callback", null],
  [clientId, "http://user@localhost/callback", null],
])("SR-5 family and redirect allowlist %s %s", (id, redirect, expected) => {
  const documentUri = redirect.startsWith("http://127.") ? "http://127.0.0.1/callback" : redirect;
  expect(validateRedirect(id, redirect, { client_id: id, redirect_uris: [documentUri] })).toBe(expected);
});
it("SR-5 requires document membership and exact loopback host/path", () => {
  expect(validateRedirect(clientId, redirectUri, { client_id: clientId, redirect_uris: ["https://claude.com/api/mcp/auth_callback"] })).toBeNull();
  expect(redirectUrisMatch("http://localhost/callback", "http://localhost:5000/callback")).toBe(true);
  expect(redirectUrisMatch("http://localhost/callback", "http://127.0.0.1:5000/callback")).toBe(false);
});
it("SR-3 ADMIN defers user checks to consent; OFF refuses", async () => {
  mocks.settings.mockResolvedValue({ mcpConnectorMode: "ADMIN" });
  expect((await authorize()).status).toBe(302);
  mocks.settings.mockResolvedValue({ mcpConnectorMode: "OFF" });
  expect((await authorize()).status).toBe(503);
});
it("Redis failure closes authorization, while limiter failure alone stays open", async () => {
  mocks.rate.mockRejectedValue(new Error("unavailable"));
  expect((await authorize()).status).toBe(302);
  mocks.redis.get.mockRejectedValue(new Error("redis rmcp_ac_secret rmcp_at_secret rmcp_rt_secret"));
  expect((await authorize()).status).toBe(503);
  expect(console.error).toHaveBeenCalledExactlyOnceWith(JSON.stringify({ evt: "mcp.as_error", route: "authorize", error: "Error" }));
  expect(JSON.stringify(vi.mocked(console.error).mock.calls)).not.toContain("rmcp_");
});
it.each(["admin_impersonation", "rc_impersonate", "rc_preview_role", "rc_student_view"])("SR-13 refuses cookie %s", async cookie => {
  expect(await refusalFor({ session: { user: { id: "user-1" }, expires: "" } as never, userId: "user-1", cookieNames: [cookie] })).toBe("impersonating");
});

it.each(["", "offline_access", "   "])("defaults an empty Ripple scope set to read: %j", async scope => {
  const response = await authorize({ scope });
  expect(response.status).toBe(302);
  const rid = new URL(response.headers.get("location")!).searchParams.get("req")!;
  expect((await readAuthRequest(rid))?.scopes).toEqual(["ripple:read"]);
});
it("uses a non-Secure binding cookie only for an HTTP issuer", async () => {
  vi.stubEnv("MCP_ISSUER", "http://localhost:3000");
  const response = await authorize();
  expect(response.status).toBe(302);
  const rid = new URL(response.headers.get("location")!).searchParams.get("req")!;
  expect(response.headers.get("set-cookie")).toBe(`mcp_ar=${rid}; HttpOnly; SameSite=Lax; Path=/; Max-Age=900`);
});
it("compares only well-formed browser binding ids", () => {
  const rid = "a".repeat(22);
  expect(authRequestBoundTo(rid, rid)).toBe(true);
  expect(authRequestBoundTo(undefined, rid)).toBe(false);
  expect(authRequestBoundTo("b".repeat(22), rid)).toBe(false);
  expect(authRequestBoundTo("a", rid)).toBe(false);
  expect(authRequestBoundTo("é".repeat(22), rid)).toBe(false);
});
