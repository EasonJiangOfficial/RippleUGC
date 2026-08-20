import { describe, it, expect } from "vitest";
import {
  elapsedLabel,
  inFlightStatus,
  rowLabel,
} from "@/components/creator-editing/editing-queue-format";

const NOW = Date.parse("2026-08-19T12:00:00Z");
const ago = (ms: number) => new Date(NOW - ms).toISOString();

describe("elapsedLabel", () => {
  it("is coarse and singular-aware", () => {
    expect(elapsedLabel(ago(30_000), NOW)).toBe("just now");
    expect(elapsedLabel(ago(60_000), NOW)).toBe("1 minute ago");
    expect(elapsedLabel(ago(5 * 60_000), NOW)).toBe("5 minutes ago");
    expect(elapsedLabel(ago(3_600_000), NOW)).toBe("1 hour ago");
    expect(elapsedLabel(ago(3 * 86_400_000), NOW)).toBe("3 days ago");
  });

  it("returns null rather than NaN for a missing or broken timestamp", () => {
    expect(elapsedLabel(null, NOW)).toBeNull();
    expect(elapsedLabel("not a date", NOW)).toBeNull();
  });
});

describe("rowLabel", () => {
  it("falls back when a post has no description", () => {
    expect(rowLabel({ description: "   " })).toBe("Untitled post");
  });
  it("truncates instead of blowing out the block", () => {
    expect(rowLabel({ description: "x".repeat(200) })).toHaveLength(90);
  });
});

describe("inFlightStatus", () => {
  it("separates started from not yet opened", () => {
    expect(
      inFlightStatus({ editorState: "NOT_STARTED", editStartedAt: null }, NOW),
    ).toBe("Waiting for your editor to start");
    expect(
      inFlightStatus(
        { editorState: "IN_PROGRESS", editStartedAt: ago(2 * 3_600_000) },
        NOW,
      ),
    ).toBe("Editing started 2 hours ago");
  });
});

describe("copy", () => {
  it("uses no em dashes", () => {
    const strings = [
      elapsedLabel(ago(60_000), NOW),
      rowLabel({ description: "" }),
      inFlightStatus({ editorState: "NOT_STARTED", editStartedAt: null }, NOW),
    ].join(" ");
    expect(strings).not.toContain("—");
  });
});
