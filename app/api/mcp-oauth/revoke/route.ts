import { logMcpAuth } from "@/lib/mcp/redact";
import { mcpIssuer } from "@/lib/mcp/config";
import { oauthError, oauthJson, plainError, rateLimit, requestIp } from "@/lib/mcp/authorize";
import { readCappedText } from "@/lib/mcp/cimd";
import { revokeToken } from "@/lib/mcp/tokens";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export async function POST(request: Request) {
  if (!mcpIssuer()) return plainError(404);
  try {
    if (!(await rateLimit(`rv:${requestIp(request)}`, 300))) {
      logMcpAuth("revoke_limited");
      return oauthError("slow_down", 429);
    }
    if (request.headers.get("content-type")?.split(";")[0].trim() !== "application/x-www-form-urlencoded") return oauthJson({});
    const params = new URLSearchParams(await readCappedText(request, 16 * 1024));
    if (![...params.keys()].some(key => params.getAll(key).length > 1)) await revokeToken(params.get("token") ?? "", params.get("client_id") ?? "");
  } catch { /* RFC 7009 has no token-existence oracle. */ }
  return oauthJson({});
}
