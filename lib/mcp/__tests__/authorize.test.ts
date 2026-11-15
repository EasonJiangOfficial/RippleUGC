import { beforeEach, afterEach, expect, it, vi } from "vitest";
import { setupOAuth, mocks, issuer, clientId, redirectUri } from "./oauth-fixture";
import { GET } from "@/app/api/mcp-oauth/authorize/route";
import { authRequestBoundTo, readAuthRequest, refusalFor, validateRedirect, redirectUrisMatch } from "../authorize";
const challenge = "a".repeat(43);
const GROK_ID = "https://grok.com/oauth/mcp-client.json";
const GROK_REDIRECTS = ["https://grok.com/connectors-oauth-exchange-code/", "https://console.x.ai/connectors-oauth-exchange-code/"];
// Grok's live CIMD document, verbatim (fetched 2026-11-14).
const GROK_DOC = { client_id: GROK_ID, client_name: "Grok", client_uri: "https://grok.com", logo_uri: "https://grok.com/icon-512x512.png", redirect_uris: GROK_REDIRECTS, grant_types: ["authorization_code", "refresh_token"], response_types: ["code"], token_endpoint_auth_method: "none" };
const CURSOR_ID = "https://cursor.com/oauth/mcp-client.json";
const CURSOR_CALLBACKS = [
  ["https://www.cursor.com/agents/mcp/oauth/callback", "cursor"],
  ["https://www.cursor.com/bot/mcp/oauth/callback", "cursor"],
  ["https://grok.com/connectors-oauth-exchange-code/", "grok"],
  ["http://localhost:8787/callback", "local"],
  ["http://127.0.0.1:8787/callback", "local"],
] as const;
const CURSOR_DOC = { client_id: CURSOR_ID, redirect_uris: CURSOR_CALLBACKS.map(([redirect]) => redirect) };
let store: Map<string, string>;
beforeEach(() => {
  store = setupOAuth();
  vi.spyOn(console, "warn").mockImplementation(() => {});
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
  [GROK_ID, "https://grok.com/connectors-oauth-exchange-code/", "grok"],
  [GROK_ID, "https://console.x.ai/connectors-oauth-exchange-code/", "grok"],
  [GROK_ID, "http://localhost:4000/callback", "local"],
  [GROK_ID, "https://grok.com/other", null],
  [GROK_ID, "https://grok.com/connectors-oauth-exchange-code", null],
  [GROK_ID, "https://console.x.ai/other", null],
  [GROK_ID, "https://grok.com:8443/connectors-oauth-exchange-code/", null],
  [GROK_ID, "http://grok.com/connectors-oauth-exchange-code/", null],
  [GROK_ID, "https://x.ai/connectors-oauth-exchange-code/", null],
  [GROK_ID, "https://chatgpt.com/connector_platform_oauth_redirect", null],
  [GROK_ID, redirectUri, null],
  [clientId, "https://grok.com/connectors-oauth-exchange-code/", null],
  ["https://chatgpt.com/metadata", "https://grok.com/connectors-oauth-exchange-code/", null],
])("SR-5 family and redirect allowlist %s %s", (id, redirect, expected) => {
  const documentUri = redirect.startsWith("http://127.") ? "http://127.0.0.1/callback" : redirect;
  expect(validateRedirect(id, redirect, { client_id: id, redirect_uris: [documentUri] })).toBe(expected);
});
it.each(CURSOR_CALLBACKS)("authorizes the documented Cursor callback %s as %s", async (redirect, kind) => {
  vi.mocked(fetch).mockResolvedValue(Response.json(CURSOR_DOC));
  const response = await authorize({
    client_id: CURSOR_ID,
    redirect_uri: redirect,
    prompt: "consent",
    scope: "ripple:read ripple:write offline_access",
    resource: `${issuer}/api/mcp`,
  });
  expect(response.status).toBe(302);
  const location = new URL(response.headers.get("location")!);
  expect(`${location.origin}${location.pathname}`).toBe(`${issuer}/connect/ai`);
  expect(await readAuthRequest(location.searchParams.get("req")!)).toMatchObject({
    clientId: CURSOR_ID, clientKind: kind, redirectUri: redirect, scopes: ["ripple:read", "ripple:write"],
  });
});
it.each([
  "https://www.cursor.com/other",
  "https://cursor.com/agents/mcp/oauth/callback",
  "https://www.cursor.com.evil.example/agents/mcp/oauth/callback",
  "https://console.x.ai/connectors-oauth-exchange-code/",
])("refuses an unapproved Cursor callback even if a document lists it: %s", (redirect) => {
  expect(validateRedirect(CURSOR_ID, redirect, { client_id: CURSOR_ID, redirect_uris: [redirect] })).toBeNull();
});
it("requires the Cursor callback to appear in the fetched document", () => {
  expect(validateRedirect(CURSOR_ID, CURSOR_CALLBACKS[0][0], { ...CURSOR_DOC, redirect_uris: [CURSOR_CALLBACKS[1][0]] })).toBeNull();
});
it.each(["https://cursor.com/other.json", "https://cursor.com/oauth/mcp-client.json?alias=1", "https://cursor.com.evil.example/oauth/mcp-client.json"])("refuses an unapproved Cursor client ID without fetching: %s", async (id) => {
  const response = await authorize({ client_id: id, redirect_uri: CURSOR_CALLBACKS[0][0] });
  expect(response.status).toBe(400);
  expect(response.headers.has("location")).toBe(false);
  expect(fetch).not.toHaveBeenCalled();
});
it("a Grok redirect must also be in Grok's document", () => {
  expect(validateRedirect(GROK_ID, GROK_REDIRECTS[0], { client_id: GROK_ID, redirect_uris: [GROK_REDIRECTS[1]] })).toBeNull();
});
it.each(GROK_REDIRECTS)("authorizes Grok for %s and stores its client kind for consent", async (redirect) => {
  vi.mocked(fetch).mockResolvedValue(Response.json(GROK_DOC));
  const response = await authorize({ client_id: GROK_ID, redirect_uri: redirect });
  expect(response.status).toBe(302);
  const location = new URL(response.headers.get("location")!);
  expect(`${location.origin}${location.pathname}`).toBe(`${issuer}/connect/ai`);
  expect(await readAuthRequest(location.searchParams.get("req")!)).toMatchObject({ clientId: GROK_ID, clientKind: "grok", redirectUri: redirect });
  expect(console.warn).not.toHaveBeenCalled();
});
it.each([
  [{ client_id: "https://private-host-marker.evil.example/c?state=rmcp_ac_x", redirect_uri: "https://evil.example/cb" }, "client_not_allowed", "unrecognized", 400],
  [{ client_id: "not a url", redirect_uri: "https://evil.example/cb" }, "client_not_allowed", "unrecognized", 400],
  [{ client_id: GROK_ID, redirect_uri: "https://grok.com/other" }, "redirect_not_allowed", "grok.com", 400],
  [{ client_id: GROK_ID, redirect_uri: GROK_REDIRECTS[0], resource: "https://evil.test/api/mcp" }, "invalid_target", "grok.com", 302],
])("logs one redacted refusal line: %j", async (extra, reason, clientHost, status) => {
  vi.mocked(fetch).mockResolvedValue(Response.json(GROK_DOC));
  const response = await authorize({ ...extra, code_challenge: "b".repeat(43), state: "rmcp_at_state-secret" });
  expect(response.status).toBe(status);
  expect(console.warn).toHaveBeenCalledExactlyOnceWith(JSON.stringify({ evt: "mcp.authorize_refused", reason, clientHost }));
  const logged = JSON.stringify(vi.mocked(console.warn).mock.calls);
  for (const secret of ["rmcp_", "b".repeat(43), "state-secret", "private-host-marker", "/cb", "/other", "mcp-client.json"]) expect(logged).not.toContain(secret);
});
it("logs metadata_unavailable when the client's document cannot be fetched", async () => {
  vi.mocked(fetch).mockRejectedValue(new Error("grok.com unreachable"));
  const response = await authorize({ client_id: GROK_ID, redirect_uri: GROK_REDIRECTS[0] });
  expect(response.status).toBe(400);
  expect(console.warn).toHaveBeenCalledExactlyOnceWith(JSON.stringify({ evt: "mcp.authorize_refused", reason: "metadata_unavailable", clientHost: "grok.com" }));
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
