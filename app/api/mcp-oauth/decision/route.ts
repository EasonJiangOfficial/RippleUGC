import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { mcpIssuer, mcpMode } from "@/lib/mcp/config";
import { authorizationRedirect, consumeAuthRequest, oauthError, oauthJson, plainError, rateLimit, refusalFor } from "@/lib/mcp/authorize";
import { readCappedText } from "@/lib/mcp/cimd";
import { mintCode } from "@/lib/mcp/tokens";
import { logMcpAuth } from "@/lib/mcp/redact";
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
    const pending = await consumeAuthRequest(body.rid as string);
    if (!pending) return oauthError("invalid_request");
    if (!body.approve) {
      logMcpAuth("deny", { userId });
      return oauthJson({ redirectTo: authorizationRedirect(pending, { error: "access_denied" }) });
    }
    // Consent can only remove requested permissions, never add them.
    const scopes = pending.scopes.filter(scope => scope !== "ripple:write" || body.write);
    const { state: _state, ...bound } = pending;
    const code = await mintCode({ ...bound, userId, scopes });
    logMcpAuth("consent", { userId });
    return oauthJson({ redirectTo: authorizationRedirect(pending, { code }) });
  } catch { return oauthError("temporarily_unavailable", 503); }
}
