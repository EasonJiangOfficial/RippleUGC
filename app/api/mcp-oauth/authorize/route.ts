import { redactMcpSecrets } from "@/lib/mcp/redact";
import { mcpIssuer, mcpMode } from "@/lib/mcp/config";
import { fetchClientMetadata, validateClientId } from "@/lib/mcp/cimd";
import { authorizationRedirect, authRequestCookie, NO_STORE, plainError, rateLimit, requestIp, storeAuthRequest, validateAuthorizationRequest, validateRedirect } from "@/lib/mcp/authorize";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
/** Log a hostname only after it passes the client ID allowlist. */
function logRefused(reason: string, clientHost = "unrecognized") {
  console.warn(redactMcpSecrets({ evt: "mcp.authorize_refused", reason, clientHost }));
}
export async function GET(request: Request) {
  if (!mcpIssuer()) return plainError(404);
  try {
    if (await mcpMode() === "OFF") return plainError(503);
    if (!(await rateLimit(`az:${requestIp(request)}`, 30))) return plainError(429);
    const params = new URL(request.url).searchParams;
    const clientId = params.get("client_id") ?? "", redirectUri = params.get("redirect_uri") ?? "";
    const client = validateClientId(clientId);
    if (!client) { logRefused("client_not_allowed"); return plainError(400); }
    const doc = await fetchClientMetadata(clientId);
    if (!doc) { logRefused("metadata_unavailable", client.hostname); return plainError(400); }
    const clientKind = validateRedirect(clientId, redirectUri, doc);
    if (!clientKind) { logRefused("redirect_not_allowed", client.hostname); return plainError(400); }
    const state = params.get("state");
    const validated = validateAuthorizationRequest(params);
    if ("error" in validated) {
      logRefused(validated.error, client.hostname);
      return new Response(null, { status: 302, headers: { ...NO_STORE, Location: authorizationRedirect({ redirectUri, state }, { error: validated.error, error_description: "The authorization request is invalid." }) } });
    }
    const rid = await storeAuthRequest({ clientId, clientKind, redirectUri, state, codeChallenge: params.get("code_challenge")!, ...validated });
    return new Response(null, { status: 302, headers: { ...NO_STORE, Location: `${mcpIssuer()}/connect/ai?req=${rid}`, "Set-Cookie": authRequestCookie(rid) } });
  } catch (error) {
    console.error(redactMcpSecrets({ evt: "mcp.as_error", route: "authorize", error: error instanceof Error ? error.constructor.name : "Unknown" }));
    return plainError(503);
  }
}
