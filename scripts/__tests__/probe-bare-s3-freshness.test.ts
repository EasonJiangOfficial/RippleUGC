/**
 * scripts/probe-bare-s3-freshness.ts — the pure decision logic.
 *
 * THE PROPERTY THAT MATTERS: the probe must not report "clean" as evidence
 * that a producer has been FIXED when all it actually observed was a producer
 * that was IDLE. A diagnosis on 2026-07-26 made exactly that error — it opened
 * its measurement window after the writes had already ceased, so the window
 * could not have seen a bare-bucket write either way, and "no new bare rows"
 * was read as "the producer is fixed". `verdictFor` encodes the distinction:
 * zero bare rows only earns `CLEAN-ACTIVE` when the column was ALSO written
 * recently; otherwise it is `CLEAN-IDLE`, which is explicitly inconclusive.
 *
 * Mocked prisma only (never a live DB). The module's `main()` is argv-guarded,
 * so importing it here runs nothing.
 */
import { describe, it, expect, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  prisma: {
    $queryRaw: vi.fn(),
    $queryRawUnsafe: vi.fn(),
    $disconnect: vi.fn(),
  },
}));

vi.mock("@/lib/prisma", () => ({ prisma: mocks.prisma }));

import {
  verdictFor,
  pickFreshnessColumns,
  extractEmbeddedUrls,
} from "@/scripts/probe-bare-s3-freshness";

const NOW = new Date("2026-07-26T12:00:00Z");
const RECENT_HOURS = 24;
const hoursAgo = (h: number) => new Date(NOW.getTime() - h * 3_600_000);

describe("verdictFor", () => {
  it("BLEEDING when bare rows exist and the newest is inside the window", () => {
    expect(
      verdictFor({
        bareCount: 945,
        totalRows: 13_000,
        newestBare: hoursAgo(4),
        newestAny: hoursAgo(0.1),
        now: NOW,
        recentHours: RECENT_HOURS,
      }),
    ).toBe("BLEEDING");
  });

  it("STALE-BARE when bare rows exist but all of them are old — a backlog, not a bleed", () => {
    expect(
      verdictFor({
        bareCount: 84,
        totalRows: 13_000,
        newestBare: hoursAgo(400),
        newestAny: hoursAgo(0.1),
        now: NOW,
        recentHours: RECENT_HOURS,
      }),
    ).toBe("STALE-BARE");
  });

  it("CLEAN-ACTIVE only when there are zero bare rows AND the column is demonstrably being written", () => {
    expect(
      verdictFor({
        bareCount: 0,
        totalRows: 13_000,
        newestBare: null,
        newestAny: hoursAgo(0.5),
        now: NOW,
        recentHours: RECENT_HOURS,
      }),
    ).toBe("CLEAN-ACTIVE");
  });

  it("CLEAN-IDLE — not CLEAN-ACTIVE — when zero bare rows coincides with no recent writes", () => {
    // THE regression this file exists for. An idle producer and a fixed
    // producer are indistinguishable from a count, so this case must never
    // read as evidence of a fix.
    expect(
      verdictFor({
        bareCount: 0,
        totalRows: 21,
        newestBare: null,
        newestAny: hoursAgo(480),
        now: NOW,
        recentHours: RECENT_HOURS,
      }),
    ).toBe("CLEAN-IDLE");
  });

  it("fails CLOSED: a table with bare rows but NO usable timestamp reads as BLEEDING, not STALE-BARE", () => {
    // We cannot date the rows, so we cannot claim the bleed stopped.
    expect(
      verdictFor({
        bareCount: 3,
        totalRows: 10,
        newestBare: null,
        newestAny: null,
        now: NOW,
        recentHours: RECENT_HOURS,
      }),
    ).toBe("BLEEDING");
  });

  it("fails CLOSED: zero bare rows with NO usable timestamp is CLEAN-IDLE, never CLEAN-ACTIVE", () => {
    expect(
      verdictFor({
        bareCount: 0,
        totalRows: 10,
        newestBare: null,
        newestAny: null,
        now: NOW,
        recentHours: RECENT_HOURS,
      }),
    ).toBe("CLEAN-IDLE");
  });

  it("EMPTY when the column holds no non-null values at all", () => {
    expect(
      verdictFor({
        bareCount: 0,
        totalRows: 0,
        newestBare: null,
        newestAny: null,
        now: NOW,
        recentHours: RECENT_HOURS,
      }),
    ).toBe("EMPTY");
  });

  it("a wider window can turn CLEAN-IDLE into CLEAN-ACTIVE — the window is the operator's knob, not a hidden constant", () => {
    const input = {
      bareCount: 0,
      totalRows: 100,
      newestBare: null,
      newestAny: hoursAgo(36),
      now: NOW,
    };
    expect(verdictFor({ ...input, recentHours: 24 })).toBe("CLEAN-IDLE");
    expect(verdictFor({ ...input, recentHours: 48 })).toBe("CLEAN-ACTIVE");
  });
});

describe("pickFreshnessColumns", () => {
  it("prefers updatedAt over createdAt — a row REWRITTEN to a bare URL is a bleed even if it is old", () => {
    expect(pickFreshnessColumns(["createdAt", "updatedAt", "deletedAt"])).toEqual([
      "updatedAt",
      "createdAt",
    ]);
  });

  it("falls back to createdAt when there is no updatedAt", () => {
    expect(pickFreshnessColumns(["createdAt", "sentAt"])).toEqual(["createdAt"]);
  });

  it("uses whatever timestamps exist when the table follows no convention", () => {
    expect(pickFreshnessColumns(["firstSeenAt", "lastSeenAt", "x"])).toEqual([
      "firstSeenAt",
      "lastSeenAt",
    ]);
  });

  it("returns nothing when the table has no timestamp column at all", () => {
    expect(pickFreshnessColumns([])).toEqual([]);
  });
});

describe("extractEmbeddedUrls", () => {
  it("finds a bare-bucket URL inside an HTML email body", () => {
    // The real shape: `scripts/audit-s3-url-shapes.ts` classifies this whole
    // value as `malformed` (it is not itself a URL) and therefore reports zero
    // bare rows — which is how 7 EmailOutbox + 592 PostLog rows hid behind one
    // reassuring word.
    const html =
      '<td><img src="https://bucket.s3.us-east-1.amazonaws.com/thumbs/a/b.jpg" width="72"/></td>';
    expect(extractEmbeddedUrls(html)).toEqual([
      "https://bucket.s3.us-east-1.amazonaws.com/thumbs/a/b.jpg",
    ]);
  });

  it("stops at the quote, not at the end of the document", () => {
    const html = '<img src="https://h/a.jpg"><img src="https://h/b.jpg">';
    expect(extractEmbeddedUrls(html)).toEqual(["https://h/a.jpg", "https://h/b.jpg"]);
  });

  it("finds a URL inside a log line terminated by whitespace or a paren", () => {
    expect(
      extractEmbeddedUrls("upload ok (https://bucket.s3.amazonaws.com/u/v.mp4) in 2s"),
    ).toEqual(["https://bucket.s3.amazonaws.com/u/v.mp4"]);
  });

  it("returns nothing for text with no URL", () => {
    expect(extractEmbeddedUrls("mentions amazonaws.com but has no url")).toEqual([]);
  });
});
