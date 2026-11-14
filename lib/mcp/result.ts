import { createHash, randomUUID } from "node:crypto";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { prisma } from "@/lib/prisma";
import { remainingPostsToday, todayWindow } from "@/lib/plan";
import { mcpIssuer } from "./config";
import { redactMcpSecrets } from "./redact";
import type { RouteResult } from "./call-route";

export const MAX_RESULT_CHARS = 20_000;
export const NOT_FOUND = "Not found in your account. Use list_* to get ids.";
const INVALID_CURSOR = "Invalid cursor; call again without cursor";

export function ok(json: Record<string, unknown>): CallToolResult {
  const result: CallToolResult = { content: [{ type: "text", text: JSON.stringify(json) }], structuredContent: json };
  // The cap is on the payload (spec §3.9). The text copy repeats it for clients
  // without structuredContent; counting both halved the budget and made a
  // 90-day community overview (~13.5k chars) fail every time.
  if (JSON.stringify(json).length > MAX_RESULT_CHARS) return fail("Result too large. Narrow your request or use a smaller limit.");
  return result;
}

export function fail(text: string): CallToolResult {
  return { isError: true, content: [{ type: "text", text: clip(text, 3000) }] };
}

export function clip(text: string | null | undefined, length = 280): string {
  return (text ?? "").slice(0, length);
}

export function appUrl(path: string): string {
  const issuer = mcpIssuer();
  if (!issuer) throw new Error("MCP is not configured");
  const url = new URL(path, issuer);
  if (url.origin !== issuer) throw new Error("App URL must use MCP_ISSUER");
  return url.href;
}

/** Offset-bearing local ISO time, including the date on either side of UTC midnight. */
export function localTime(date: Date, timezone: string): { local: string; offset: string } {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: timezone, year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23", timeZoneName: "longOffset",
  }).formatToParts(date);
  const part = (name: Intl.DateTimeFormatPartTypes) => parts.find(p => p.type === name)!.value;
  const offset = part("timeZoneName").replace("GMT", "") || "+00:00";
  return { local: `${part("year")}-${part("month")}-${part("day")}T${part("hour")}:${part("minute")}:${part("second")}${offset}`, offset };
}

/** Stored zones can be absent or unsupported by the server's ICU data. */
export function resolveTimezone(stored: string | null): { timezone: string; timezoneAssumed: boolean } {
  if (stored !== null) {
    try {
      new Intl.DateTimeFormat("en-US", { timeZone: stored });
      return { timezone: stored, timezoneAssumed: false };
    } catch (error) {
      if (!(error instanceof RangeError)) throw error;
    }
  }
  return { timezone: "America/New_York", timezoneAssumed: true };
}

export async function dailyCap(userId: string) {
  const user = await prisma.user.findUnique({ where: { id: userId }, select: { timezone: true } });
  if (!user) throw new Error("Missing MCP principal");
  const allowance = await remainingPostsToday(userId);
  return {
    used: allowance.usedToday, limit: Number.isFinite(allowance.limit) ? allowance.limit : null,
    resetsAtLocal: localTime(todayWindow().end, resolveTimezone(user.timezone).timezone).local,
  };
}

/** Bind cursors to the caller's filters (include userId when constructing filters). */
export function pageOf<T>(items: readonly T[], limit = 20, cursor?: string, filters: unknown = {}, rowKey = "items"): CallToolResult {
  const hash = createHash("sha256").update(JSON.stringify(filters)).digest("hex");
  let offset = 0;
  if (cursor) {
    try {
      if (!/^[A-Za-z0-9_-]+$/.test(cursor)) return fail(INVALID_CURSOR);
      const parsed = JSON.parse(Buffer.from(cursor, "base64url").toString());
      if (!Number.isSafeInteger(parsed.o) || parsed.o < 0 || parsed.o > items.length || parsed.h !== hash) return fail(INVALID_CURSOR);
      offset = parsed.o;
    } catch { return fail(INVALID_CURSOR); }
  }
  if (!Number.isInteger(limit) || limit < 1 || limit > 50) return fail("limit must be between 1 and 50");
  const rows = items.slice(offset, offset + limit);
  for (;;) {
    const nextOffset = offset + rows.length;
    const nextCursor = nextOffset < items.length ? Buffer.from(JSON.stringify({ o: nextOffset, h: hash })).toString("base64url") : null;
    const result = ok({ [rowKey]: rows, nextCursor, total: items.length });
    if (!result.isError) return result;
    if (rows.length <= 1) return fail("A row is too large. Narrow your request.");
    rows.pop();
  }
}

export interface ErrorMapHooks {
  // schedule_post owns replay recovery and posting-paused recovery in U5.
  idempotentReplay?: (response: RouteResult) => Promise<CallToolResult>;
  postingPaused?: (response: RouteResult) => Promise<CallToolResult>;
}
export interface ErrorMapContext extends ErrorMapHooks {
  ref?: string;
  userId?: string;
  tool?: string;
  cap?: () => Promise<{ used: number; limit: number | null; resetsAtLocal: string }>;
}

/** Success always requires an explicit allowlist projection from the caller. */
export async function mapHandlerResult(
  response: RouteResult,
  project: (json: unknown) => Record<string, unknown>,
  context: ErrorMapContext = {},
): Promise<CallToolResult> {
  const body = response.json && typeof response.json === "object" ? response.json as Record<string, unknown> : {};
  const message = typeof body.error === "string" ? body.error : typeof body.message === "string" ? body.message : "Request failed";
  if (response.status >= 200 && response.status < 300) {
    if (body.idempotentReplay === true && context.idempotentReplay) return context.idempotentReplay(response);
    return ok(project(response.json));
  }
  switch (response.status) {
    case 400: return fail(message + (body.fieldErrors || body.details || body.errors ? ` ${JSON.stringify(body.fieldErrors ?? body.details ?? body.errors)}` : ""));
    case 401: {
      const ref = context.ref ?? randomUUID();
      console.error(redactMcpSecrets({ evt: "mcp.wiring", ref, tool: context.tool, userId: context.userId, status: 401 }));
      return fail(`Internal error (ref ${ref})`);
    }
    case 402: return fail(`${message} ${appUrl("/billing")}`);
    case 403: {
      if (!body.upgradeRequired) return fail(message);
      const cap = context.cap ? await context.cap() : context.userId ? await dailyCap(context.userId) : null;
      return fail(cap && cap.limit !== null && cap.used >= cap.limit
        ? `${cap.used} of ${cap.limit} posts used today; resets 00:00 UTC (${cap.resetsAtLocal}). ${appUrl("/pricing/decide")}`
        : `${message} ${appUrl("/pricing/decide")}`);
    }
    case 404: return fail(NOT_FOUND);
    case 409: return fail(body.reason === "in-flight" ? "Already being created. Retry in a few seconds with the same idempotencyKey." : message);
    case 410: return fail(message);
    case 429: {
      const retry = Number(body.retryAfterSec ?? body.retryAfter ?? 60);
      return fail(`Rate limited. Retry in ${Number.isFinite(retry) ? Math.max(1, Math.ceil(retry)) : 60} s.`);
    }
    case 503: if (context.postingPaused) return context.postingPaused(response);
  }
  return fail(message);
}
