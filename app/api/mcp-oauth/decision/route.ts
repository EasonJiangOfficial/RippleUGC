import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { mcpIssuer, mcpMode } from "@/lib/mcp/config";
import { authorizationRedirect, authRequestBoundTo, authRequestCookie, MCP_AUTH_REQUEST_COOKIE, consumeAuthRequest, oauthError, oauthJson, plainError, rateLimit, refusalFor } from "@/lib/mcp/authorize";
import { readCappedText } from "@/lib/mcp/cimd";
import { mintCode } from "@/lib/mcp/tokens";
import { logMcpAuth, redactMcpSecrets } from "@/lib/mcp/redact";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export async function POST(request: Request) {
  const issuer = mcpIssuer();
  if (!issuer) return plainError(404);
  if (request.headers.get("origin") !== issuer) return oauthError("access_denied", 403);
  try {
    if (await mcpMode() === "OFF") return oauthError("temporarily_unavailable", 503);
    const session = await getServerSession(authOptions);
    const userId = (session?.user as { id?: string } | undefined)?.id;
    if (!userId) return oauthError("access_denied", 401);
    if (!(await rateLimit(`dc:${userId}`, 10))) return oauthError("slow_down", 429);
    const cookieNames = (request.headers.get("cookie") ?? "").split(";").map(cookie => cookie.trim().split("=")[0]);
    const refusal = await refusalFor({ session, userId, cookieNames });
    if (refusal) return oauthError(refusal === "unavailable" ? "temporarily_unavailable" : "access_denied", refusal === "unavailable" ? 503 : 403);
    let body: { rid?: unknown; approve?: unknown; write?: unknown };
    try {
      if (request.headers.get("content-type")?.split(";")[0].trim() !== "application/json") return oauthError("invalid_request");
      body = JSON.parse(await readCappedText(request, 8192));
      if (!body || typeof body.rid !== "string" || typeof body.approve !== "boolean" || typeof body.write !== "boolean") return oauthError("invalid_request");
    } catch { return oauthError("invalid_request"); }
    const cookieValue = (request.headers.get("cookie") ?? "").split(";")
      .map(cookie => cookie.trim()).find(cookie => cookie.startsWith(`${MCP_AUTH_REQUEST_COOKIE}=`))
      ?.slice(MCP_AUTH_REQUEST_COOKIE.length + 1);
    if (!authRequestBoundTo(cookieValue, body.rid as string)) return oauthError("invalid_request");
    const pending = await consumeAuthRequest(body.rid as string);
    if (!pending) return oauthError("invalid_request");
    if (!body.approve) {
      logMcpAuth("deny", { userId });
      const response = oauthJson({ redirectTo: authorizationRedirect(pending, { error: "access_denied" }) });
      response.headers.set("Set-Cookie", authRequestCookie("", 0));
      return response;
    }
    // Read is mandatory; write requires both a request and explicit consent.
    const scopes = ["ripple:read" as const, ...(pending.scopes.includes("ripple:write") && body.write ? ["ripple:write" as const] : [])];
    const { state: _state, ...bound } = pending;
    const code = await mintCode({ ...bound, userId, scopes });
    logMcpAuth("consent", { userId });
    const response = oauthJson({ redirectTo: authorizationRedirect(pending, { code }) });
    response.headers.set("Set-Cookie", authRequestCookie("", 0));
    return response;
  } catch (error) {
    console.error(redactMcpSecrets({ evt: "mcp.as_error", route: "decision", error: error instanceof Error ? error.constructor.name : "Unknown" }));
    return oauthError("temporarily_unavailable", 503);
  }
}
