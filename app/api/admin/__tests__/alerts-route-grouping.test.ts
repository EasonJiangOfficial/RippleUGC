/**
 * Tests for GET /api/admin/alerts?group=1 — the (source, code) rollup.
 *
 * WHY THIS EXISTS. `SystemAlert`'s fingerprint folds entityType+entityId, so a
 * single incident that touches N entities opens N rows sharing one source/code.
 * The 2026-07-26 Google Drive auth failure opened 22 CRITICAL rows — one per
 * watch folder — and the owner read the ungrouped feed as "22 of my users need
 * to reconnect Google Drive". Grouping is the fix for that misread, so the
 * load-bearing assertion below is that those 22 rows collapse into exactly ONE
 * entry that reports `alertCount: 22`.
 *
 * Kept in its own file so the existing source-filter suite
 * (`alerts-route.test.ts`) keeps its narrower prisma mock untouched.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

// ─── Auth mock ──────────────────────────────────────────────────────────────
const requireAdminMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/admin-auth", () => ({
  requireAdmin: (...args: unknown[]) => requireAdminMock(...args),
}));

// ─── Prisma mock ────────────────────────────────────────────────────────────
const findManyMock = vi.hoisted(() => vi.fn());
const countMock = vi.hoisted(() => vi.fn());
const groupByMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/prisma", () => ({
  prisma: {
    systemAlert: {
      findMany: (...args: unknown[]) => findManyMock(...args),
      count: (...args: unknown[]) => countMock(...args),
      groupBy: (...args: unknown[]) => groupByMock(...args),
    },
  },
}));

// Import AFTER mocks so the route picks them up.
import { GET } from "@/app/api/admin/alerts/route";

interface GroupJson {
  key: string;
  source: string;
  code: string;
  severity: string;
  alertCount: number;
  occurrenceCount: number;
  openCount: number;
  firstSeenAt: string;
  lastSeenAt: string;
}

function makeReq(query = ""): NextRequest {
  return new NextRequest(`http://localhost/api/admin/alerts${query}`, {
    method: "GET",
  });
}

/** One `groupBy(source, code, severity)` tuple as Prisma returns it. */
function tuple(
  source: string,
  code: string,
  severity: string,
  count: number,
  occ: number,
  first: string,
  last: string,
) {
  return {
    source,
    code,
    severity,
    _count: { _all: count },
    _sum: { occurrenceCount: occ },
    _min: { firstSeenAt: new Date(first) },
    _max: { lastSeenAt: new Date(last) },
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  requireAdminMock.mockResolvedValue({ userId: "u-admin", error: null });
  findManyMock.mockResolvedValue([]);
  countMock.mockResolvedValue(0);
  groupByMock.mockResolvedValue([]);
});

describe("GET /api/admin/alerts?group=1", () => {
  it("folds the 22-row Google Drive incident into ONE group saying 22 alerts", async () => {
    groupByMock.mockResolvedValueOnce([
      tuple(
        "worker/drive-watch",
        "DRIVE_AUTH_FAILED",
        "CRITICAL",
        22,
        140,
        "2026-07-26T01:00:00.000Z",
        "2026-07-26T09:00:00.000Z",
      ),
    ]);

    const res = await GET(makeReq("?group=1"));
    expect(res.status).toBe(200);
    const json = (await res.json()) as { groups: GroupJson[]; total: number };

    // The whole point: one incident reads as one row.
    expect(json.groups).toHaveLength(1);
    expect(json.total).toBe(1);
    expect(json.groups[0].alertCount).toBe(22);
    expect(json.groups[0].key).toBe("worker/drive-watch/DRIVE_AUTH_FAILED");
    expect(json.groups[0].occurrenceCount).toBe(140);
  });

  it("aggregates over the whole filter set, not over one page of rows", async () => {
    // A client-side fold of `limit` rows would split a group across page
    // boundaries and undercount it, so the route must not read rows at all.
    groupByMock.mockResolvedValueOnce([
      tuple(
        "worker/drive-watch",
        "DRIVE_AUTH_FAILED",
        "CRITICAL",
        22,
        140,
        "2026-07-26T01:00:00.000Z",
        "2026-07-26T09:00:00.000Z",
      ),
    ]);

    await GET(makeReq("?group=1&limit=5"));

    expect(findManyMock).not.toHaveBeenCalled();
    const args = groupByMock.mock.calls[0][0] as { by: string[]; take?: number };
    expect(args.by).toEqual(["source", "code", "severity"]);
    // `take` is a cardinality safety valve, never the page size.
    expect(args.take).toBeGreaterThan(5);
  });

  it("reports the WORST severity in a mixed group, not the alphabetical max", async () => {
    // Lexicographically "WARN" > "INFO" > "ERROR" > "CRITICAL", which is exactly
    // backwards — a CRITICAL folded together with WARNs must still read CRITICAL.
    groupByMock.mockResolvedValueOnce([
      tuple("worker/drive-watch", "DRIVE_AUTH_FAILED", "WARN", 3, 3,
        "2026-07-20T00:00:00.000Z", "2026-07-25T00:00:00.000Z"),
      tuple("worker/drive-watch", "DRIVE_AUTH_FAILED", "CRITICAL", 2, 9,
        "2026-07-19T00:00:00.000Z", "2026-07-26T00:00:00.000Z"),
      tuple("worker/drive-watch", "DRIVE_AUTH_FAILED", "INFO", 1, 1,
        "2026-07-18T00:00:00.000Z", "2026-07-21T00:00:00.000Z"),
    ]);

    const res = await GET(makeReq("?group=1"));
    const json = (await res.json()) as { groups: GroupJson[] };

    expect(json.groups).toHaveLength(1);
    expect(json.groups[0].severity).toBe("CRITICAL");
    // Counts and time bounds fold across the severity tuples too.
    expect(json.groups[0].alertCount).toBe(6);
    expect(json.groups[0].occurrenceCount).toBe(13);
    expect(json.groups[0].firstSeenAt).toBe("2026-07-18T00:00:00.000Z");
    expect(json.groups[0].lastSeenAt).toBe("2026-07-26T00:00:00.000Z");
  });

  it("orders groups worst-severity first, then most-recent", async () => {
    groupByMock.mockResolvedValueOnce([
      tuple("client/runtime", "CLIENT_UNHANDLED_ERROR", "WARN", 6, 29,
        "2026-07-01T00:00:00.000Z", "2026-07-26T16:00:00.000Z"),
      tuple("worker/drive-watch", "DRIVE_AUTH_FAILED", "CRITICAL", 22, 140,
        "2026-07-26T01:00:00.000Z", "2026-07-26T09:00:00.000Z"),
      tuple("client/render", "CLIENT_RENDER_CRASH", "ERROR", 5, 16,
        "2026-07-07T00:00:00.000Z", "2026-07-24T17:00:00.000Z"),
    ]);

    const res = await GET(makeReq("?group=1"));
    const json = (await res.json()) as { groups: GroupJson[] };

    expect(json.groups.map((g) => g.severity)).toEqual([
      "CRITICAL",
      "ERROR",
      "WARN",
    ]);
  });

  it("state=open needs no second query — every matched row is open", async () => {
    groupByMock.mockResolvedValueOnce([
      tuple("client/render", "CLIENT_RENDER_CRASH", "ERROR", 5, 16,
        "2026-07-07T00:00:00.000Z", "2026-07-24T17:00:00.000Z"),
    ]);

    const res = await GET(makeReq("?group=1&state=open"));
    const json = (await res.json()) as { groups: GroupJson[] };

    expect(groupByMock).toHaveBeenCalledTimes(1);
    expect(json.groups[0].openCount).toBe(5);
    expect(json.groups[0].alertCount).toBe(5);
  });

  it("state=all runs a second open-only rollup so openCount < alertCount shows", async () => {
    groupByMock
      .mockResolvedValueOnce([
        tuple("client/render", "CLIENT_RENDER_CRASH", "ERROR", 5, 16,
          "2026-07-07T00:00:00.000Z", "2026-07-24T17:00:00.000Z"),
      ])
      .mockResolvedValueOnce([
        {
          source: "client/render",
          code: "CLIENT_RENDER_CRASH",
          _count: { _all: 2 },
        },
      ]);

    const res = await GET(makeReq("?group=1&state=all"));
    const json = (await res.json()) as { groups: GroupJson[] };

    expect(groupByMock).toHaveBeenCalledTimes(2);
    const secondArgs = groupByMock.mock.calls[1][0] as {
      by: string[];
      where: { resolvedAt: null };
    };
    expect(secondArgs.by).toEqual(["source", "code"]);
    expect(secondArgs.where.resolvedAt).toBeNull();
    expect(json.groups[0].alertCount).toBe(5);
    expect(json.groups[0].openCount).toBe(2);
  });

  it("state=resolved reports openCount 0 without a second query", async () => {
    groupByMock.mockResolvedValueOnce([
      tuple("client/render", "CLIENT_RENDER_CRASH", "ERROR", 5, 16,
        "2026-07-07T00:00:00.000Z", "2026-07-24T17:00:00.000Z"),
    ]);

    const res = await GET(makeReq("?group=1&state=resolved"));
    const json = (await res.json()) as { groups: GroupJson[] };

    expect(groupByMock).toHaveBeenCalledTimes(1);
    expect(json.groups[0].openCount).toBe(0);
  });

  it("carries the existing filters into the rollup's where clause", async () => {
    groupByMock.mockResolvedValueOnce([]);

    await GET(makeReq("?group=1&severity=CRITICAL&source=worker/drive-watch"));

    const args = groupByMock.mock.calls[0][0] as {
      where: { severity?: unknown; source?: unknown; resolvedAt?: unknown };
    };
    expect(args.where.severity).toEqual({ in: ["CRITICAL"] });
    expect(args.where.source).toEqual({ in: ["worker/drive-watch"] });
    // default state=open still applies
    expect(args.where.resolvedAt).toBeNull();
  });

  it("without ?group=1 the flat row feed is unchanged", async () => {
    findManyMock.mockResolvedValue([{ id: "a1" }]);
    countMock.mockResolvedValue(1);

    const res = await GET(makeReq(""));
    const json = (await res.json()) as { rows?: unknown[]; groups?: unknown[] };

    expect(groupByMock).not.toHaveBeenCalled();
    expect(json.rows).toHaveLength(1);
    expect(json.groups).toBeUndefined();
  });
});
