import { NextRequest, NextResponse } from "next/server";
import { requireSession } from "@/lib/session";
import { guardAdminImpersonation } from "@/lib/admin/impersonation";
import { prisma } from "@/lib/prisma";
import { routeHandler } from "@/lib/api/json-boundary";
import { principalRefusal } from "@/lib/mcp/authorize";
import { mcpAvailableFor, mcpResource } from "@/lib/mcp/config";
import type { McpConnectionsResponse, McpClientKind } from "@/lib/mcp/connections-types";

/** A malformed MCP_ISSUER hides the bubble and card; it never 500s every page (config.ts). */
function safeResource(): string | null {
  try { return mcpResource(); } catch { return null; }
}

async function getHandler(req: NextRequest) {
  const { userId, actingAsTarget, error } = await requireSession();
  if (error) return error;

  const serverUrl = safeResource();
  if (serverUrl === null) {
    // The connector is dark: no lens, plan or impersonation queries on every nav render.
    const dark: McpConnectionsResponse = { available: false, eligible: false, reason: null, impersonating: false, serverUrl: null, connections: [] };
    return NextResponse.json(dark, { headers: { "Cache-Control": "no-store" } });
  }

  const refusal = await principalRefusal(userId);
  if (refusal === "signed_out") {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const reason = refusal === "needs_plan" ? "plan" : refusal;
  const impersonating = Boolean(
    actingAsTarget ||
    (await guardAdminImpersonation()) ||
    ["admin_impersonation", "rc_impersonate", "rc_preview_role", "rc_student_view"].some(name => req.cookies.has(name)),
  );
  const available = await mcpAvailableFor(userId);
  // Act-as / View-as never sees the target's connections; the UI hides the card anyway.
  const grants = impersonating ? [] : await prisma.mcpGrant.findMany({
    where: {
      userId,
      revokedAt: null,
      tokens: { some: { kind: "REFRESH", expiresAt: { gt: new Date() } } },
    },
    orderBy: { createdAt: "desc" },
    select: {
      id: true, clientKind: true, redirectUri: true, scopes: true,
      createdAt: true, lastUsedAt: true,
    },
  });
  const response: McpConnectionsResponse = {
    available, eligible: reason === null, reason, impersonating, serverUrl,
    connections: grants.map(grant => {
      const hostname = new URL(grant.redirectUri).hostname;
      return {
        id: grant.id,
        clientKind: grant.clientKind as McpClientKind,
        host: ["127.0.0.1", "[::1]"].includes(hostname) ? "localhost" : hostname,
        scopes: grant.scopes,
        createdAt: grant.createdAt.toISOString(),
        lastUsedAt: grant.lastUsedAt?.toISOString() ?? null,
      };
    }),
  };
  return NextResponse.json(response, { headers: { "Cache-Control": "no-store" } });
}

export const GET = routeHandler("user/mcp-connections GET", getHandler);
