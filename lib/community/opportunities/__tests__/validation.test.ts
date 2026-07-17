/**
 * Deadline + schema validation (plan §2.7/§6, F11). Strict calendar/future
 * deadlines, strict enum query filters (kind=DROP → fail), externalLink at the
 * 2048 boundary, note/niche caps.
 *
 * Mutation-smoke anchors: weakening externalLink to bare z.string().url() or
 * dropping the (2048) arg, or relaxing the deadline round-trip, goes RED here.
 */
import { describe, it, expect } from "vitest";
import {
  deadlineDateToInstant,
  isStrictCalendarDate,
  isValidFutureDeadline,
} from "../deadline";
import {
  createOpportunitySchema,
  leaderListQuerySchema,
  applicationDecisionSchema,
} from "../schemas";

const NOW = new Date("2026-06-01T00:00:00.000Z");

describe("deadline validation", () => {
  it("maps a date to the inclusive UTC end-of-day instant", () => {
    expect(deadlineDateToInstant("2026-07-15").toISOString()).toBe(
      "2026-07-15T23:59:59.999Z",
    );
  });

  it("rejects calendar-invalid dates (Feb-31, month 13) and bad formats", () => {
    expect(isStrictCalendarDate("2026-02-31")).toBe(false); // normalizes to Mar
    expect(isStrictCalendarDate("2026-13-01")).toBe(false);
    expect(isStrictCalendarDate("2026-1-1")).toBe(false);
    expect(isStrictCalendarDate("2026/01/01")).toBe(false);
    expect(isStrictCalendarDate("2026-02-28")).toBe(true);
    expect(isStrictCalendarDate("2028-02-29")).toBe(true); // real leap day
    expect(isStrictCalendarDate("2026-02-29")).toBe(false); // not a leap year
  });

  it("future check: 1ms-before/at/after the end-of-day instant", () => {
    // Deadline instant for 2026-06-01 is 23:59:59.999Z — after NOW (00:00) → valid.
    expect(isValidFutureDeadline("2026-06-01", NOW)).toBe(true);
    // A past date → invalid.
    expect(isValidFutureDeadline("2026-05-31", NOW)).toBe(false);
    // Exactly at the instant → not strictly future.
    const atInstant = new Date("2026-06-01T23:59:59.999Z");
    expect(isValidFutureDeadline("2026-06-01", atInstant)).toBe(false);
  });
});

describe("createOpportunitySchema", () => {
  it("accepts a full valid body", () => {
    const r = createOpportunitySchema.safeParse({
      title: "UGC gig",
      niches: ["Beauty", "beauty", " Fitness "],
      slots: 3,
      externalLink: "https://example.com/brief",
      kind: "OPPORTUNITY",
    });
    expect(r.success).toBe(true);
  });

  it("rejects a missing/empty title", () => {
    expect(createOpportunitySchema.safeParse({ title: "" }).success).toBe(false);
    expect(createOpportunitySchema.safeParse({}).success).toBe(false);
  });

  it("rejects >10 niches and a >40-char niche", () => {
    const eleven = Array.from({ length: 11 }, (_, i) => `n${i}`);
    expect(
      createOpportunitySchema.safeParse({ title: "x", niches: eleven }).success,
    ).toBe(false);
    expect(
      createOpportunitySchema.safeParse({ title: "x", niches: ["a".repeat(41)] })
        .success,
    ).toBe(false);
  });

  it("rejects a bad enum kind (kind=DROP)", () => {
    expect(
      createOpportunitySchema.safeParse({ title: "x", kind: "DROP" }).success,
    ).toBe(false);
  });

  it("rejects slots outside 1..1000", () => {
    expect(createOpportunitySchema.safeParse({ title: "x", slots: 0 }).success).toBe(false);
    expect(createOpportunitySchema.safeParse({ title: "x", slots: 1001 }).success).toBe(false);
  });

  it("externalLink: 2048 ok, 2049 rejected, non-http rejected", () => {
    const base = "https://x.com/";
    const ok = base + "a".repeat(2048 - base.length);
    const tooLong = base + "a".repeat(2049 - base.length);
    expect(createOpportunitySchema.safeParse({ title: "x", externalLink: ok }).success).toBe(true);
    expect(createOpportunitySchema.safeParse({ title: "x", externalLink: tooLong }).success).toBe(false);
    expect(
      createOpportunitySchema.safeParse({
        title: "x",
        externalLink: "javascript:alert(1)",
      }).success,
    ).toBe(false);
  });
});

describe("query + decision schemas (strict enums)", () => {
  it("leader list: kind=DROP / status=BOGUS → invalid", () => {
    expect(leaderListQuerySchema.safeParse({ kind: "DROP" }).success).toBe(false);
    expect(leaderListQuerySchema.safeParse({ status: "BOGUS" }).success).toBe(false);
    expect(leaderListQuerySchema.safeParse({ status: "OPEN" }).success).toBe(true);
  });

  it("decision schema only accepts ACCEPTED/DECLINED (PENDING rejected)", () => {
    expect(applicationDecisionSchema.safeParse({ status: "ACCEPTED" }).success).toBe(true);
    expect(applicationDecisionSchema.safeParse({ status: "DECLINED" }).success).toBe(true);
    expect(applicationDecisionSchema.safeParse({ status: "PENDING" }).success).toBe(false);
  });
});
