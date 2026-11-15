import { randomBytes, timingSafeEqual } from "node:crypto";
import type { Session } from "next-auth";
import { checkRateLimit, sharedRedis } from "@/lib/rate-limit";
import { requireSession } from "@/lib/session";
import { guardAdminImpersonation } from "@/lib/admin/impersonation";
import { buildActorSession, runAsMcpActor, type McpClientKind, type McpScope } from "./actor";
import { mcpAvailableFor, mcpIssuer, mcpResource } from "./config";
import { hasCommunityLens, hasCreatorIdentity, isPlanEligible, isStaffOnly } from "./lenses";
import { CURSOR_CLIENT_ID, validateClientId, type ClientMetadata } from "./cimd";

export interface AuthRequest {
  clientId: string; clientKind: McpClientKind; redirectUri: string;
  codeChallenge: string; scopes: McpScope[]; resource: string; state: string | null;
}
export type AuthorizationCode = Omit<AuthRequest, "state"> & { userId: string };
export const MCP_AUTH_REQUEST_COOKIE = "mcp_ar";
export const MCP_AUTH_REQUEST_TTL = 900;
export function authRequestBoundTo(cookieValue: string | undefined, rid: string): boolean {
  if (!cookieValue || !/^[A-Za-z0-9_-]{22}$/.test(cookieValue) || !/^[A-Za-z0-9_-]{22}$/.test(rid)) return false;
  return timingSafeEqual(Buffer.from(cookieValue), Buffer.from(rid));
}
export function authRequestCookie(rid: string, maxAge = MCP_AUTH_REQUEST_TTL): string {
  return `${MCP_AUTH_REQUEST_COOKIE}=${rid}; HttpOnly; SameSite=Lax; Path=/;${new URL(mcpIssuer()!).protocol === "https:" ? " Secure;" : ""} Max-Age=${maxAge}`;
}
export const NO_STORE = { "Cache-Control": "no-store", Pragma: "no-cache" };
export function oauthJson(body: unknown, status = 200) { return Response.json(body, { status, headers: NO_STORE }); }
export function oauthError(error: string, status = 400) { return oauthJson({ error }, status); }
export function plainError(status: number) {
  return new Response(status === 404 ? "Not Found" : status === 503 ? "Temporarily unavailable" : "Invalid request", {
    status, headers: { ...NO_STORE, "Content-Type": "text/plain; charset=utf-8", "X-Robots-Tag": "noindex, nofollow" },
  });
}

function redirectUrl(value: string): URL | null {
  try {
    const url = new URL(value);
    // Reject normalized spellings, credentials, even empty query/fragment markers.
    const literalLoopback = /^http:\/\/(?:localhost|127\.0\.0\.1)(?::[0-9]+)?\/callback$/.test(value);
    if ((!literalLoopback && url.href !== value) || url.username || url.password || value.includes("?") || value.includes("#")) return null;
    return url;
  } catch { return null; }
}
export function isLoopback(url: URL): boolean {
  return url.protocol === "http:" && ["localhost", "127.0.0.1"].includes(url.hostname) && url.pathname === "/callback" && !url.search && !url.hash && !url.username && !url.password;
}
export function redirectUrisMatch(left: string, right: string): boolean {
  const a = redirectUrl(left), b = redirectUrl(right);
  if (!a || !b) return false;
  return isLoopback(a) && isLoopback(b) ? a.hostname === b.hostname : left === right;
}
export function validateRedirect(clientId: string, redirectUri: string, doc: ClientMetadata): McpClientKind | null {
  const client = validateClientId(clientId), redirect = redirectUrl(redirectUri);
  if (!client || !redirect || !doc.redirect_uris.some(uri => redirectUrisMatch(uri, redirectUri))) return null;
  const claude = client.hostname === "claude.ai" || client.hostname === "claude.com";
  if (isLoopback(redirect)) return claude ? "claude-code" : "local";
  if (redirect.protocol !== "https:" || redirect.port) return null;
  if (claude && ["claude.ai", "claude.com"].includes(redirect.hostname) && redirect.pathname === "/api/mcp/auth_callback") return "claude";
  if (client.hostname === "chatgpt.com" && redirect.hostname === "chatgpt.com" && (redirect.pathname === "/connector_platform_oauth_redirect" || /^\/connector\/oauth\/[A-Za-z0-9_-]{1,128}$/.test(redirect.pathname))) return "chatgpt";
  // Grok's CIMD (https://grok.com/oauth/mcp-client.json) lists both hosts.
  if (client.hostname === "grok.com" && ["grok.com", "console.x.ai"].includes(redirect.hostname) && redirect.pathname === "/connectors-oauth-exchange-code/") return "grok";
  if (clientId === CURSOR_CLIENT_ID) {
    if (redirect.hostname === "www.cursor.com" && ["/agents/mcp/oauth/callback", "/bot/mcp/oauth/callback"].includes(redirect.pathname)) return "cursor";
    // Cursor's metadata also declares Grok's hosted callback.
    if (redirectUri === "https://grok.com/connectors-oauth-exchange-code/") return "grok";
  }
  return null;
}
export function parseScopes(value: string | null): McpScope[] | null {
  if (value === null) return ["ripple:read", "ripple:write"];
  const scopes = value.split(" ").filter(Boolean);
  if (scopes.some(scope => !["ripple:read", "ripple:write", "offline_access"].includes(scope))) return null;
  return [...new Set(scopes.filter((scope): scope is McpScope => scope !== "offline_access"))];
}
export function normalizeResource(value: string | null): string | null {
  return value === null ? mcpResource() : value.replace(/\/$/, "");
}
export function authorizationRedirect(request: Pick<AuthRequest, "redirectUri" | "state">, params: Record<string, string>): string {
  const url = new URL(request.redirectUri);
  for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
  if (request.state !== null) url.searchParams.set("state", request.state);
  url.searchParams.set("iss", mcpIssuer()!);
  return url.href;
}
export function validateAuthorizationRequest(params: URLSearchParams): { scopes: McpScope[]; resource: string } | { error: string } {
  if ([...params.keys()].some(key => params.getAll(key).length > 1)) return { error: "invalid_request" };
  if (params.get("response_type") !== "code" || params.get("code_challenge_method") !== "S256" || !/^[A-Za-z0-9_-]{43}$/.test(params.get("code_challenge") ?? "")) return { error: "invalid_request" };
  const resource = normalizeResource(params.get("resource"));
  if (resource !== mcpResource()) return { error: "invalid_target" };
  const scopes = parseScopes(params.get("scope"));
  return scopes === null ? { error: "invalid_scope" } : { scopes: scopes.length ? scopes : ["ripple:read"], resource: resource! };
}
export async function storeAuthRequest(request: AuthRequest): Promise<string> {
  const rid = randomBytes(16).toString("base64url");
  await sharedRedis().set(`mcp:authreq:${rid}`, JSON.stringify(request), "EX", MCP_AUTH_REQUEST_TTL);
  return rid;
}
export async function readAuthRequest(rid: string): Promise<AuthRequest | null> {
  if (!/^[A-Za-z0-9_-]{22}$/.test(rid)) return null;
  const value = await sharedRedis().get(`mcp:authreq:${rid}`);
  return value ? JSON.parse(value) : null;
}
export async function consumeAuthRequest(rid: string): Promise<AuthRequest | null> {
  if (!/^[A-Za-z0-9_-]{22}$/.test(rid)) return null;
  const value = await sharedRedis().getdel(`mcp:authreq:${rid}`);
  return value ? JSON.parse(value) : null;
}

export type ConsentRefusal = "signed_out" | "unavailable" | "impersonating" | "staff" | "brand_only" | "needs_plan";
export async function principalRefusal(userId: string): Promise<"staff" | "brand_only" | "needs_plan" | "signed_out" | null> {
  const session = await buildActorSession(userId);
  if (!session) return "signed_out";
  return runAsMcpActor({ userId, session, grantId: null, clientKind: "local", scopes: [] }, async () => {
    if (await isStaffOnly(userId)) return "staff";
    const creator = await hasCreatorIdentity(userId), coach = await hasCommunityLens(userId);
    if (!creator && !coach) return "brand_only";
    if (creator && !coach && !(await isPlanEligible(userId))) return "needs_plan";
    return null;
  });
}
export async function refusalFor({ session, cookieNames, userId }: { session: Session | null; cookieNames: Iterable<string>; userId: string }): Promise<ConsentRefusal | null> {
  const rawId = (session?.user as { id?: string } | undefined)?.id;
  if (!rawId) return "signed_out";
  if (rawId !== userId) return "impersonating";
  if ([...cookieNames].some(name => ["admin_impersonation", "rc_impersonate", "rc_preview_role", "rc_student_view"].includes(name))) return "impersonating";
  const effective = await requireSession();
  if (effective.actingAsTarget || await guardAdminImpersonation()) return "impersonating";
  if (!(await mcpAvailableFor(rawId))) return "unavailable";
  return principalRefusal(rawId);
}
export async function rateLimit(key: string, maxRequests: number): Promise<boolean> {
  try { return (await checkRateLimit(`mcp:${key}`, { maxRequests, windowSec: 60 })).allowed; }
  catch { return true; } // OAuth counters fail open; auth state itself fails closed.
}
export function requestIp(request: Request): string { return request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "unknown"; }
