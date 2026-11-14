import { redactMcpSecrets } from "@/lib/mcp/redact";
import { mcpIssuer, mcpMode } from "@/lib/mcp/config";
import { fetchClientMetadata } from "@/lib/mcp/cimd";
import { authorizationRedirect, authRequestCookie, NO_STORE, plainError, rateLimit, requestIp, storeAuthRequest, validateAuthorizationRequest, validateRedirect } from "@/lib/mcp/authorize";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export async function GET(request: Request) {
  if (!mcpIssuer()) return plainError(404);
  try {
    if (await mcpMode() === "OFF") return plainError(503);
    if (!(await rateLimit(`az:${requestIp(request)}`, 30))) return plainError(429);
    const params = new URL(request.url).searchParams;
    const clientId = params.get("client_id") ?? "", redirectUri = params.get("redirect_uri") ?? "";
    const doc = await fetchClientMetadata(clientId);
    const clientKind = doc && validateRedirect(clientId, redirectUri, doc);
    if (!clientKind) return plainError(400);
    const state = params.get("state");
    const validated = validateAuthorizationRequest(params);
    if ("error" in validated) return new Response(null, { status: 302, headers: { ...NO_STORE, Location: authorizationRedirect({ redirectUri, state }, { error: validated.error, error_description: "The authorization request is invalid." }) } });
    const rid = await storeAuthRequest({ clientId, clientKind, redirectUri, state, codeChallenge: params.get("code_challenge")!, ...validated });
    return new Response(null, { status: 302, headers: { ...NO_STORE, Location: `${mcpIssuer()}/connect/ai?req=${rid}`, "Set-Cookie": authRequestCookie(rid) } });
  } catch (error) {
    console.error(redactMcpSecrets({ evt: "mcp.as_error", route: "authorize", error: error instanceof Error ? error.constructor.name : "Unknown" }));
    return plainError(503);
  }
}
