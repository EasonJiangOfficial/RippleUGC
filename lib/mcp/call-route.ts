import { NextRequest } from "next/server";
import { mcpIssuer } from "./config";

export interface RouteResult { status: number; json: unknown }
export interface RouteOptions<P extends Record<string, string> = Record<string, string>> {
  method: "GET" | "POST" | "PATCH";
  path: string;
  query?: Record<string, string | number | boolean | undefined>;
  body?: unknown;
  params?: P;
}

export async function callRoute<P extends Record<string, string>>(
  handler: (req: NextRequest, context: { params: Promise<P> }) => Promise<Response> | Response,
  options: RouteOptions<P>,
): Promise<RouteResult> {
  const issuer = mcpIssuer();
  if (!issuer) throw new Error("MCP is not configured");
  const url = new URL(options.path, issuer);
  if (url.origin !== issuer) throw new Error("Handler URL must use MCP_ISSUER");
  for (const [key, value] of Object.entries(options.query ?? {})) {
    if (value !== undefined) url.searchParams.set(key, String(value));
  }
  const req = new NextRequest(url, {
    method: options.method,
    headers: { "content-type": "application/json" },
    ...(options.body !== undefined ? { body: JSON.stringify(options.body) } : {}),
  });
  const response = await handler(req, { params: Promise.resolve(options.params ?? {} as P) });
  const text = await response.text();
  return { status: response.status, json: text ? JSON.parse(text) : null };
}
