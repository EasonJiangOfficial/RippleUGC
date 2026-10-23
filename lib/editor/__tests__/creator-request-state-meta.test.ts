/**
 * The creator-facing state copy tells the truth about money (2026-10-23).
 *
 * Editing is included in Pro and Max, so most requests carry
 * `creditsCharged === 0`. A refund or "your credits stay on it" clause on such
 * a request describes a charge that never happened. The clause is rendered
 * only when credits actually moved.
 */
import { describe, expect, it } from "vitest";
import {
  CREATOR_REQUEST_STATE_META,
  LATE_CHOICE_COPY,
  creatorRequestLabel,
  lateChoiceCopy,
  lateChoiceIgnoredNote,
} from "@/lib/editor/creator-request-state-meta";
import type { CreatorRequestDto, CreatorRequestStateDto } from "@/components/editing/edit-request-dto";

const row = (state: CreatorRequestStateDto, creditsCharged: number) =>
  ({ state, creditsCharged, createdAt: "2026-08-08T09:00:00.000Z", deliveryDeadlineAt: null, deliveredAt: null }) as unknown as CreatorRequestDto;

describe("lateChoiceCopy", () => {
  it("charged: the original wording, credit clauses and all", () => {
    const c = lateChoiceCopy(4);
    expect(c).toBe(LATE_CHOICE_COPY);
    expect(c.repool.note).toContain("Your credits stay on it.");
    expect(c.refund.label).toBe("Cancel and refund");
    expect(c.refund.note).toContain("returns your credits");
  });

  it("uncharged: no credit or refund word anywhere", () => {
    const c = lateChoiceCopy(0);
    expect(c.repool.note).toBe("Puts the job back in the pool.");
    expect(c.refund.label).toBe("Cancel the job");
    expect(c.refund.note).toBe("Cancels the job.");
    // Values only: the object KEY `refund` names the button, not a promise.
    const sentences = [c.note, c.repool.label, c.repool.note, c.refund.label, c.refund.note, c.ifIgnored];
    expect(sentences.join(" ")).not.toMatch(/credit|refund/i);
  });
});

describe("lateChoiceIgnoredNote", () => {
  const due = new Date("2026-08-11T09:00:00.000Z");
  const now = new Date("2026-08-11T21:00:00.000Z");

  it("charged: cancels and refunds automatically", () => {
    expect(lateChoiceIgnoredNote(due, now, 4)).toBe(
      "If you do nothing, we cancel it and refund you automatically in 12 hours.",
    );
  });

  it("uncharged (the default): cancels, no refund", () => {
    expect(lateChoiceIgnoredNote(due, now)).toBe(
      "If you do nothing, we cancel it automatically in 12 hours.",
    );
    expect(lateChoiceIgnoredNote(null, now)).toBe(
      "If you do nothing, we cancel it automatically after another 24 hours.",
    );
  });
});

describe("state notes and labels", () => {
  it.each(["TIMED_OUT_UNCLAIMED", "TIMED_OUT_UNDELIVERED", "WITHDRAWN"] as const)(
    "%s: the credit clause appears only when credits were charged",
    (state) => {
      const meta = CREATOR_REQUEST_STATE_META[state];
      expect(meta.note(row(state, 0))).not.toMatch(/credit|balance/i);
      expect(meta.note(row(state, 4))).toContain("4 credits went back to your balance.");
    },
  );

  it("the timeout labels say Refunded only when something was refunded", () => {
    expect(creatorRequestLabel(row("TIMED_OUT_UNCLAIMED", 0))).toBe("Cancelled: nobody claimed it");
    expect(creatorRequestLabel(row("TIMED_OUT_UNCLAIMED", 4))).toBe("Refunded: nobody claimed it");
    expect(creatorRequestLabel(row("TIMED_OUT_UNDELIVERED", 0))).toBe("Cancelled: editor didn't deliver");
    expect(creatorRequestLabel(row("TIMED_OUT_UNDELIVERED", 4))).toBe("Refunded: editor didn't deliver");
    expect(creatorRequestLabel(row("WITHDRAWN", 0))).toBe("Withdrawn");
  });
});
