/**
 * The three empty-chart causes must produce three DIFFERENT sentences.
 *
 * Regression for the defect this module exists to fix: "Earnings over time"
 * rendered "No earnings in this window" whether the creator had never posted,
 * had posted 120 times just outside the trailing 30 days, or had posted inside
 * them for no pay. One sentence for three situations reads as a broken feature,
 * and it cost the owner two rounds of bug-hunting on correct data.
 */
import { describe, it, expect } from "vitest";
import {
  chartEmptyCopy,
  fmtEmptyStateDate,
} from "@/lib/community/chart-empty-copy";

const SPAN = "last 30 days";

describe("chartEmptyCopy", () => {
  it("case 1 (never): nothing has ever been published", () => {
    const copy = chartEmptyCopy("earnings", {
      span: SPAN,
      lastPostedAt: null,
      postsInRange: 0,
    });
    expect(copy.cause).toBe("never");
    expect(copy.message).toBe("No earnings yet");
    // Points at publishing, NOT at the dates: the dates are not the reason.
    expect(copy.hint).toContain("publish your first post");
    expect(copy.hint).not.toContain(SPAN);
  });

  it("case 2 (outside): posts exist, the most recent is before the range", () => {
    const copy = chartEmptyCopy("earnings", {
      span: SPAN,
      lastPostedAt: "2026-07-12T09:30:00.000Z",
      postsInRange: 0,
    });
    expect(copy.cause).toBe("outside");
    // Names WHICH dates are empty...
    expect(copy.message).toBe("No earnings in the last 30 days");
    // ...says the data exists just outside them, with the real date...
    expect(copy.hint).toContain("12 Jul 2026");
    expect(copy.hint).toContain("outside this date range");
    // ...and offers the next move.
    expect(copy.hint).toContain("longer range");
  });

  it("case 3 (idle): posts inside the range, the value is genuinely zero", () => {
    const copy = chartEmptyCopy("earnings", {
      span: SPAN,
      lastPostedAt: "2026-08-21T09:30:00.000Z",
      postsInRange: 3,
    });
    expect(copy.cause).toBe("idle");
    expect(copy.message).toBe("These posts have not earned yet");
    // Points at the pay setup, not at the dates.
    expect(copy.hint).toContain("3 posts");
    expect(copy.hint).toContain("paid UGC deal rate");
    expect(copy.hint).toContain("and not the dates");
  });

  it("the three causes never share a sentence", () => {
    const messages = new Set(
      [
        { postsInRange: 0, lastPostedAt: null },
        {
              postsInRange: 0,
          lastPostedAt: "2026-07-12T00:00:00.000Z",
        },
        {
              postsInRange: 3,
          lastPostedAt: "2026-08-21T00:00:00.000Z",
        },
      ].map((input) =>
        JSON.stringify(chartEmptyCopy("earnings", { span: SPAN, ...input })),
      ),
    );
    expect(messages.size).toBe(3);
  });

  it("falls back honestly when the payload carries no all-time context", () => {
    const copy = chartEmptyCopy("views", { span: SPAN });
    expect(copy.cause).toBe("unknown");
    expect(copy.message).toBe("No views in the last 30 days");
    // No claim about posts it cannot see.
    expect(copy.hint).not.toMatch(/published/);
  });

  it("an unparseable last-post date degrades to the generic outside copy", () => {
    const copy = chartEmptyCopy("posts", {
      span: SPAN,
      lastPostedAt: "not-a-date",
      postsInRange: 0,
    });
    expect(copy.cause).toBe("outside");
    expect(copy.hint).toContain("outside this date range");
    expect(copy.hint).not.toContain("Invalid Date");
  });

  it("no user-facing copy uses an em dash", () => {
    const metrics = ["earnings", "views", "posts", "engagement"] as const;
    const inputs = [
      { postsInRange: 0, lastPostedAt: null },
      { postsInRange: 0, lastPostedAt: "2026-07-12T00:00:00.000Z" },
      { postsInRange: 2, lastPostedAt: "2026-08-01T00:00:00.000Z" },
      {},
    ];
    for (const metric of metrics) {
      for (const input of inputs) {
        const copy = chartEmptyCopy(metric, { span: SPAN, ...input });
        expect(`${copy.message} ${copy.hint}`).not.toContain("—");
      }
    }
  });
});

describe("fmtEmptyStateDate", () => {
  it("renders a date a creator reads without decoding", () => {
    expect(fmtEmptyStateDate("2026-07-12T23:59:00.000Z")).toBe("12 Jul 2026");
  });

  it("returns null for an unparseable instant rather than 'Invalid Date'", () => {
    expect(fmtEmptyStateDate("not-a-date")).toBeNull();
  });
});
