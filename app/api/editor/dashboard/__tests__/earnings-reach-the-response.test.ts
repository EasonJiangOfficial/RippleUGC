/**
 * THE MONEY THE ROUTE COMPUTES HAS TO REACH THE CLIENT.
 *
 * `GET /api/editor/dashboard` awaited `getEditorEarningsSeriesSince` and
 * `getEditorReleaseStats`, each with a docblock explaining why the money is
 * composed in the ROUTE rather than in the money-free data layer — and then
 * returned `{ ...toResponse(dashboard), hasOrgRelationship }`, dropping both.
 *
 * The client reads `dash.earnedCentsForPeriod ?? 0`, so the "Earned" tile
 * showed $0.00 for EVERY editor ALWAYS, and `dashboard.releaseStats` was
 * permanently undefined so the hand-back card never rendered. Found by an
 * editor with a live $3.50 RECORDED accrual reading $0.00.
 *
 * Nothing could catch it: a fetched value that is never used is invisible to
 * tsc, and every existing test asserted on fields the response DID contain.
 * This test asserts the opposite direction — that what was computed is
 * actually served — which is the only shape that would have failed.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const mockRequireEditor = vi.hoisted(() => vi.fn());
vi.mock("@/lib/editor/auth", () => ({ requireEditor: () => mockRequireEditor() }));

const mockDashboard = vi.hoisted(() => vi.fn());
vi.mock("@/lib/editor/dashboard", () => ({
  getEditorDashboard: (...a: unknown[]) => mockDashboard(...a),
}));

const mockSeries = vi.hoisted(() => vi.fn());
const mockRelease = vi.hoisted(() => vi.fn());
// importOriginal, not a bare factory: lib/alerts/editor-releases.ts imports
// LIVE_EARNING_WHERE from this module, so replacing the whole module blanks a
// constant a DIFFERENT module needs and the failure surfaces far from here.
vi.mock("@/lib/editor/earnings", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/editor/earnings")>()),
  getEditorEarningsSeriesSince: (...a: unknown[]) => mockSeries(...a),
}));
vi.mock("@/lib/alerts/editor-releases", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/alerts/editor-releases")>()),
  getEditorReleaseStats: (...a: unknown[]) => mockRelease(...a),
}));

import { GET } from "@/app/api/editor/dashboard/route";

const RELEASE = { released: 2, claimed: 5, ratePct: 40, windowDays: 30 };

beforeEach(() => {
  vi.clearAllMocks();
  mockRequireEditor.mockResolvedValue({
    userId: "ed_1",
    creatorUserIds: ["c1"],
    hasOrgRelationship: true,
    error: null,
  });
  // The full shape `toResponse` walks. Minimal but COMPLETE — a partial
  // fixture throws inside the mapper and the failure looks like a route bug.
  mockDashboard.mockResolvedValue({
    period: "30d",
    overview: {
      videosEdited: 1,
      avgEditMs: null,
      avgRevisionsPerVideo: null,
      inEditingNow: 0,
      assignedStudents: 0,
    },
    queueSnapshot: {},
    trend: [],
    byStudent: [],
    editTimeDistribution: [],
    revisionDistribution: [],
    recentActivity: [],
  });
  // $3.50 accrued — the exact shape of the row that read as $0.00.
  mockSeries.mockResolvedValue({
    totalCents: 350,
    points: [{ date: "2026-08-27", cents: 350 }],
  });
  mockRelease.mockResolvedValue(RELEASE);
});

const call = () =>
  GET(new Request("https://app.test/api/editor/dashboard?period=30d"));

describe("GET /api/editor/dashboard serves the money it computes", () => {
  it("returns earnedCentsForPeriod, so the Earned tile can be non-zero", async () => {
    const body = await (await call()).json();
    expect(body.earnedCentsForPeriod).toBe(350);
  });

  it("returns the earnings series, so the tile and the chart share one source", async () => {
    const body = await (await call()).json();
    expect(body.earningsSeries).toEqual([{ date: "2026-08-27", cents: 350 }]);
    // The tile's number must BE the chart's total, not a second aggregate that
    // happens to agree — lib/editor/earnings.ts derives one from the other.
    const summed = (body.earningsSeries as { cents: number }[]).reduce(
      (n, p) => n + p.cents,
      0,
    );
    expect(summed).toBe(body.earnedCentsForPeriod);
  });

  it("returns releaseStats, so the hand-back card can render at all", async () => {
    const body = await (await call()).json();
    expect(body.releaseStats).toEqual(RELEASE);
  });

  it("zero accrued is a real zero, not the old permanent one", async () => {
    mockSeries.mockResolvedValue({ totalCents: 0, points: [] });
    const body = await (await call()).json();
    // The FIELD is present and is 0 — distinguishable from absent, which is
    // what the client's `?? 0` was silently papering over.
    expect(body).toHaveProperty("earnedCentsForPeriod", 0);
  });
});
