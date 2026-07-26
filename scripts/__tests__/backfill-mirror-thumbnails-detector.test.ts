/**
 * The DETECTOR half of the 2026-07-18 `MEDIA_CDN_URL` incident.
 *
 * 1,018 rows sat corrupt for a WEEK because nothing counted them. The
 * `thumbnail-dead-confirmation` cron (worker/index.ts, every 6h) already pages
 * over exactly these rows — every non-durable thumbnail on TrendVideo,
 * PublicCreatorVideo and TrendingFormatExampleVideo — so the cheapest possible
 * detector is one `new URL()` per already-loaded row plus a loud summary line.
 * Ceiling on time-to-detection drops from "a user notices" to 6 hours.
 *
 * These tests pin:
 *   - the counter (`Stats.malformedUrl`, `Summary.totalMalformedUrl`) actually
 *     counts unparseable stored values, per model;
 *   - a non-zero count is reported via `console.error` (not `log`) naming the
 *     probable cause, so it is greppable and alert-able;
 *   - a clean corpus produces ZERO noise — a detector that always fires is a
 *     detector nobody reads.
 *
 * Mocked prisma + mocked mirror only; never a live DB, network, or S3.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const mocks = vi.hoisted(() => ({
  prisma: {
    trendVideo: { findMany: vi.fn(), update: vi.fn() },
    publicCreatorVideo: { findMany: vi.fn(), update: vi.fn() },
    trendingFormatExampleVideo: { findMany: vi.fn(), update: vi.fn() },
  },
  mirrorThumbnailToStorage: vi.fn(),
  recordRecoveryAttempt: vi.fn(async () => undefined),
}));

vi.mock("@/lib/prisma", () => ({ prisma: mocks.prisma }));
vi.mock("@/lib/inspiration/thumbnail-dead-state", () => ({
  recordRecoveryAttempt: mocks.recordRecoveryAttempt,
}));
// Keep the REAL pure helpers (isPersistableMediaUrl, isDurableThumbnailUrl) —
// the detector's whole correctness is which values they reject — and stub
// only the network-touching mirror.
vi.mock("@/lib/inspiration/thumbnail-mirror", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/inspiration/thumbnail-mirror")>()),
  mirrorThumbnailToStorage: mocks.mirrorThumbnailToStorage,
}));

import { runBackfillMirrorThumbnails } from "@/scripts/backfill-mirror-thumbnails";

/** Exactly what the corrupted production rows contained. */
const CORRUPT = "[SENSITIVE]/inspiration/example-videos/abc123.jpg";
/** A normal, non-durable but well-formed platform url. */
const EXPIRING = "https://scontent.cdninstagram.com/expiring.jpg";

type Row = { id: string; thumbnailUrl: string | null; postUrl: string | null; platform: string };

/** `platform: "OTHER"` + `postUrl: null` ⇒ not healable ⇒ no recovery calls. */
function row(id: string, thumbnailUrl: string | null): Row {
  return { id, thumbnailUrl, postUrl: null, platform: "OTHER" };
}

/** One page then empty — the script pages with a keyset cursor until dry. */
function pageOnce(rows: Row[]) {
  let served = false;
  return vi.fn(async () => {
    if (served) return [];
    served = true;
    return rows;
  });
}

function creatorShape(rows: Row[]) {
  const inner = pageOnce(rows);
  return vi.fn(async (...args: unknown[]) => {
    const out = (await inner(...(args as []))) as Row[];
    return out.map((r) => ({
      id: r.id,
      thumbnailUrl: r.thumbnailUrl,
      postUrl: r.postUrl,
      creator: { platform: r.platform },
    }));
  });
}

describe("backfill-mirror-thumbnails — malformed-url detector", () => {
  let errorSpy: ReturnType<typeof vi.spyOn>;
  let logSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    vi.clearAllMocks();
    errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    // Every mirror attempt fails (non-durable, original url returned) so no
    // row is ever written back — the detector must not depend on repair.
    mocks.mirrorThumbnailToStorage.mockImplementation(async (_k: string, url: string | null) => ({
      url,
      durable: false,
      reason: "mirror-error" as const,
    }));
    mocks.prisma.trendVideo.findMany = pageOnce([]);
    mocks.prisma.publicCreatorVideo.findMany = creatorShape([]);
    mocks.prisma.trendingFormatExampleVideo.findMany = pageOnce([]);
    // The script chains `.then()` onto every update — the mock must be
    // thenable or a repair path throws instead of writing.
    for (const delegate of [
      mocks.prisma.trendVideo,
      mocks.prisma.publicCreatorVideo,
      mocks.prisma.trendingFormatExampleVideo,
    ]) {
      delegate.update = vi.fn(async () => ({}));
    }
  });

  afterEach(() => {
    errorSpy.mockRestore();
    logSpy.mockRestore();
  });

  it("counts rows whose stored thumbnailUrl does not parse, per model", async () => {
    mocks.prisma.trendVideo.findMany = pageOnce([
      row("t1", CORRUPT),
      row("t2", EXPIRING),
    ]);
    mocks.prisma.publicCreatorVideo.findMany = creatorShape([
      row("c1", CORRUPT),
      row("c2", CORRUPT),
      row("c3", EXPIRING),
    ]);
    mocks.prisma.trendingFormatExampleVideo.findMany = pageOnce([row("e1", EXPIRING)]);

    const summary = await runBackfillMirrorThumbnails();

    expect(summary.trend.malformedUrl).toBe(1);
    expect(summary.creator.malformedUrl).toBe(2);
    expect(summary.example.malformedUrl).toBe(0);
    expect(summary.totalMalformedUrl).toBe(3);
  });

  it("SHOUTS via console.error when the count is non-zero", async () => {
    mocks.prisma.publicCreatorVideo.findMany = creatorShape([row("c1", CORRUPT)]);

    await runBackfillMirrorThumbnails();

    const alerts = errorSpy.mock.calls
      .map((c: unknown[]) => String(c[0]))
      .filter((m: string) => m.includes("MALFORMED-URL ALERT"));
    expect(alerts).toHaveLength(1);
    // Must name the probable cause — a count with no lead is a count nobody
    // acts on, which is how a week went by.
    expect(alerts[0]).toContain("MEDIA_CDN_URL");
    expect(alerts[0]).toContain("PublicCreatorVideo=1");
  });

  it("is COMPLETELY SILENT on a clean corpus (no alert fatigue)", async () => {
    mocks.prisma.trendVideo.findMany = pageOnce([row("t1", EXPIRING)]);
    mocks.prisma.publicCreatorVideo.findMany = creatorShape([row("c1", EXPIRING)]);
    mocks.prisma.trendingFormatExampleVideo.findMany = pageOnce([row("e1", EXPIRING)]);

    const summary = await runBackfillMirrorThumbnails();

    expect(summary.totalMalformedUrl).toBe(0);
    expect(
      errorSpy.mock.calls.map((c: unknown[]) => String(c[0])).filter((m: string) => m.includes("MALFORMED")),
    ).toEqual([]);
  });

  it("does not miscount null thumbnails as malformed", async () => {
    // A null thumbnail is the ordinary "producer had none" case — counting it
    // would make the detector fire constantly and be tuned out.
    mocks.prisma.trendVideo.findMany = pageOnce([row("t1", null)]);

    const summary = await runBackfillMirrorThumbnails();

    expect(summary.totalMalformedUrl).toBe(0);
    expect(summary.trend.skippedNoThumbnail).toBe(1);
  });

  it("counts the row even though the sweep also repairs it", async () => {
    // The counter is read BEFORE any repair, so a sweep that successfully
    // heals a corrupt row still reports that the corruption HAPPENED — the
    // env var is still wrong and is still producing new bad rows.
    mocks.prisma.trendVideo.findMany = pageOnce([row("t1", CORRUPT)]);
    mocks.mirrorThumbnailToStorage.mockResolvedValue({
      url: "https://media.rippleugc.com/inspiration/example-videos/t1.jpg",
      durable: true,
    });

    const summary = await runBackfillMirrorThumbnails();

    expect(summary.trend.mirrored).toBe(1);
    expect(summary.totalMalformedUrl).toBe(1);
  });
});
