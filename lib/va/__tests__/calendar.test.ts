/**
 * lib/va/__tests__/calendar.test.ts — adversarial tests for the RFC 5545 feed
 * builder (Increment 7 / §4b).
 *
 * FOCUS:
 *  - TEXT escaping (backslash-first, ; , newline) — a comma/semicolon in a
 *    campaign or profile name must not corrupt the VEVENT.
 *  - 75-OCTET line folding with CRLF + leading space, UTF-8 boundary safe.
 *  - UTC basic-format timestamps.
 *  - buildWarmupIcs: per-POST grouping spans [min windowStart, max windowEnd]
 *    with a STABLE per-post UID; MONEY-FREE (no "$"); not-a-VA → null.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const mockResolve = vi.hoisted(() => vi.fn());
const mockEvents = vi.hoisted(() => vi.fn());

vi.mock("@/lib/va/auth", () => ({ resolveVaCreatorIds: mockResolve }));
vi.mock("@/lib/va/runsheet", () => ({
  getVaWarmupEvents: mockEvents,
  DEFAULT_CALENDAR_DAYS: 14,
}));

import {
  escapeIcsText,
  foldIcsLine,
  formatIcsUtc,
  buildWarmupIcs,
} from "@/lib/va/calendar";
import type { RunsheetRow } from "@/lib/va/runsheet";

beforeEach(() => {
  mockResolve.mockReset();
  mockEvents.mockReset();
});

function row(over: Partial<RunsheetRow>): RunsheetRow {
  return {
    taskId: "t-1",
    kind: "PRE",
    status: "PENDING",
    claimed: false,
    windowStart: "2026-07-08T18:50:00.000Z",
    windowEnd: "2026-07-08T18:55:00.000Z",
    postId: "post-1",
    scheduledAt: "2026-07-08T19:00:00.000Z",
    creator: { id: "c-1", name: "Jake" },
    campaign: { id: "camp-1", name: "Summer", color: "#fff", brandName: "NutriCo" },
    chromeProfileName: "Jake-NutriCo",
    vpnRegion: "US-East",
    platformHandles: [{ platform: "INSTAGRAM", handle: "jake.eats" }],
    tightSpacing: false,
    ...over,
  };
}

describe("escapeIcsText", () => {
  it("escapes backslash FIRST, then ; , and newlines", () => {
    expect(escapeIcsText("a\\b;c,d\ne")).toBe("a\\\\b\\;c\\,d\\ne");
  });
  it("normalizes CRLF and CR to a single \\n", () => {
    expect(escapeIcsText("x\r\ny\rz")).toBe("x\\ny\\nz");
  });
});

describe("foldIcsLine", () => {
  it("leaves a short line untouched", () => {
    expect(foldIcsLine("SUMMARY:hi")).toBe("SUMMARY:hi");
  });
  it("folds >75-octet lines with CRLF + leading space", () => {
    const line = "DESCRIPTION:" + "x".repeat(200);
    const folded = foldIcsLine(line);
    expect(folded).toContain("\r\n ");
    for (const seg of folded.split("\r\n")) {
      expect(Buffer.from(seg, "utf8").length).toBeLessThanOrEqual(75);
    }
  });
  it("never splits a multi-byte UTF-8 char across a fold", () => {
    const line = "SUMMARY:" + "é".repeat(80);
    const folded = foldIcsLine(line);
    // Re-joining the unfolded content must reproduce the original exactly.
    const rejoined = folded.replace(/\r\n /g, "");
    expect(rejoined).toBe(line);
  });
});

describe("formatIcsUtc", () => {
  it("emits basic UTC format YYYYMMDDTHHMMSSZ", () => {
    expect(formatIcsUtc("2026-07-08T18:50:03.000Z")).toBe("20260708T185003Z");
    expect(formatIcsUtc(new Date("2026-01-02T03:04:05.000Z"))).toBe(
      "20260102T030405Z",
    );
  });
});

describe("buildWarmupIcs", () => {
  it("returns null when the user is not a VA (→ route 404)", async () => {
    mockResolve.mockResolvedValue(null);
    expect(await buildWarmupIcs({ vaUserId: "nope" })).toBeNull();
    expect(mockEvents).not.toHaveBeenCalled();
  });

  it("groups PRE+POST of one post into ONE VEVENT spanning [PRE.start, POST.end]", async () => {
    mockResolve.mockResolvedValue({ brandId: "b1", creatorIds: ["c-1"] });
    mockEvents.mockResolvedValue([
      row({
        taskId: "pre",
        kind: "PRE",
        windowStart: "2026-07-08T18:50:00.000Z",
        windowEnd: "2026-07-08T18:55:00.000Z",
      }),
      row({
        taskId: "post",
        kind: "POST",
        windowStart: "2026-07-08T19:00:00.000Z",
        windowEnd: "2026-07-08T19:05:00.000Z",
      }),
    ]);

    const ics = await buildWarmupIcs({ vaUserId: "va-1" });
    expect(ics).not.toBeNull();
    const text = ics as string;
    // Unfold (RFC 5545 §3.1) + unescape TEXT so DESCRIPTION can be asserted
    // regardless of where the 75-octet fold + comma-escape land.
    const readable = text.replace(/\r\n /g, "").replace(/\\,/g, ",");

    // Exactly one event for the single post.
    expect(text.match(/BEGIN:VEVENT/g)).toHaveLength(1);
    // Stable per-POST UID (not per-task) so re-subscribe updates.
    expect(text).toContain("UID:post-1@rippleugc.com");
    // Spans the PRE start → POST end.
    expect(text).toContain("DTSTART:20260708T185000Z");
    expect(text).toContain("DTEND:20260708T190500Z");
    expect(text).toContain("SUMMARY:Warmup Jake-NutriCo");
    expect(readable).toContain("Open Chrome profile Jake-NutriCo");
    expect(readable).toContain("VPN US-East");
    expect(readable).toContain("IG @jake.eats");
  });

  it("is a valid VCALENDAR envelope with CRLF endings", async () => {
    mockResolve.mockResolvedValue({ brandId: "b1", creatorIds: ["c-1"] });
    mockEvents.mockResolvedValue([row({})]);
    const ics = (await buildWarmupIcs({ vaUserId: "va-1" })) as string;
    expect(ics.startsWith("BEGIN:VCALENDAR\r\n")).toBe(true);
    expect(ics.trimEnd().endsWith("END:VCALENDAR")).toBe(true);
    expect(ics).toContain("VERSION:2.0");
    expect(ics).toContain("PRODID:-//RippleUGC//VA Warmup//EN");
  });

  it("is MONEY-FREE — no $ anywhere in the feed", async () => {
    mockResolve.mockResolvedValue({ brandId: "b1", creatorIds: ["c-1"] });
    mockEvents.mockResolvedValue([row({})]);
    const ics = (await buildWarmupIcs({ vaUserId: "va-1" })) as string;
    expect(ics).not.toContain("$");
  });

  it("emits an empty (valid) calendar for a VA with zero warmups", async () => {
    mockResolve.mockResolvedValue({ brandId: "b1", creatorIds: [] });
    mockEvents.mockResolvedValue([]);
    const ics = (await buildWarmupIcs({ vaUserId: "va-1" })) as string;
    expect(ics).toContain("BEGIN:VCALENDAR");
    expect(ics).not.toContain("BEGIN:VEVENT");
  });
});
