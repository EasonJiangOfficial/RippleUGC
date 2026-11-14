import { mcpIssuer, mcpResource } from "@/lib/mcp/config";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const headers = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Methods": "GET, OPTIONS", "Cache-Control": "public, max-age=300" };
function enabled(request: Request) {
  return mcpIssuer() && ["/.well-known/oauth-protected-resource", "/.well-known/oauth-protected-resource/api/mcp"].includes(new URL(request.url).pathname.replace(/\/$/, ""));
}
function absent() { return new Response("Not Found", { status: 404, headers: { "Content-Type": "text/plain; charset=utf-8" } }); }
export async function GET(request: Request) {
  if (!enabled(request)) return absent();
  return Response.json({ resource: mcpResource(), authorization_servers: [mcpIssuer()], scopes_supported: ["ripple:read", "ripple:write"], bearer_methods_supported: ["header"], resource_name: "Ripple" }, { headers });
}
export async function OPTIONS(request: Request) { return enabled(request) ? new Response(null, { status: 204, headers }) : absent(); }
