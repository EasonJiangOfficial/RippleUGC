import { after } from "next/server";
import { mcpIssuer, mcpMode } from "@/lib/mcp/config";
import { enqueueMcpNewConnectionEmail } from "@/lib/email/mcp-new-connection";
import { oauthError, oauthJson, plainError, rateLimit, requestIp } from "@/lib/mcp/authorize";
import { readCappedText } from "@/lib/mcp/cimd";
import { exchangeCode, OAuthError, rotateRefreshToken } from "@/lib/mcp/tokens";
import { logMcpAuth, redactMcpSecrets } from "@/lib/mcp/redact";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export async function POST(request: Request) {
  if (!mcpIssuer()) return plainError(404);
  if (request.headers.get("content-type")?.split(";")[0].trim() !== "application/x-www-form-urlencoded") return oauthError("invalid_request");
  try {
    if (!(await rateLimit(`tk:${requestIp(request)}`, 300))) return oauthError("slow_down", 429);
    let params: URLSearchParams;
    try { params = new URLSearchParams(await readCappedText(request, 16 * 1024)); }
    catch { return oauthError("invalid_request"); }
    if ([...params.keys()].some(key => params.getAll(key).length > 1)) return oauthError("invalid_request");
    logMcpAuth("token_request", { clientAuth: params.has("client_assertion") || params.has("client_assertion_type") ? "assertion_ignored" : "none" });
    if (params.get("grant_type") === "refresh_token") return oauthJson(await rotateRefreshToken(params));
    if (params.get("grant_type") !== "authorization_code") return oauthError("unsupported_grant_type");
    if (await mcpMode() === "OFF") return oauthError("temporarily_unavailable", 503);
    const result = await exchangeCode(params);
    // SR-16: the new-connection mail never delays the token response.
    after(() => enqueueMcpNewConnectionEmail(result.grant));
    return oauthJson(result.tokens);
  } catch (error) {
    console.error(redactMcpSecrets({ evt: "mcp.as_error", route: "token", error: error instanceof Error ? error.constructor.name : "Unknown" }));
    return error instanceof OAuthError ? oauthError(error.error, error.status) : oauthError("temporarily_unavailable", 503);
  }
}
