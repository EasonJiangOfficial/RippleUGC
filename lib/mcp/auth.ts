import { buildActorSession, type McpActor, type McpClientKind, type McpScope } from "./actor";
import { mcpAvailableFor, mcpIssuer, mcpMode } from "./config";
import { verifyAccessToken } from "./tokens";
import { isShutOut } from "@/lib/shutdown";

const RIPPLE_COOKIE = /^(?:(?:__Secure-)?next-auth\.session-token(?:\.\d+)?|admin_impersonation|rc_impersonate|rc_preview_role|rc_student_view)$/;
// Keep this catalog independent of registration: hidden write tools must still
// produce an OAuth scope challenge before the SDK's unknown-tool response.
export const WRITE_TOOL_NAMES = new Set([
  "schedule_post", "reschedule_post", "update_post", "set_post_phase",
  "cancel_post", "approve_own_post", "add_planner_rows", "import_video", "create_upload",
]);

export function noStore(response: Response): Response {
  response.headers.delete("set-cookie");
  response.headers.set("Cache-Control", "no-store");
  return response;
}

function reject(status: number, error: string, challenge?: string): Response {
  return Response.json({ error }, { status, headers: {
    "Cache-Control": "no-store",
    ...(challenge ? { "WWW-Authenticate": challenge } : {}),
  } });
}

export function scopeChallenge(): Response {
  return reject(403, "insufficient_scope", `Bearer error="insufficient_scope", scope="ripple:read ripple:write", resource_metadata="${mcpIssuer()}/.well-known/oauth-protected-resource/api/mcp"`);
}

const MCP_CLIENT_ORIGINS = new Set([
  "https://claude.ai",
  "https://claude.com",
  "https://chatgpt.com",
  "https://grok.com",
  "https://console.x.ai",
  "https://cursor.com",
  "https://www.cursor.com",
]);

export async function authenticateMcpRequest(req: Request): Promise<Response | McpActor> {
  const issuer = mcpIssuer();
  if (!issuer) return noStore(new Response("Not Found", { status: 404 }));
  const mode = await mcpMode();
  if (mode === "OFF") return reject(503, "temporarily_unavailable");
  if ((req.headers.get("cookie") ?? "").split(";").some(cookie => RIPPLE_COOKIE.test(cookie.split("=", 1)[0].trim()))) {
    return reject(400, "invalid_request");
  }
  const origin = req.headers.get("origin");
  if (origin !== null && origin !== issuer && !MCP_CLIENT_ORIGINS.has(origin)) {
    return reject(403, "invalid_origin");
  }
  const unauthorized = () => reject(401, "invalid_token", `Bearer resource_metadata="${issuer}/.well-known/oauth-protected-resource/api/mcp", scope="ripple:read ripple:write"`);
  const bearer = /^Bearer ([^\s,]+)$/i.exec(req.headers.get("authorization") ?? "");
  if (!bearer) return unauthorized();
  const verified = await verifyAccessToken(bearer[1]);
  if (!verified) return unauthorized();
  // Shutdown mode (lib/shutdown.ts): a bearer token is a login too.
  if (await isShutOut(verified.user.adminRole)) return reject(503, "temporarily_unavailable");
  const session = await buildActorSession(verified.user.id);
  if (!session) return unauthorized();
  if (mode === "ADMIN" && !await mcpAvailableFor(verified.user.id)) return reject(503, "temporarily_unavailable");
  return {
    userId: verified.user.id, grantId: verified.grant.id,
    clientKind: verified.grant.clientKind as McpClientKind,
    scopes: verified.grant.scopes as McpScope[], session,
  };
}

export function requireScopes(body: unknown, actor: McpActor): Response | null {
  for (const message of Array.isArray(body) ? body : [body]) {
    if (!message || typeof message !== "object") continue;
    const { method, params } = message;
    if (method === "tools/call" && WRITE_TOOL_NAMES.has(params?.name) && !actor.scopes.includes("ripple:write")) return scopeChallenge();
    if ((method === "tools/call" || method === "tools/list") && !actor.scopes.includes("ripple:read")) return scopeChallenge();
  }
  return null;
}
