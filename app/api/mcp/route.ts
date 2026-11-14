import { randomUUID } from "node:crypto";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { SUPPORTED_PROTOCOL_VERSIONS } from "@modelcontextprotocol/sdk/types.js";
import { authenticateMcpRequest, noStore, requireScopes } from "@/lib/mcp/auth";
import { runAsMcpActor } from "@/lib/mcp/actor";
import { readCappedText } from "@/lib/mcp/cimd";
import { mcpIssuer } from "@/lib/mcp/config";
import { redactMcpSecrets } from "@/lib/mcp/redact";
import { buildMcpServer } from "@/lib/mcp/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

function jsonRpcError(code: number, message: string, status: number) {
  return noStore(Response.json({ jsonrpc: "2.0", id: null, error: { code, message } }, { status }));
}

export async function POST(req: Request): Promise<Response> {
  try {
    const actor = await authenticateMcpRequest(req);
    if (actor instanceof Response) return noStore(actor);
    let raw: string;
    try { raw = await readCappedText(req, 256 * 1024); }
    catch (error) {
      if (error instanceof Error && error.message === "Body too large") return jsonRpcError(-32000, "Body too large", 413);
      throw error;
    }
    let body: unknown;
    try { body = JSON.parse(raw); }
    catch { return jsonRpcError(-32700, "Parse error", 400); }
    const scopeResponse = requireScopes(body, actor);
    if (scopeResponse) return noStore(scopeResponse);
    const protocolVersion = req.headers.get("mcp-protocol-version") ?? "absent";
    const response = await runAsMcpActor(actor, async () => {
      // The SDK skips header validation for initialize. Apply its version set
      // there too, so every unsupported header has the same HTTP outcome.
      if (protocolVersion !== "absent" && !SUPPORTED_PROTOCOL_VERSIONS.includes(protocolVersion)) {
        return jsonRpcError(-32000, "Unsupported protocol version", 400);
      }
      const server = await buildMcpServer(actor, protocolVersion);
      const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
      try {
        await server.connect(transport);
        return await transport.handleRequest(req, { parsedBody: body });
      } finally { await server.close(); }
    });
    if (response.status === 400) console.info(redactMcpSecrets({ evt: "mcp.protocol_reject", protocolVersion }));
    return noStore(response);
  } catch {
    const ref = randomUUID();
    console.error(redactMcpSecrets({ evt: "mcp.error", ref }));
    return jsonRpcError(-32603, `Internal error (ref ${ref})`, 500);
  }
}

export function GET(): Response {
  return noStore(new Response(null, { status: mcpIssuer() ? 405 : 404 }));
}
export const DELETE = GET;
