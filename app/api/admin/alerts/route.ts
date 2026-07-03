/**
 * GET /api/admin/alerts
 *
 * Lists SystemAlert rows for the "System Health" admin tab. Supports filter
 * params:
 *   - severity   one of INFO | WARN | ERROR | CRITICAL (comma-separable)
 *   - source     comma-separable list of source labels (exact match, IN).
 *                BACKWARDS-COMPAT: a single value (no comma) still works.
 *   - code       exact match
 *   - state      "open" (default) | "resolved" | "all"
 *   - entityType / entityId  entity-scoped filter
 *   - q          full-text-ish search on message (ILIKE)
 *   - limit      1-200 (default 50)
 *   - offset     0+ (default 0)
 *
 * Returns the rows newest-first by lastSeenAt + a total count for the
 * filter set so the UI can paginate.
 */
import { NextRequest, NextResponse } from "next/server";
import { requireAdmin } from "@/lib/admin-auth";
import { prisma } from "@/lib/prisma";
import { Prisma } from "@prisma/client";
import { ALERT_SOURCES, ALERT_CODES } from "@/lib/alerts/registry";
import { SYNTHETIC_PROBE_FINGERPRINT } from "@/lib/alerts/synthetic-health";

const VALID_SEVERITIES = new Set(["INFO", "WARN", "ERROR", "CRITICAL"]);
const VALID_STATES = new Set(["open", "resolved", "all"]);
const MAX_LIMIT = 200;
const DEFAULT_LIMIT = 50;

export async function GET(req: NextRequest): Promise<NextResponse> {
  const guard = await requireAdmin();
  if (guard.error) return guard.error;

  const { searchParams } = new URL(req.url);

  const severityParam = searchParams.get("severity")?.trim() ?? "";
  const severities = severityParam
    ? severityParam.split(",").map((s) => s.trim()).filter((s) => VALID_SEVERITIES.has(s))
    : [];

  // Parse `source` as a comma-separated list (backwards-compatible — a
  // single value still works as IN[value]).
  const sourceParam = searchParams.get("source") ?? "";
  const sources = sourceParam
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  const codeFilter = searchParams.get("code")?.trim() ?? "";
  const entityType = searchParams.get("entityType")?.trim() ?? "";
  const entityId = searchParams.get("entityId")?.trim() ?? "";
  const q = searchParams.get("q")?.trim() ?? "";

  const stateRaw = (searchParams.get("state") ?? "open").trim();
  const state = VALID_STATES.has(stateRaw) ? stateRaw : "open";

  const limit = Math.min(
    Math.max(parseInt(searchParams.get("limit") ?? `${DEFAULT_LIMIT}`, 10) || DEFAULT_LIMIT, 1),
    MAX_LIMIT,
  );
  const offset = Math.max(parseInt(searchParams.get("offset") ?? "0", 10) || 0, 0);

  const where: Prisma.SystemAlertWhereInput = {};
  if (severities.length > 0) where.severity = { in: severities };
  if (sources.length > 0) where.source = { in: sources };
  if (codeFilter) where.code = codeFilter;
  if (entityType) where.entityType = entityType;
  if (entityId) where.entityId = entityId;
  if (q) where.message = { contains: q, mode: "insensitive" };
  if (state === "open") where.resolvedAt = null;
  else if (state === "resolved") where.resolvedAt = { not: null };

  // Suppress the synthetic alert-health self-test probe (context.synthetic ===
  // true → one stable fingerprint) from the general feed — it is a write-only
  // pipeline-liveness tick, not a real incident, and would otherwise clutter the
  // default open list forever. It stays fully inspectable when explicitly
  // filtered by its own source or code (e.g. the "Last synthetic" header check).
  const explicitlyRequestingSynthetic =
    codeFilter === ALERT_CODES.ALERT_RECORD_DROPPED ||
    sources.includes(ALERT_SOURCES.INTERNAL_ALERTS);
  if (!explicitlyRequestingSynthetic) {
    where.fingerprint = { not: SYNTHETIC_PROBE_FINGERPRINT };
  }

  const [rows, total] = await Promise.all([
    prisma.systemAlert.findMany({
      where,
      orderBy: [{ severity: "desc" }, { lastSeenAt: "desc" }],
      take: limit,
      skip: offset,
    }),
    prisma.systemAlert.count({ where }),
  ]);

  return NextResponse.json({
    rows,
    total,
    limit,
    offset,
  });
}
