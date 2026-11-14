import { prisma } from "@/lib/prisma";
import { getSiteSettings } from "@/lib/site-settings";
import { redactMcpSecrets } from "./redact";

export type McpMode = "OFF" | "ADMIN" | "ALL";

/** Only explicit configuration may define the OAuth issuer/audience. */
export function mcpIssuer(): string | null {
  const value = process.env.MCP_ISSUER;
  if (!value) return null;
  let url: URL;
  try { url = new URL(value); } catch { throw new Error("Invalid MCP_ISSUER"); }
  const localHttp = url.protocol === "http:" && ["localhost", "127.0.0.1"].includes(url.hostname);
  if ((!localHttp && url.protocol !== "https:") || url.username || url.password ||
      url.pathname !== "/" || url.search || url.hash) {
    throw new Error("MCP_ISSUER must be an HTTPS origin (HTTP allowed only on localhost or 127.0.0.1)");
  }
  return url.origin;
}

export function mcpResource(): string | null {
  const issuer = mcpIssuer();
  return issuer === null ? null : `${issuer}/api/mcp`;
}

export async function mcpMode(): Promise<McpMode> {
  const mode = (await getSiteSettings()).mcpConnectorMode;
  return mode === "ADMIN" || mode === "ALL" ? mode : "OFF";
}

/**
 * Rollout availability only; callers separately enforce lenses and plan.
 * A malformed MCP_ISSUER reads as "not available" here (logged), so the
 * Settings card and nav bubble hide instead of failing every request; the
 * OAuth and MCP routes call mcpIssuer() directly and still fail loudly.
 */
export async function mcpAvailableFor(userId: string): Promise<boolean> {
  let issuer: string | null;
  try {
    issuer = mcpIssuer();
  } catch (error) {
    console.error(redactMcpSecrets({ evt: "mcp.config_error", error: error instanceof Error ? error.name : "unknown" }));
    return false;
  }
  if (!issuer) return false;
  const mode = await mcpMode();
  if (mode === "OFF") return false;
  const user = await prisma.user.findUnique({ where: { id: userId }, select: { adminRole: true } });
  return user !== null && (mode === "ALL" || user.adminRole === "ADMIN");
}
