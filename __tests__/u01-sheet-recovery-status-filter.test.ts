/**
 * U01 — the Sheet recovery sweep must never place a post the creator called off.
 *
 * `recoverPendingSheetHandoffs` scans on the `publishHandoff = SHEET_PENDING`
 * marker alone. Nothing in the repo ever clears that marker, so a row that is
 * cancelled (or demoted back to PENDING_APPROVAL) AFTER a failed Sheet append
 * keeps it — and the sweep then hands the video to a human to publish. The
 * credits are held too: `refundUnplaceableScheduledPost` declines on any
 * non-null `publishHandoff`.
 *
 * The prisma mock below is a real in-memory table that EVALUATES the `where`
 * (marker, status, `updatedAt` window), so these tests fail unless the query
 * itself changes — not because a spy was called with a different literal.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

interface Row {
  id: string;
  status: string;
  publishHandoff: string | null;
  scheduledAt: Date;
  updatedAt: Date;
}

const store = vi.hoisted(() => ({
  rows: [] as Row[],
  appended: [] as string[],
  confirmed: [] as string[],
  /** Post ids whose append should throw (defect 3). */
  throwOn: new Set<string>(),
  alerts: [] as { code: string; message: string; context: Record<string, unknown> }[],
  resolved: [] as string[],
}));

const NOW = Date.UTC(2026, 7, 13, 12, 0, 0);
const MIN = 60_000;

/** Minimal but honest `where` evaluator for the three clauses this sweep uses. */
function matches(row: Row, where: any): boolean {
  if (!where) return true;
  if (where.publishHandoff !== undefined && row.publishHandoff !== where.publishHandoff) {
    return false;
  }
  if (where.status !== undefined) {
    const s = where.status;
    if (typeof s === "string") {
      if (row.status !== s) return false;
    } else if (s && Array.isArray(s.in)) {
      if (!s.in.includes(row.status)) return false;
    } else {
      throw new Error(`unsupported status clause: ${JSON.stringify(s)}`);
    }
  }
  if (where.updatedAt?.lte !== undefined) {
    if (row.updatedAt.getTime() > new Date(where.updatedAt.lte).getTime()) return false;
  }
  if (where.id !== undefined && row.id !== where.id) return false;
  return true;
}

vi.mock("@/lib/prisma", () => ({
  prisma: {
    scheduledPost: {
      findMany: async ({ where, take }: any = {}) => {
        const list = store.rows
          .filter((r) => matches(r, where))
          .sort((a, b) => a.scheduledAt.getTime() - b.scheduledAt.getTime());
        return (typeof take === "number" ? list.slice(0, take) : list).map((r) => ({
          id: r.id,
          scheduledAt: r.scheduledAt,
          status: r.status,
        }));
      },
      count: async ({ where }: any = {}) =>
        store.rows.filter((r) => matches(r, where)).length,
      updateMany: async ({ where, data }: any) => {
        const hit = store.rows.filter((r) => matches(r, where));
        for (const r of hit) Object.assign(r, data);
        return { count: hit.length };
      },
    },
  },
}));

vi.mock("@/lib/sheets/handoff-config", () => ({
  getHandoffSheetConfig: () => ({
    configured: true,
    value: {
      clientId: "c",
      clientSecret: "s",
      refreshToken: "r",
      spreadsheetId: "sheet",
      tab: "Handoff",
    },
  }),
}));

vi.mock("@/lib/sheets/client", () => ({
  getHandoffAccessToken: async () => ({ ok: true as const, value: "token" }),
}));

vi.mock("@/lib/sheets/handoff-writer", () => ({
  handoffSheetRowKey: (postId: string, scheduledAt: Date) =>
    `${postId}\u0000${scheduledAt.toISOString()}`,
  // Empty sheet: every scanned row is a genuine append, never a confirm.
  fetchHandoffSheetRowKeys: async () => ({
    ok: true as const,
    value: new Set<string>(),
  }),
  confirmHandoffSheetRow: async (postId: string) => {
    store.confirmed.push(postId);
    return 1;
  },
  appendScheduledPostRow: async ({ postId }: { postId: string }) => {
    if (store.throwOn.has(postId)) throw new Error(`boom ${postId}`);
    store.appended.push(postId);
    // Faithful to the real writer: a successful append flips the marker.
    const row = store.rows.find((r) => r.id === postId);
    if (row) row.publishHandoff = "SHEET_WRITTEN";
    return { ok: true as const };
  },
}));

vi.mock("@/lib/alerts/record", () => ({
  recordAlert: async (a: any) => {
    store.alerts.push({ code: a.code, message: a.message, context: a.context });
  },
  resolveAlert: async (a: any) => {
    store.resolved.push(a.code);
  },
}));

vi.mock("@/lib/alerts/unchanged-set-suppression", () => ({
  shouldSuppressUnchangedSetAlert: async () => ({
    suppress: false,
    setFingerprint: "fp",
  }),
}));

import { recoverPendingSheetHandoffs } from "@/lib/sheets/handoff-recovery";
import { ALERT_CODES } from "@/lib/alerts/registry";

/** A row stranded SHEET_PENDING, last touched well outside the grace window. */
function stranded(id: string, status: string, agoMs = 30 * MIN): Row {
  return {
    id,
    status,
    publishHandoff: "SHEET_PENDING",
    scheduledAt: new Date(NOW + 60 * MIN),
    updatedAt: new Date(NOW - agoMs),
  };
}

beforeEach(() => {
  store.rows = [];
  store.appended = [];
  store.confirmed = [];
  store.throwOn = new Set();
  store.alerts = [];
  store.resolved = [];
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "log").mockImplementation(() => {});
});

describe("D1 — a held or terminal post is never placed in front of staff", () => {
  it("does NOT append a CANCELLED post whose handoff marker is still SHEET_PENDING", async () => {
    store.rows.push(stranded("post-cancelled", "CANCELLED"));

    const result = await recoverPendingSheetHandoffs(NOW);

    expect(store.appended).toEqual([]);
    expect(store.confirmed).toEqual([]);
    expect(result.reWritten).toBe(0);
    expect(result.placedIds).toEqual([]);
    // The marker must be untouched: nothing may claim this row as written.
    expect(store.rows[0].publishHandoff).toBe("SHEET_PENDING");
  });

  it("does NOT append a PENDING_APPROVAL post whose handoff marker is still SHEET_PENDING", async () => {
    store.rows.push(stranded("post-held", "PENDING_APPROVAL"));

    const result = await recoverPendingSheetHandoffs(NOW);

    expect(store.appended).toEqual([]);
    expect(result.placedIds).toEqual([]);
    expect(store.rows[0].publishHandoff).toBe("SHEET_PENDING");
  });

  it("still places an ordinary SCHEDULED stranded row (no regression)", async () => {
    store.rows.push(stranded("post-live", "SCHEDULED"));

    const result = await recoverPendingSheetHandoffs(NOW);

    expect(store.appended).toEqual(["post-live"]);
    expect(result.reWritten).toBe(1);
    expect(result.placedIds).toEqual(["post-live"]);
  });

  it("places the SCHEDULED row and leaves the CANCELLED one alone in the same batch", async () => {
    store.rows.push(stranded("post-cancelled", "CANCELLED"));
    store.rows.push(stranded("post-live", "SCHEDULED"));

    await recoverPendingSheetHandoffs(NOW);

    expect(store.appended).toEqual(["post-live"]);
  });

  it("ALERTS on the unplaceable row instead of placing it — its credits are still held", async () => {
    store.rows.push(stranded("post-cancelled", "CANCELLED"));

    const result = await recoverPendingSheetHandoffs(NOW);

    expect(result.stillPending).toBe(1);
    const stale = store.alerts.filter(
      (a) => a.code === ALERT_CODES.SHEET_HANDOFF_PENDING_STALE,
    );
    expect(stale).toHaveLength(1);
    expect(stale[0].context.sampleIds).toEqual(["post-cancelled"]);
    expect(store.resolved).not.toContain(ALERT_CODES.SHEET_HANDOFF_PENDING_STALE);
  });
});

describe("D2 — the STALE incident is not closed under a row that is still stranded", () => {
  it("keeps the incident open for a stranded row edited inside the append grace window", async () => {
    // Creator keeps tweaking the caption: `updatedAt` is always < 5 min old, so
    // the append window never sees it — but it is charged and not in the Sheet.
    store.rows.push(stranded("post-edited", "SCHEDULED", 1 * MIN));

    const result = await recoverPendingSheetHandoffs(NOW);

    // Correctly not appended this tick (double-append guard).
    expect(store.appended).toEqual([]);
    // But the incident must NOT be resolved.
    expect(store.resolved).not.toContain(ALERT_CODES.SHEET_HANDOFF_PENDING_STALE);
    expect(result.stillPending).toBe(1);
    expect(
      store.alerts.filter((a) => a.code === ALERT_CODES.SHEET_HANDOFF_PENDING_STALE),
    ).toHaveLength(1);
  });

  it("does not alert on a handoff that is legitimately in flight right now", async () => {
    store.rows.push(stranded("post-inflight", "SCHEDULED", 2_000));

    const result = await recoverPendingSheetHandoffs(NOW);

    expect(store.appended).toEqual([]);
    expect(result.stillPending).toBe(0);
    expect(store.alerts).toEqual([]);
    expect(store.resolved).toContain(ALERT_CODES.SHEET_HANDOFF_PENDING_STALE);
  });

  it("resolves the incident when nothing is stranded at all", async () => {
    const result = await recoverPendingSheetHandoffs(NOW);

    expect(result.stillPending).toBe(0);
    expect(store.resolved).toContain(ALERT_CODES.SHEET_HANDOFF_PENDING_STALE);
    expect(store.resolved).toContain(ALERT_CODES.SHEET_HANDOFF_SWEEP_BLOCKED);
  });
});

describe("D3 — one throwing append does not abandon the rest of the batch", () => {
  it("finishes the batch and still alerts when a row's append throws", async () => {
    store.rows.push(stranded("post-a", "SCHEDULED"));
    store.rows.push(stranded("post-b", "SCHEDULED"));
    store.throwOn.add("post-a");

    const result = await recoverPendingSheetHandoffs(NOW);

    expect(store.appended).toEqual(["post-b"]);
    expect(result.reWritten).toBe(1);
    expect(result.appendErrors).toBe(1);
    // The tail alerting must still have run for the row left behind.
    expect(result.stillPending).toBe(1);
    expect(
      store.alerts.filter((a) => a.code === ALERT_CODES.SHEET_HANDOFF_PENDING_STALE),
    ).toHaveLength(1);
  });
});
