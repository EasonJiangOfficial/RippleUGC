import { randomUUID } from "node:crypto";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import type { z } from "zod";
import { checkRateLimit } from "@/lib/rate-limit";
import type { McpActor, McpScope } from "./actor";
import { isPlanEligible } from "./lenses";
import { appUrl, fail, mapHandlerResult, type ErrorMapHooks } from "./result";
import { redactMcpSecrets } from "./redact";
import type { RouteResult } from "./call-route";

export interface RouteToolResult extends RouteResult, ErrorMapHooks {
  project: (json: unknown) => Record<string, unknown>;
}
export interface ToolDef {
  name: string;
  title: string;
  description: string;
  inputSchema: z.ZodRawShape;
  scope: McpScope;
  /** Coach tools and get_me skip the creator plan gate. */
  planGate?: boolean;
  idempotentHint?: boolean;
  openWorldHint?: boolean;
  /** A tighter per-user limit on top of the scope's, for a tool that spends something scarce. */
  limit?: { maxRequests: number; windowSec: number };
  handler: (args: Record<string, unknown>, actor: McpActor) => Promise<CallToolResult | RouteToolResult>;
}

export function defineTool(def: ToolDef): ToolDef {
  if (!/^[A-Za-z0-9_.-]{1,64}$/.test(def.name)) throw new Error("Invalid MCP tool name");
  if (!def.title) throw new Error("MCP tools require a title");
  return def;
}

export async function executeTool(def: ToolDef, args: Record<string, unknown>, actor: McpActor, protocolVersion = "absent"): Promise<CallToolResult> {
  const started = Date.now();
  let status = 200;
  let result: CallToolResult | undefined;
  try {
    if (!actor.scopes.includes(def.scope)) { status = 403; return result = fail("Insufficient scope. Reconnect with the required permissions."); }
    if (def.name !== "get_me" && def.planGate !== false && !await isPlanEligible(actor.userId)) {
      status = 403;
      return result = fail(`An active creator plan is required. ${appUrl("/pricing/decide")}`);
    }
    const write = def.scope === "ripple:write";
    const limits = write
      ? [{ key: `mcp:w:${actor.userId}`, maxRequests: 20, windowSec: 60, failClosed: true }, { key: `mcp:wd:${actor.userId}`, maxRequests: 200, windowSec: 86400, failClosed: true }]
      : [{ key: `mcp:r:${actor.grantId}`, maxRequests: 120, windowSec: 60, failClosed: false }];
    if (def.limit) limits.push({ key: `mcp:t:${def.name}:${actor.userId}`, ...def.limit, failClosed: write });
    for (const { key, ...options } of limits) {
      let limit;
      try { limit = await checkRateLimit(key, options); }
      catch (error) { if (write) throw error; else continue; }
      if (!limit.allowed) {
        status = 429;
        return result = fail(`Rate limited. Retry in ${limit.retryAfterSec} s.`);
      }
    }
    const output = await def.handler(args, actor);
    if ("status" in output && "project" in output) {
      const route = output as RouteToolResult;
      status = route.status;
      result = await mapHandlerResult(route, route.project, { ...route, tool: def.name, userId: actor.userId });
    } else result = output as CallToolResult;
    return result;
  } catch (error) {
    const ref = randomUUID();
    status = 500;
    // Do not log the exception message: it may contain argument values or credentials.
    console.error(redactMcpSecrets({ evt: "mcp.error", ref, tool: def.name, error: error instanceof Error ? error.name : "unknown" }));
    return result = fail(`Something went wrong (ref ${ref})`);
  } finally {
    console.info(redactMcpSecrets({
      evt: "mcp.call", tool: def.name, userId: actor.userId, grantId: actor.grantId,
      client: actor.clientKind, protocolVersion, outcome: result?.isError ? "error" : "success",
      status, ms: Date.now() - started, argKeys: Object.keys(args),
    }));
  }
}

export function registerTool(server: McpServer, definition: ToolDef, actor: McpActor, protocolVersion = "absent") {
  const def = defineTool(definition);
  const write = def.scope === "ripple:write";
  server.registerTool(def.name, {
    title: def.title, description: def.description, inputSchema: def.inputSchema,
    annotations: {
      readOnlyHint: !write, destructiveHint: write,
      idempotentHint: write ? def.idempotentHint ?? false : true,
      openWorldHint: write ? def.openWorldHint ?? false : false,
    },
    _meta: { securitySchemes: [{ type: "oauth2", scopes: [def.scope] }] },
  }, args => executeTool(def, args, actor, protocolVersion));
}
