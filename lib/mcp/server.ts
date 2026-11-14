import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { McpActor } from "./actor";
import { hasCommunityLens, hasCreatorIdentity } from "./lenses";
import { registerTool } from "./define-tool";
import { MCP_INSTRUCTIONS } from "./instructions";
import { getMe } from "./tools/me";
import { readTools } from "./tools/read";
import { writeTools } from "./tools/write";
import { orgTools } from "./tools/org";

/** Called inside runAsMcpActor; each HTTP request owns its server and transport. */
export async function buildMcpServer(actor: McpActor, protocolVersion = "absent"): Promise<McpServer> {
  const server = new McpServer({ name: "Ripple", version: "1.0.0" }, { instructions: MCP_INSTRUCTIONS });
  const [creator, community] = await Promise.all([hasCreatorIdentity(actor.userId), hasCommunityLens(actor.userId)]);
  const definitions = [
    ...(creator || community ? [getMe] : []),
    ...(creator ? readTools : []),
    ...(community ? orgTools.map(tool => ({ ...tool, planGate: false })) : []),
    ...(creator && actor.scopes.includes("ripple:write") ? writeTools : []),
  ];
  for (const def of definitions) {
    if (actor.scopes.includes(def.scope)) registerTool(server, def, actor, protocolVersion);
  }
  return server;
}
