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
 *   - group      "1" → return one entry per (source, code) instead of one per row
 *
 * Returns the rows newest-first by lastSeenAt + a total count for the
 * filter set so the UI can paginate.
 *
 * GROUPING (`group=1`). One incident does not mean one row. `SystemAlert`'s
 * fingerprint folds entityType+entityId, so an incident that hits N entities
 * opens N rows with the SAME source/code — the 2026-07-26 Google Drive auth
 * failure produced 22 identical CRITICAL rows, one per watch folder, and read
 * to the owner as 22 users needing to reconnect Drive. In grouped mode the
 * response carries `groups` instead of `rows`: one entry per (source, code),
 * carrying the worst severity, the number of distinct alerts folded in, and the
 * summed occurrences. The caller expands a group by re-requesting this route
 * with `source=` + `code=` (ungrouped) to get its member rows.
 *
 * Grouping is done with `groupBy` over the WHOLE filter set — not by folding a
 * page of rows client-side, which would split a group across page boundaries
 * and undercount it.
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

/**
 * Worst-first ordering for a group's severity. Deliberately NOT the string
 * `_max` Prisma would give — lexicographically "WARN" > "INFO" > "ERROR" >
 * "CRITICAL", which is exactly backwards.
 */
const SEVERITY_RANK: Record<string, number> = {
  CRITICAL: 3,
  ERROR: 2,
  WARN: 1,
  INFO: 0,
};

/**
 * Hard ceiling on distinct (source, code, severity) tuples folded in one
 * grouped request. Cardinality is bounded by the registry (ALERT_SOURCES ×
 * ALERT_CODES), so this is a safety valve, not a paging mechanism.
 */
const MAX_GROUP_TUPLES = 1_000;

export interface AlertGroup {
  /** `${source}/${code}` — stable key for React and for drill-down. */
  key: string;
  source: string;
  code: string;
  /** Worst severity among the folded rows. */
  severity: string;
  /** How many distinct SystemAlert rows this group folds (the "22"). */
  alertCount: number;
  /** Summed lifetime occurrences across those rows. */
  occurrenceCount: number;
  /** How many of the folded rows are still open. */
  openCount: number;
  firstSeenAt: string;
  lastSeenAt: string;
}

export async function GET(req: NextRequest): Promise<NextResponse> {
  const guard = await requireAdmin("page:system-health");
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

  if (searchParams.get("group") === "1") {
    const groups = await loadGroups(where, state);
    return NextResponse.json({
      groups: groups.slice(offset, offset + limit),
      total: groups.length,
      limit,
      offset,
    });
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

/**
 * Fold the filtered rows into one entry per (source, code), worst-severity and
 * most-recent first.
 *
 * Two aggregate queries, no row scan:
 *   1. groupBy (source, code, severity) for counts + time bounds. Severity is
 *      part of the key rather than an aggregate because `_max` on a string
 *      column would rank the severities alphabetically, which is wrong; the
 *      per-severity tuples are folded in JS through SEVERITY_RANK instead.
 *   2. groupBy (source, code) over the SAME filter narrowed to open rows, for
 *      `openCount` — skipped entirely when the state filter already pins every
 *      row to open or resolved.
 */
async function loadGroups(
  where: Prisma.SystemAlertWhereInput,
  state: string,
): Promise<AlertGroup[]> {
  const tuples = await prisma.systemAlert.groupBy({
    by: ["source", "code", "severity"],
    where,
    _count: { _all: true },
    _sum: { occurrenceCount: true },
    _min: { firstSeenAt: true },
    _max: { lastSeenAt: true },
    // Prisma requires an orderBy alongside take. The final worst-first order is
    // applied in JS below (severity must rank, not sort alphabetically), so this
    // only has to be deterministic.
    orderBy: [{ source: "asc" }, { code: "asc" }, { severity: "asc" }],
    take: MAX_GROUP_TUPLES,
  });

  const openByKey = new Map<string, number>();
  if (state === "open") {
    // Every matched row is already open — no second query needed.
  } else if (state === "all") {
    const openTuples = await prisma.systemAlert.groupBy({
      by: ["source", "code"],
      where: { ...where, resolvedAt: null },
      _count: { _all: true },
      orderBy: [{ source: "asc" }, { code: "asc" }],
      take: MAX_GROUP_TUPLES,
    });
    for (const t of openTuples) {
      openByKey.set(`${t.source}/${t.code}`, t._count._all);
    }
  }
  // state === "resolved" → openCount stays 0 for every group.

  const byKey = new Map<string, AlertGroup>();
  for (const t of tuples) {
    const key = `${t.source}/${t.code}`;
    const firstSeen = t._min.firstSeenAt ?? new Date(0);
    const lastSeen = t._max.lastSeenAt ?? new Date(0);
    const existing = byKey.get(key);
    if (!existing) {
      byKey.set(key, {
        key,
        source: t.source,
        code: t.code,
        severity: t.severity,
        alertCount: t._count._all,
        occurrenceCount: t._sum.occurrenceCount ?? 0,
        openCount:
          state === "open"
            ? t._count._all
            : state === "resolved"
              ? 0
              : (openByKey.get(key) ?? 0),
        firstSeenAt: firstSeen.toISOString(),
        lastSeenAt: lastSeen.toISOString(),
      });
      continue;
    }
    existing.alertCount += t._count._all;
    existing.occurrenceCount += t._sum.occurrenceCount ?? 0;
    if (state === "open") existing.openCount += t._count._all;
    if (
      (SEVERITY_RANK[t.severity] ?? 0) > (SEVERITY_RANK[existing.severity] ?? 0)
    ) {
      existing.severity = t.severity;
    }
    if (firstSeen.toISOString() < existing.firstSeenAt) {
      existing.firstSeenAt = firstSeen.toISOString();
    }
    if (lastSeen.toISOString() > existing.lastSeenAt) {
      existing.lastSeenAt = lastSeen.toISOString();
    }
  }

  return [...byKey.values()].sort(
    (a, b) =>
      (SEVERITY_RANK[b.severity] ?? 0) - (SEVERITY_RANK[a.severity] ?? 0) ||
      b.lastSeenAt.localeCompare(a.lastSeenAt),
  );
}
