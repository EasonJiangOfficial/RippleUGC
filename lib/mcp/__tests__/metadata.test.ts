import { beforeEach, afterEach, expect, it, vi } from "vitest";
import { setupOAuth, issuer } from "./oauth-fixture";
import { GET as metadata, OPTIONS as metadataOptions } from "@/app/.well-known/oauth-authorization-server/route";
import { GET as resource, OPTIONS as resourceOptions } from "@/app/.well-known/oauth-protected-resource/[[...path]]/route";
import { GET as authorize } from "@/app/api/mcp-oauth/authorize/route";
import { POST as decision } from "@/app/api/mcp-oauth/decision/route";
import { POST as token } from "@/app/api/mcp-oauth/token/route";
import { POST as revoke } from "@/app/api/mcp-oauth/revoke/route";
beforeEach(() => { setupOAuth(); });
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); });
it("SR-1/2 serves exact AS metadata independent of request host", async () => {
  const response = await metadata();
  expect(await response.json()).toEqual({
    issuer, authorization_endpoint: `${issuer}/api/mcp-oauth/authorize`, token_endpoint: `${issuer}/api/mcp-oauth/token`, revocation_endpoint: `${issuer}/api/mcp-oauth/revoke`, response_types_supported: ["code"], grant_types_supported: ["authorization_code", "refresh_token"], code_challenge_methods_supported: ["S256"], token_endpoint_auth_methods_supported: ["none"], client_id_metadata_document_supported: true, authorization_response_iss_parameter_supported: true, scopes_supported: ["ripple:read", "ripple:write", "offline_access"],
  });
  expect(response.headers.get("access-control-allow-origin")).toBe("*"); expect(response.headers.get("cache-control")).toBe("public, max-age=300");
  const options = await metadataOptions(); expect(options.status).toBe(204); expect(options.headers.get("access-control-allow-origin")).toBe("*");
});
it.each(["", "/api/mcp"])("SR-1/2 PRM at %s ignores hostile request hosts", async path => {
  const request = new Request(`https://evil.example/.well-known/oauth-protected-resource${path}`, { headers: { host: "evil.example", "x-forwarded-host": "evil.example" } });
  const response = await resource(request);
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ resource: `${issuer}/api/mcp`, authorization_servers: [issuer], scopes_supported: ["ripple:read", "ripple:write"], bearer_methods_supported: ["header"], resource_name: "Ripple" });
  expect(response.headers.get("access-control-allow-origin")).toBe("*"); expect(response.headers.get("cache-control")).toBe("public, max-age=300");
  expect((await resourceOptions(request)).status).toBe(204);
});
it("does not advertise other resource paths", async () => { expect((await resource(new Request(`${issuer}/.well-known/oauth-protected-resource/other`))).status).toBe(404); });
it("SR-1 every owned route and OPTIONS returns plain 404 with issuer unset", async () => {
  vi.stubEnv("MCP_ISSUER", undefined);
  const get = new Request(`${issuer}/.well-known/oauth-protected-resource`);
  const post = new Request(`${issuer}/api/mcp-oauth/token`, { method: "POST" });
  for (const response of await Promise.all([metadata(), metadataOptions(), resource(get), resourceOptions(get), authorize(get), decision(post), token(post), revoke(post)])) {
    expect(response.status).toBe(404); expect(response.headers.get("content-type")).toContain("text/plain");
  }
});
