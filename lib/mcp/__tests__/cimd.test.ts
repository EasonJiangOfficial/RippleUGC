import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { mocks, setupOAuth, clientId, redirectUri } from "./oauth-fixture";
import { fetchClientMetadata, validateClientId } from "../cimd";
import { hashToken } from "../tokens";
const doc = { client_id: clientId, redirect_uris: [redirectUri], token_endpoint_auth_method: "private_key_jwt", client_name: "untrusted" };
const key = `mcp:cimd:${hashToken(clientId)}`;
let store: Map<string, string>;
beforeEach(() => { store = setupOAuth(); vi.stubGlobal("fetch", vi.fn().mockImplementation(async () => Response.json(doc))); });
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.unstubAllEnvs(); });
it("SR-4 fetches with no redirects, a 5-second signal and a seven-day cache; ignores auth method and name", async () => {
  expect(await fetchClientMetadata(clientId)).toEqual({ client_id: clientId, redirect_uris: [redirectUri] });
  expect(fetch).toHaveBeenCalledWith(clientId, expect.objectContaining({ redirect: "error", signal: expect.any(AbortSignal) }));
  expect(mocks.redis.set).toHaveBeenCalledWith(key, expect.any(String), "EX", 604800);
  await fetchClientMetadata(clientId);
  expect(fetch).toHaveBeenCalledTimes(1);
});
it.each(["http://claude.ai/doc", "https://claude.ai.evil.test/doc", "https://evil.test/doc", "https://user@claude.ai/doc", "https://claude.ai:8443/doc", "https://claude.ai/doc#x"])("SR-4 rejects client URL %s without fetching", async url => {
  expect(await fetchClientMetadata(url)).toBeNull(); expect(fetch).not.toHaveBeenCalled();
});
it.each([
  () => new Response("<html>challenge</html>", { headers: { "content-type": "text/html" } }),
  () => Response.json({ ...doc, client_id: "https://claude.ai/other" }),
  () => Response.json({ ...doc, redirect_uris: [1] }),
  () => Response.json(doc, { status: 503 }),
  () => new Response("bad", { headers: { "content-type": "application/json" } }),
  () => new Response("a".repeat(65537), { headers: { "content-type": "application/json" } }),
])("SR-4 fails closed without a usable cached document", async makeResponse => {
  vi.mocked(fetch).mockResolvedValue(makeResponse());
  expect(await fetchClientMetadata(clientId)).toBeNull();
  expect(mocks.redis.set).not.toHaveBeenCalled();
});
it("SR-4 cancels a chunked response over 64 KB, even without content-length", async () => {
  const cancel = vi.fn();
  vi.mocked(fetch).mockResolvedValue(new Response(new ReadableStream({ start(controller) { controller.enqueue(new Uint8Array(65537)); }, cancel }), { headers: { "content-type": "application/json" } }));
  expect(await fetchClientMetadata(clientId)).toBeNull();
  expect(cancel).toHaveBeenCalled();
});
it("C38 only uses stale data after fetch failure and logs no document", async () => {
  store.set(key, JSON.stringify({ doc, fetchedAt: Date.now() - 3600_000 }));
  vi.mocked(fetch).mockRejectedValue(new Error("timeout"));
  expect(await fetchClientMetadata(clientId)).toEqual({ client_id: clientId, redirect_uris: [redirectUri] });
  expect(console.info).toHaveBeenCalledWith(JSON.stringify({ evt: "mcp.cimd_stale" }));
  store.set(key, JSON.stringify({ doc, fetchedAt: Date.now() - 604800_000 }));
  expect(await fetchClientMetadata(clientId)).toBeNull();
});
it("C38 replaces stale metadata on a successful fetch", async () => {
  store.set(key, JSON.stringify({ doc: { ...doc, redirect_uris: ["http://localhost/callback"] }, fetchedAt: Date.now() - 3600_000 }));
  expect((await fetchClientMetadata(clientId))?.redirect_uris).toEqual([redirectUri]);
  expect(console.info).not.toHaveBeenCalled();
});
it("Redis failures do not get disguised as stale network failures", async () => {
  mocks.redis.set.mockRejectedValue(new Error("redis"));
  await expect(fetchClientMetadata(clientId)).rejects.toThrow("redis");
});

it("logs only the client host when metadata fetch fails without a cache", async () => {
  const url = "https://claude.ai/rmcp_ac_private?secret=rmcp_at_private";
  vi.mocked(fetch).mockRejectedValue(new Error(`failed ${url} rmcp_rt_private`));
  expect(await fetchClientMetadata(url)).toBeNull();
  expect(console.error).toHaveBeenCalledExactlyOnceWith(JSON.stringify({ evt: "mcp.cimd_fail", client_id: "claude.ai" }));
  expect(JSON.stringify(vi.mocked(console.error).mock.calls)).not.toContain("rmcp_");
});

// Grok's live CIMD document, verbatim (fetched 2026-11-14).
const GROK_ID = "https://grok.com/oauth/mcp-client.json";
const grokDoc = {
  client_id: GROK_ID, client_name: "Grok", client_uri: "https://grok.com", logo_uri: "https://grok.com/icon-512x512.png",
  redirect_uris: ["https://grok.com/connectors-oauth-exchange-code/", "https://console.x.ai/connectors-oauth-exchange-code/"],
  grant_types: ["authorization_code", "refresh_token"], response_types: ["code"], token_endpoint_auth_method: "none",
};
it("accepts Grok's client id and keeps only client_id and redirect_uris from its document", async () => {
  expect(validateClientId(GROK_ID)?.hostname).toBe("grok.com");
  vi.mocked(fetch).mockResolvedValue(Response.json(grokDoc));
  expect(await fetchClientMetadata(GROK_ID)).toEqual({ client_id: GROK_ID, redirect_uris: grokDoc.redirect_uris });
});
it.each(["https://evil.com/oauth/mcp-client.json", "https://grok.com.evil.com/oauth/mcp-client.json", "http://grok.com/oauth/mcp-client.json", "https://grok.com:8443/oauth/mcp-client.json", "https://console.x.ai/oauth/mcp-client.json"])("still rejects client id %s", url => {
  expect(validateClientId(url)).toBeNull();
});
