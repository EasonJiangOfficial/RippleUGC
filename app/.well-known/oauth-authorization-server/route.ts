import { mcpIssuer } from "@/lib/mcp/config";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const headers = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Methods": "GET, OPTIONS", "Cache-Control": "public, max-age=300" };
function absent() { return new Response("Not Found", { status: 404, headers: { "Content-Type": "text/plain; charset=utf-8" } }); }
export async function GET() {
  const issuer = mcpIssuer();
  if (!issuer) return absent();
  return Response.json({
    issuer, authorization_endpoint: `${issuer}/api/mcp-oauth/authorize`, token_endpoint: `${issuer}/api/mcp-oauth/token`, revocation_endpoint: `${issuer}/api/mcp-oauth/revoke`,
    response_types_supported: ["code"], grant_types_supported: ["authorization_code", "refresh_token"], code_challenge_methods_supported: ["S256"], token_endpoint_auth_methods_supported: ["none"],
    client_id_metadata_document_supported: true, authorization_response_iss_parameter_supported: true, scopes_supported: ["ripple:read", "ripple:write", "offline_access"],
  }, { headers });
}
export async function OPTIONS() { return mcpIssuer() ? new Response(null, { status: 204, headers }) : absent(); }
