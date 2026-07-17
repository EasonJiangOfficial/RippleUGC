/**
 * §8 opportunity state-machine — every allowed + forbidden transition, reopen
 * rules, slots-below-accepted auto-close, combined {slots,status}. Pure: no DB.
 *
 * Mutation-smoke anchors: inverting the "invalid → 409" default, or the
 * slots-full reopen guard, or the FULL auto-close, makes cases here go RED.
 */
import { describe, it, expect } from "vitest";
import {
  evaluateOpportunityPatch,
  type OpportunityCurrentState,
} from "../state-machine";
import type { PatchOpportunityInput } from "../schemas";

const NOW = new Date("2026-06-01T12:00:00.000Z");
const MOD = "leader-1";

function state(over: Partial<OpportunityCurrentState>): OpportunityCurrentState {
  return {
    status: "OPEN",
    deadline: null,
    slots: null,
    closeReason: null,
    openedAt: new Date("2026-05-01T00:00:00.000Z"),
    ...over,
  };
}

function evalPatch(
  cur: OpportunityCurrentState,
  patch: PatchOpportunityInput,
  accepted = 0,
) {
  return evaluateOpportunityPatch(cur, patch, accepted, MOD, NOW);
}

describe("evaluateOpportunityPatch — allowed transitions", () => {
  it("PENDING→OPEN approve stamps openedAt + moderatedAt/By + fans out first time", () => {
    const r = evalPatch(state({ status: "PENDING", openedAt: null }), {
      status: "OPEN",
    });
    expect(r.kind).toBe("ok");
    if (r.kind !== "ok") return;
    expect(r.data.status).toBe("OPEN");
    expect(r.data.openedAt).toEqual(NOW);
    expect(r.data.moderatedAt).toEqual(NOW);
    expect(r.data.moderatedByUserId).toBe(MOD);
    expect(r.fanOut).toBe(true);
  });

  it("PENDING→REJECTED reject stamps moderation, no fan-out", () => {
    const r = evalPatch(state({ status: "PENDING", openedAt: null }), {
      status: "REJECTED",
    });
    expect(r.kind).toBe("ok");
    if (r.kind !== "ok") return;
    expect(r.data.status).toBe("REJECTED");
    expect(r.data.moderatedByUserId).toBe(MOD);
    expect(r.fanOut).toBe(false);
  });

  it("REJECTED→OPEN re-approve fans out only if never opened before", () => {
    const never = evalPatch(state({ status: "REJECTED", openedAt: null }), {
      status: "OPEN",
    });
    expect(never.kind === "ok" && never.fanOut).toBe(true);
    const already = evalPatch(
      state({ status: "REJECTED", openedAt: new Date("2026-01-01") }),
      { status: "OPEN" },
    );
    expect(already.kind === "ok" && already.fanOut).toBe(false);
  });

  it("OPEN→CLOSED manual close sets closeReason=MANUAL + closedAt", () => {
    const r = evalPatch(state({ status: "OPEN" }), { status: "CLOSED" });
    expect(r.kind).toBe("ok");
    if (r.kind !== "ok") return;
    expect(r.data.status).toBe("CLOSED");
    expect(r.data.closeReason).toBe("MANUAL");
    expect(r.data.closedAt).toEqual(NOW);
  });

  it("CLOSED→OPEN reopen (explicit) clears closeReason/closedAt, keeps openedAt, no re-fanout", () => {
    const r = evalPatch(
      state({ status: "CLOSED", closeReason: "MANUAL", slots: 3 }),
      { status: "OPEN" },
      1,
    );
    expect(r.kind).toBe("ok");
    if (r.kind !== "ok") return;
    expect(r.data.status).toBe("OPEN");
    expect(r.data.closeReason).toBeNull();
    expect(r.data.closedAt).toBeNull();
    expect(r.data.openedAt).toBeUndefined(); // preserved, not overwritten
    expect(r.fanOut).toBe(false);
  });
});

describe("evaluateOpportunityPatch — forbidden transitions → 409", () => {
  const forbidden: Array<[string, string]> = [
    ["OPEN", "PENDING"],
    ["OPEN", "REJECTED"],
    ["CLOSED", "PENDING"],
    ["CLOSED", "REJECTED"],
    ["REJECTED", "PENDING"],
    ["REJECTED", "CLOSED"],
    ["PENDING", "CLOSED"],
  ];
  it.each(forbidden)("%s→%s is invalid_transition (409)", (from, to) => {
    const r = evalPatch(state({ status: from }), {
      status: to as PatchOpportunityInput["status"],
    });
    expect(r.kind).toBe("error");
    if (r.kind !== "error") return;
    expect(r.status).toBe(409);
    expect(r.code).toBe("invalid_transition");
  });
});

describe("evaluateOpportunityPatch — slots + reopen guards", () => {
  it("reopen a CLOSED row with no room → 409 slots_full", () => {
    const r = evalPatch(state({ status: "CLOSED", slots: 2 }), { status: "OPEN" }, 2);
    expect(r.kind).toBe("error");
    if (r.kind !== "error") return;
    expect(r.code).toBe("slots_full");
  });

  it("combined {slots,status:OPEN} on CLOSED evaluates the NEW slots (bump then reopen)", () => {
    // acceptedCount=2, old slots=2 (full), bump to 5 then reopen → allowed.
    const r = evalPatch(state({ status: "CLOSED", slots: 2 }), { status: "OPEN", slots: 5 }, 2);
    expect(r.kind).toBe("ok");
    if (r.kind !== "ok") return;
    expect(r.data.status).toBe("OPEN");
    expect(r.data.slots).toBe(5);
  });

  it("slots-only edit dropping an OPEN row to/below accepted → CLOSED/FULL", () => {
    const r = evalPatch(state({ status: "OPEN", slots: 5 }), { slots: 2 }, 3);
    expect(r.kind).toBe("ok");
    if (r.kind !== "ok") return;
    expect(r.data.status).toBe("CLOSED");
    expect(r.data.closeReason).toBe("FULL");
    expect(r.fanOut).toBe(false);
  });

  it("slots bump on a CLOSED row never reopens it", () => {
    const r = evalPatch(state({ status: "CLOSED", slots: 2 }), { slots: 9 }, 2);
    expect(r.kind).toBe("ok");
    if (r.kind !== "ok") return;
    expect(r.data.status).toBeUndefined(); // stays CLOSED
    expect(r.data.slots).toBe(9);
  });

  it("slots edit that keeps room on an OPEN row stays OPEN", () => {
    const r = evalPatch(state({ status: "OPEN", slots: 5 }), { slots: 4 }, 2);
    expect(r.kind).toBe("ok");
    if (r.kind !== "ok") return;
    expect(r.data.status).toBeUndefined();
    expect(r.data.slots).toBe(4);
  });
});

describe("T7: deadline-on-open (CJ-5 / codex CX-7)", () => {
  // NOW = 2026-06-01T12:00:00Z. An already-past stored deadline.
  const PAST = new Date("2026-05-01T00:00:00.000Z");
  const FUTURE_STR = "2026-12-31"; // combined-patch future deadline (schema-valid)

  it.each(["PENDING", "REJECTED", "CLOSED"])(
    "%s → OPEN with an expired stored deadline (no new deadline) → 409 deadline_passed, no fan-out",
    (from) => {
      const r = evalPatch(
        state({ status: from, deadline: PAST, openedAt: from === "CLOSED" ? new Date("2026-01-01") : null }),
        { status: "OPEN" },
      );
      expect(r.kind).toBe("error");
      if (r.kind !== "error") return;
      expect(r.status).toBe(409);
      expect(r.code).toBe("deadline_passed");
    },
  );

  it("combined {deadline: future, status: OPEN} un-expires and succeeds (PENDING→OPEN, fan-out first time)", () => {
    const r = evalPatch(
      state({ status: "PENDING", deadline: PAST, openedAt: null }),
      { status: "OPEN", deadline: FUTURE_STR },
    );
    expect(r.kind).toBe("ok");
    if (r.kind !== "ok") return;
    expect(r.data.status).toBe("OPEN");
    expect(r.fanOut).toBe(true);
  });

  it("CLOSED→OPEN reopen with a supplied FUTURE deadline succeeds (never opened-before dedupe still holds)", () => {
    const r = evalPatch(
      state({ status: "CLOSED", deadline: PAST, closeReason: "MANUAL", slots: 3, openedAt: new Date("2026-01-01") }),
      { status: "OPEN", deadline: FUTURE_STR },
      1,
    );
    expect(r.kind).toBe("ok");
    if (r.kind !== "ok") return;
    expect(r.data.status).toBe("OPEN");
    expect(r.fanOut).toBe(false); // openedAt preserved → no re-fanout
  });

  it("a NULL deadline never blocks a transition to OPEN (unchanged behavior)", () => {
    const r = evalPatch(state({ status: "PENDING", deadline: null, openedAt: null }), { status: "OPEN" });
    expect(r.kind).toBe("ok");
  });

  it("a still-FUTURE stored deadline does not block reopen", () => {
    const r = evalPatch(
      state({ status: "CLOSED", deadline: new Date("2026-09-01T00:00:00.000Z"), slots: 5, openedAt: new Date("2026-01-01") }),
      { status: "OPEN" },
      1,
    );
    expect(r.kind).toBe("ok");
  });
});

describe("evaluateOpportunityPatch — no-op", () => {
  it("same-state OPEN→OPEN with no other change is an empty lifecycle write, no fan-out", () => {
    const r = evalPatch(state({ status: "OPEN" }), { status: "OPEN" });
    expect(r.kind).toBe("ok");
    if (r.kind !== "ok") return;
    expect(Object.keys(r.data)).toHaveLength(0);
    expect(r.fanOut).toBe(false);
  });
});
