/**
 * Unit tests for lib/org/progress-log.ts — the shared validation + payload
 * helpers for the daily progress logger. Pure functions, no prisma/session
 * mocking needed.
 */
import { describe, it, expect } from "vitest";
import {
  parseOrgKindParam,
  parseLogBody,
  parseEntryDate,
  computeEditable,
  computeProgressLogFreshness,
  toEntryPayload,
  truncateBodyPreview,
  PROGRESS_LOG_BODY_MAX,
  PROGRESS_LOG_PREVIEW_MAX,
  PROGRESS_LOG_STALE_DAYS,
} from "@/lib/org/progress-log";

describe("parseOrgKindParam (re-exported from member-statuses)", () => {
  it("is the same function member-statuses exports", () => {
    expect(parseOrgKindParam(["brand"])).toEqual({
      orgKind: "BRAND",
      error: null,
    });
    expect(parseOrgKindParam(["community"])).toEqual({
      orgKind: "COMMUNITY",
      error: null,
    });
    expect(parseOrgKindParam([]).error).not.toBeNull();
  });
});

describe("parseLogBody", () => {
  it("rejects an empty string", () => {
    const r = parseLogBody("");
    expect(r.error).toBe("Entry can't be empty");
  });

  it("rejects a whitespace-only string", () => {
    const r = parseLogBody("   \n\t  ");
    expect(r.error).toBe("Entry can't be empty");
  });

  it("rejects a non-string value", () => {
    expect(parseLogBody(42).error).not.toBeNull();
    expect(parseLogBody(null).error).not.toBeNull();
    expect(parseLogBody(undefined).error).not.toBeNull();
  });

  it("trims surrounding whitespace", () => {
    const r = parseLogBody("  Posted 3 reels today  ");
    expect(r.body).toBe("Posted 3 reels today");
    expect(r.error).toBeNull();
  });

  it("accepts exactly PROGRESS_LOG_BODY_MAX characters", () => {
    const body = "x".repeat(PROGRESS_LOG_BODY_MAX);
    const r = parseLogBody(body);
    expect(r.error).toBeNull();
    expect(r.body).toBe(body);
  });

  it("rejects PROGRESS_LOG_BODY_MAX + 1 characters", () => {
    const body = "x".repeat(PROGRESS_LOG_BODY_MAX + 1);
    const r = parseLogBody(body);
    expect(r.error).toBe(
      `Entry must be at most ${PROGRESS_LOG_BODY_MAX} characters`,
    );
  });
});

describe("parseEntryDate", () => {
  const now = new Date("2026-07-22T15:30:00.000Z");

  it("defaults to today (UTC midnight) when undefined", () => {
    const r = parseEntryDate(undefined, now);
    expect(r.error).toBeNull();
    expect(r.entryDate!.toISOString()).toBe("2026-07-22T00:00:00.000Z");
  });

  it("defaults to today (UTC midnight) when null", () => {
    const r = parseEntryDate(null, now);
    expect(r.error).toBeNull();
    expect(r.entryDate!.toISOString()).toBe("2026-07-22T00:00:00.000Z");
  });

  it("accepts a valid past date string", () => {
    const r = parseEntryDate("2026-07-20", now);
    expect(r.error).toBeNull();
    expect(r.entryDate!.toISOString()).toBe("2026-07-20T00:00:00.000Z");
  });

  it("accepts today's date string", () => {
    const r = parseEntryDate("2026-07-22", now);
    expect(r.error).toBeNull();
    expect(r.entryDate!.toISOString()).toBe("2026-07-22T00:00:00.000Z");
  });

  it("rejects a future date", () => {
    const r = parseEntryDate("2026-07-23", now);
    expect(r.error).toBe("entryDate can't be in the future");
  });

  it("rejects a garbage string", () => {
    const r = parseEntryDate("not-a-date", now);
    expect(r.error).not.toBeNull();
  });

  it("rejects an out-of-range calendar date (e.g. Feb 30)", () => {
    const r = parseEntryDate("2026-02-30", now);
    expect(r.error).not.toBeNull();
  });

  it("rejects a non-string, non-nullish value", () => {
    const r = parseEntryDate(12345, now);
    expect(r.error).not.toBeNull();
  });

  it("is timezone-boundary safe: a late-evening US Pacific 'today' still maps to the UTC calendar day", () => {
    // 2026-07-22 23:00 UTC is already 2026-07-23 in some zones, but the
    // contract is explicitly UTC-midnight normalization — the caller always
    // passes a "YYYY-MM-DD" wall date, not a local Date object.
    const lateUtc = new Date("2026-07-22T23:59:00.000Z");
    const r = parseEntryDate("2026-07-22", lateUtc);
    expect(r.error).toBeNull();
    expect(r.entryDate!.toISOString()).toBe("2026-07-22T00:00:00.000Z");
  });
});

describe("computeEditable", () => {
  const today = new Date("2026-07-22T12:00:00.000Z");

  it("false when the viewer is not the author", () => {
    expect(
      computeEditable(
        {
          authorRole: "MEMBER",
          authorUserId: "creator-1",
          entryDate: new Date("2026-07-22T00:00:00.000Z"),
        },
        "someone-else",
        today,
      ),
    ).toBe(false);
  });

  it("LEADER-authored: editable by its author regardless of date", () => {
    expect(
      computeEditable(
        {
          authorRole: "LEADER",
          authorUserId: "leader-1",
          entryDate: new Date("2020-01-01T00:00:00.000Z"),
        },
        "leader-1",
        today,
      ),
    ).toBe(true);
  });

  it("MEMBER-authored: editable by its author when entryDate is today", () => {
    expect(
      computeEditable(
        {
          authorRole: "MEMBER",
          authorUserId: "creator-1",
          entryDate: new Date("2026-07-22T00:00:00.000Z"),
        },
        "creator-1",
        today,
      ),
    ).toBe(true);
  });

  it("MEMBER-authored: NOT editable by its author once entryDate is a prior day", () => {
    expect(
      computeEditable(
        {
          authorRole: "MEMBER",
          authorUserId: "creator-1",
          entryDate: new Date("2026-07-21T00:00:00.000Z"),
        },
        "creator-1",
        today,
      ),
    ).toBe(false);
  });
});

describe("toEntryPayload", () => {
  it("projects a row + computes editable for the viewer", () => {
    const row = {
      id: "e1",
      authorRole: "MEMBER" as const,
      authorUserId: "creator-1",
      entryDate: new Date("2026-07-22T00:00:00.000Z"),
      body: "Posted a reel",
      visibility: "SHARED" as const,
      createdAt: new Date("2026-07-22T09:00:00.000Z"),
      updatedAt: new Date("2026-07-22T09:00:00.000Z"),
    };
    const payload = toEntryPayload(
      row,
      "Alice",
      "creator-1",
      new Date("2026-07-22T12:00:00.000Z"),
    );
    expect(payload).toEqual({
      id: "e1",
      authorRole: "MEMBER",
      // Carried through so the LEADER timeline can badge a private entry.
      visibility: "SHARED",
      authorName: "Alice",
      entryDate: "2026-07-22T00:00:00.000Z",
      body: "Posted a reel",
      createdAt: "2026-07-22T09:00:00.000Z",
      updatedAt: "2026-07-22T09:00:00.000Z",
      editable: true,
    });
  });

  it("carries PRIVATE through to the payload verbatim", () => {
    const payload = toEntryPayload(
      {
        id: "e2",
        authorRole: "LEADER" as const,
        authorUserId: "leader-1",
        entryDate: new Date("2026-07-22T00:00:00.000Z"),
        body: "chase the missed call",
        visibility: "PRIVATE" as const,
        createdAt: new Date("2026-07-22T09:00:00.000Z"),
        updatedAt: new Date("2026-07-22T09:00:00.000Z"),
      },
      "Manager",
      "leader-1",
    );
    expect(payload.visibility).toBe("PRIVATE");
  });

  it("editable is false for a different viewer", () => {
    const row = {
      id: "e1",
      authorRole: "MEMBER" as const,
      authorUserId: "creator-1",
      entryDate: new Date("2026-07-22T00:00:00.000Z"),
      body: "Posted a reel",
      visibility: "SHARED" as const,
      createdAt: new Date("2026-07-22T09:00:00.000Z"),
      updatedAt: new Date("2026-07-22T09:00:00.000Z"),
    };
    const payload = toEntryPayload(
      row,
      null,
      "leader-1",
      new Date("2026-07-22T12:00:00.000Z"),
    );
    expect(payload.editable).toBe(false);
    expect(payload.authorName).toBeNull();
  });
});

describe("truncateBodyPreview", () => {
  it("returns the body unchanged when within the preview max", () => {
    expect(truncateBodyPreview("short body")).toBe("short body");
  });

  it("trims before measuring", () => {
    expect(truncateBodyPreview("  short body  ")).toBe("short body");
  });

  it("truncates with an ellipsis past PROGRESS_LOG_PREVIEW_MAX", () => {
    const body = "x".repeat(PROGRESS_LOG_PREVIEW_MAX + 20);
    const preview = truncateBodyPreview(body);
    expect(preview.endsWith("…")).toBe(true);
    expect(preview.length).toBeLessThanOrEqual(PROGRESS_LOG_PREVIEW_MAX + 1);
  });
});

describe("computeProgressLogFreshness", () => {
  const now = new Date("2026-07-22T15:00:00.000Z");

  it("never — no entry", () => {
    expect(computeProgressLogFreshness(null, now)).toEqual({ kind: "never" });
  });

  it("today — entryDate is today's UTC day", () => {
    expect(
      computeProgressLogFreshness("2026-07-22T09:00:00.000Z", now),
    ).toEqual({ kind: "today" });
  });

  it("recent — 1 day ago (below the stale threshold)", () => {
    expect(
      computeProgressLogFreshness("2026-07-21T09:00:00.000Z", now),
    ).toEqual({ kind: "recent", daysAgo: 1 });
  });

  it("recent — 2 days ago (still below PROGRESS_LOG_STALE_DAYS=3)", () => {
    expect(
      computeProgressLogFreshness("2026-07-20T09:00:00.000Z", now),
    ).toEqual({ kind: "recent", daysAgo: 2 });
  });

  it("stale — exactly PROGRESS_LOG_STALE_DAYS ago", () => {
    expect(PROGRESS_LOG_STALE_DAYS).toBe(3);
    expect(
      computeProgressLogFreshness("2026-07-19T09:00:00.000Z", now),
    ).toEqual({ kind: "stale", daysAgo: 3 });
  });

  it("stale — well past the threshold", () => {
    expect(
      computeProgressLogFreshness("2026-07-01T09:00:00.000Z", now),
    ).toEqual({ kind: "stale", daysAgo: 21 });
  });
});
