import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { currentMcpActor } from "@/lib/mcp/actor";

/** App guards may use the MCP principal; admin guards must stay cookie-based. */
export async function getAppSession() {
  return currentMcpActor()?.session ?? getServerSession(authOptions);
}
