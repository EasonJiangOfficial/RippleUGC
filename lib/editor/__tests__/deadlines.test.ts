/**
 * lib/editor/deadlines.ts — the two editor clocks.
 *
 * The load-bearing test in this file is the NULL-SAFETY one. `WHERE col < now()`
 * excludes NULL rows for free (SQL three-valued logic), and so does the
 * inverse-looking `WHERE NOT (col > now())` — which means a sweep written that
 * way matches NOTHING AT ALL and fails silently forever. The shape assertion
 * below fails if the clause is ever rewritten in the broken form.
 */
import { describe, it, expect } from "vitest";
import {
  EDIT_CLAIM_WINDOW_MS,
  EDIT_DELIVERY_WINDOW_MS,
  deadlineNotificationBody,
  escalationDedupeKey,
  finishDeadlinePatch,
  handOffDeadlinePatch,
  overdueDeadlineWhere,
  overdueReason,
  revisionDeadlinePatch,
  startDeadlinePatch,
} from "@/lib/editor/deadlines";

const NOW = new Date("2026-08-21T12:00:00.000Z");
const HOUR = 60 * 60 * 1000;

describe("the windows", () => {
  it("are 24h each — V2's lib/editor/windows.ts values, verified 2026-08-21", () => {
    expect(EDIT_CLAIM_WINDOW_MS).toBe(24 * HOUR);
    expect(EDIT_DELIVERY_WINDOW_MS).toBe(24 * HOUR);
  });
});

describe("the patches — which clock each transition starts and stops", () => {
  it("HAND_OFF starts the CLAIM clock and nothing else", () => {
    expect(handOffDeadlinePatch(NOW)).toEqual({
      editClaimDueAt: new Date(NOW.getTime() + 24 * HOUR),
      editDeliveryDueAt: null,
      editDeadlineMissedAt: null,
    });
  });

  it("START swaps the claim clock for the DELIVERY clock and clears the marker", () => {
    expect(startDeadlinePatch(NOW)).toEqual({
      editClaimDueAt: null,
      editDeliveryDueAt: new Date(NOW.getTime() + 24 * HOUR),
      editDeadlineMissedAt: null,
    });
  });

  it("FINISH stops both clocks — nothing is owed once the cut is back", () => {
    expect(finishDeadlinePatch()).toEqual({
      editClaimDueAt: null,
      editDeliveryDueAt: null,
    });
  });

  it("REQUEST_REVISION gives the new round its OWN delivery clock, not the old one's", () => {
    const later = new Date(NOW.getTime() + 30 * HOUR);
    const patch = revisionDeadlinePatch(later);
    expect(patch.editDeliveryDueAt).toEqual(new Date(later.getTime() + 24 * HOUR));
    // A revision that inherited the previous round's due date would be born
    // overdue and escalate on the very next sweep tick.
    expect(patch.editDeliveryDueAt!.getTime()).toBeGreaterThan(NOW.getTime());
    expect(patch.editDeadlineMissedAt).toBeNull();
  });

  it("NO patch touches creativePhase, status or any video pointer", () => {
    const forbidden = ["creativePhase", "status", "videoId", "editedVideoId"];
    for (const patch of [
      handOffDeadlinePatch(NOW),
      startDeadlinePatch(NOW),
      finishDeadlinePatch(),
      revisionDeadlinePatch(NOW),
    ]) {
      for (const key of forbidden) {
        expect(Object.keys(patch)).not.toContain(key);
      }
    }
  });
});

describe("overdueDeadlineWhere — the NULL-safe sweep clause", () => {
  it("is built with `lt`, and carries no negation that would silently match nothing", () => {
    const where = overdueDeadlineWhere(NOW);
    expect(where).toEqual({
      editDeadlineMissedAt: null,
      OR: [{ editClaimDueAt: { lt: NOW } }, { editDeliveryDueAt: { lt: NOW } }],
    });
    // The broken form is `NOT (col > now())`, which is UNKNOWN for NULL exactly
    // like `col < now()` — so it excludes every NULL row too, and since every
    // pre-deadline row is NULL the sweep would match nothing at all. Neither
    // token may appear.
    const serialized = JSON.stringify(where);
    expect(serialized).not.toContain('"NOT"');
    expect(serialized).not.toContain('"not"');
    expect(serialized).not.toContain('"gt"');
    expect(serialized).not.toContain('"gte"');
  });

  it("only skips rows already escalated (the idempotency half)", () => {
    expect(overdueDeadlineWhere(NOW).editDeadlineMissedAt).toBeNull();
  });
});

describe("overdueReason — the in-memory mirror of that clause", () => {
  it("a row with NO clocks is never overdue (every pre-existing post)", () => {
    expect(overdueReason({}, NOW)).toBeNull();
    expect(
      overdueReason({ editClaimDueAt: null, editDeliveryDueAt: null }, NOW),
    ).toBeNull();
  });

  it("a clock in the future is not overdue", () => {
    expect(
      overdueReason({ editClaimDueAt: new Date(NOW.getTime() + HOUR) }, NOW),
    ).toBeNull();
    expect(
      overdueReason({ editDeliveryDueAt: new Date(NOW.getTime() + HOUR) }, NOW),
    ).toBeNull();
  });

  it("a clock exactly AT now is not yet overdue (strictly less than)", () => {
    expect(overdueReason({ editClaimDueAt: NOW }, NOW)).toBeNull();
  });

  it("names the blown clock", () => {
    expect(
      overdueReason({ editClaimDueAt: new Date(NOW.getTime() - 1) }, NOW),
    ).toBe("CLAIM_TIMEOUT");
    expect(
      overdueReason({ editDeliveryDueAt: new Date(NOW.getTime() - 1) }, NOW),
    ).toBe("DELIVERY_TIMEOUT");
  });

  it("claim wins a tie — it is the earlier stage", () => {
    expect(
      overdueReason(
        {
          editClaimDueAt: new Date(NOW.getTime() - HOUR),
          editDeliveryDueAt: new Date(NOW.getTime() - HOUR),
        },
        NOW,
      ),
    ).toBe("CLAIM_TIMEOUT");
  });
});

describe("escalationDedupeKey", () => {
  it("is per post AND per round, so a new round can escalate again", () => {
    expect(escalationDedupeKey("CLAIM_TIMEOUT", "post-1", 0)).toBe(
      "claim-timeout:post-1:0",
    );
    expect(escalationDedupeKey("DELIVERY_TIMEOUT", "post-1", 2)).toBe(
      "delivery-timeout:post-1:2",
    );
    expect(escalationDedupeKey("DELIVERY_TIMEOUT", "post-1", 1)).not.toBe(
      escalationDedupeKey("DELIVERY_TIMEOUT", "post-1", 2),
    );
  });
});

describe("creator copy", () => {
  it("says the clips are safe and uses no em dash", () => {
    for (const reason of ["CLAIM_TIMEOUT", "DELIVERY_TIMEOUT"] as const) {
      const body = deadlineNotificationBody(reason, "  Coffee routine  ");
      expect(body).toContain("Coffee routine");
      expect(body).toContain("nothing was published");
      expect(body).not.toContain("—");
    }
  });

  it("falls back to a generic label when the post has no title", () => {
    expect(deadlineNotificationBody("CLAIM_TIMEOUT", "   ")).toContain(
      "your video",
    );
  });
});
