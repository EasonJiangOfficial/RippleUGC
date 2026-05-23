/**
 * Unit tests for lib/posts/status-transitions.ts.
 *
 * Covers the full 8×8 transition matrix for the "user" actor (the
 * Planner-driven flow that the API uses), spot-checks the "worker" and
 * "system" actors, and verifies the helper functions
 * (`validTransitionsFor`, `explainBlockedTransition`).
 */
import { describe, it, expect } from "vitest";
import { PostStatus as PrismaPostStatus } from "@prisma/client";
import {
  POST_STATUSES,
  isValidStatusTransition,
  validTransitionsFor,
  explainBlockedTransition,
  type PostStatus,
} from "../status-transitions";

// ─── User matrix expectations ────────────────────────────────────────────────
//
// Mirrors USER_TRANSITIONS in status-transitions.ts. Kept here as a literal
// constant so the test acts as a regression net — a code change in the helper
// that drops or adds an edge will surface as a test failure here.
//
// PENDING_APPROVAL is intentionally narrowed to ["CANCELLED"] only — the
// approval / rejection moves own atomic-claim + side-effect endpoints
// (/approve, /reject) which the generic PATCH route cannot replicate.
// Allowing PENDING_APPROVAL → SCHEDULED through PATCH would leave the post
// in SCHEDULED with no publish job. See the consolidated codex review on
// status-transitions.ts.
const USER_ALLOWED: Record<PostStatus, PostStatus[]> = {
  PENDING_APPROVAL: ["CANCELLED"],
  SCHEDULED: ["PENDING_APPROVAL", "CANCELLED"],
  PUBLISHING: [],
  PUBLISHED: [],
  PARTIALLY_PUBLISHED: [],
  FAILED: ["SCHEDULED", "CANCELLED"],
  CANCELLED: [],
  REJECTED: ["SCHEDULED", "PENDING_APPROVAL"],
};

// ─── Worker matrix expectations ──────────────────────────────────────────────
//
// Workers see USER_ALLOWED ∪ WORKER_EXTRA. The full union below is the
// regression net for the worker actor. Any drift in
// WORKER_EXTRA_TRANSITIONS surfaces here.
//
// PENDING_APPROVAL keeps SCHEDULED for workers because WORKER_EXTRA covers
// the auto-approve flow (brand-auto-approve flag). REJECTED is excluded
// from worker too — /reject owns that path.
const WORKER_ALLOWED: Record<PostStatus, PostStatus[]> = {
  PENDING_APPROVAL: ["SCHEDULED", "CANCELLED"],
  SCHEDULED: ["PENDING_APPROVAL", "CANCELLED", "PUBLISHING", "FAILED"],
  PUBLISHING: ["PUBLISHED", "PARTIALLY_PUBLISHED", "FAILED", "CANCELLED"],
  PUBLISHED: [], // terminal even for worker
  PARTIALLY_PUBLISHED: ["PUBLISHED", "FAILED"],
  FAILED: ["SCHEDULED", "CANCELLED"], // user + worker re-enqueue (SCHEDULED) — already in user
  CANCELLED: [], // terminal
  REJECTED: ["SCHEDULED", "PENDING_APPROVAL"], // user only
};

describe("status-transitions — POST_STATUSES enum", () => {
  it("has all 8 expected statuses, matching prisma/schema.prisma", () => {
    expect([...POST_STATUSES].sort()).toEqual(
      [
        "CANCELLED",
        "FAILED",
        "PARTIALLY_PUBLISHED",
        "PENDING_APPROVAL",
        "PUBLISHED",
        "PUBLISHING",
        "REJECTED",
        "SCHEDULED",
      ].sort(),
    );
  });

  it("has exactly 8 distinct statuses", () => {
    expect(new Set(POST_STATUSES).size).toBe(POST_STATUSES.length);
    expect(POST_STATUSES.length).toBe(8);
  });

  it("matches the Prisma-generated PostStatus enum (drift guard)", () => {
    // Compare against the runtime enum object from @prisma/client. If
    // schema.prisma ever adds/removes/renames a status, this test fails
    // loudly and forces us to update USER_TRANSITIONS /
    // WORKER_EXTRA_TRANSITIONS together with the matrix.
    const prismaValues = Object.values(PrismaPostStatus).sort();
    expect([...POST_STATUSES].sort()).toEqual(prismaValues);
  });
});

describe("isValidStatusTransition — user actor (8×8 matrix)", () => {
  for (const from of POST_STATUSES) {
    for (const to of POST_STATUSES) {
      const expectedAllowed =
        from !== to && USER_ALLOWED[from].includes(to);
      it(`${from} → ${to} is ${expectedAllowed ? "ALLOWED" : "BLOCKED"} for user`, () => {
        expect(isValidStatusTransition(from, to, "user")).toBe(expectedAllowed);
      });
    }
  }
});

describe("isValidStatusTransition — no-op (from === to)", () => {
  for (const status of POST_STATUSES) {
    it(`${status} → ${status} is blocked (no-op)`, () => {
      expect(isValidStatusTransition(status, status, "user")).toBe(false);
      expect(isValidStatusTransition(status, status, "worker")).toBe(false);
      expect(isValidStatusTransition(status, status, "system")).toBe(false);
    });
  }
});

describe("isValidStatusTransition — worker actor", () => {
  it("worker can SCHEDULED → PUBLISHING (publish job picked up)", () => {
    expect(isValidStatusTransition("SCHEDULED", "PUBLISHING", "worker")).toBe(
      true,
    );
  });

  it("user cannot SCHEDULED → PUBLISHING (worker-only)", () => {
    expect(isValidStatusTransition("SCHEDULED", "PUBLISHING", "user")).toBe(
      false,
    );
  });

  it("worker can PUBLISHING → PUBLISHED", () => {
    expect(isValidStatusTransition("PUBLISHING", "PUBLISHED", "worker")).toBe(
      true,
    );
  });

  it("worker can PUBLISHING → PARTIALLY_PUBLISHED", () => {
    expect(
      isValidStatusTransition("PUBLISHING", "PARTIALLY_PUBLISHED", "worker"),
    ).toBe(true);
  });

  it("worker can PUBLISHING → FAILED", () => {
    expect(isValidStatusTransition("PUBLISHING", "FAILED", "worker")).toBe(
      true,
    );
  });

  it("worker can PUBLISHING → CANCELLED (campaign delete mid-publish)", () => {
    expect(isValidStatusTransition("PUBLISHING", "CANCELLED", "worker")).toBe(
      true,
    );
  });

  it("worker can PARTIALLY_PUBLISHED → PUBLISHED (retry-target success)", () => {
    expect(
      isValidStatusTransition("PARTIALLY_PUBLISHED", "PUBLISHED", "worker"),
    ).toBe(true);
  });

  it("user cannot move PARTIALLY_PUBLISHED at all", () => {
    for (const to of POST_STATUSES) {
      if (to === "PARTIALLY_PUBLISHED") continue;
      expect(
        isValidStatusTransition("PARTIALLY_PUBLISHED", to, "user"),
        `user shouldn't be able to PARTIALLY_PUBLISHED → ${to}`,
      ).toBe(false);
    }
  });

  it("worker cannot move PUBLISHED (terminal even for worker)", () => {
    for (const to of POST_STATUSES) {
      if (to === "PUBLISHED") continue;
      expect(
        isValidStatusTransition("PUBLISHED", to, "worker"),
        `worker shouldn't be able to PUBLISHED → ${to}`,
      ).toBe(false);
    }
  });

  it("worker cannot move CANCELLED (terminal)", () => {
    for (const to of POST_STATUSES) {
      if (to === "CANCELLED") continue;
      expect(
        isValidStatusTransition("CANCELLED", to, "worker"),
        `worker shouldn't be able to CANCELLED → ${to}`,
      ).toBe(false);
    }
  });

  it("worker inherits user transitions (PENDING_APPROVAL → CANCELLED still allowed)", () => {
    expect(
      isValidStatusTransition("PENDING_APPROVAL", "CANCELLED", "worker"),
    ).toBe(true);
  });
});

describe("isValidStatusTransition — worker actor (8×8 matrix)", () => {
  for (const from of POST_STATUSES) {
    for (const to of POST_STATUSES) {
      const expectedAllowed =
        from !== to && WORKER_ALLOWED[from].includes(to);
      it(`${from} → ${to} is ${expectedAllowed ? "ALLOWED" : "BLOCKED"} for worker`, () => {
        expect(isValidStatusTransition(from, to, "worker")).toBe(
          expectedAllowed,
        );
      });
    }
  }
});

describe("isValidStatusTransition — unknown actor (defensive)", () => {
  it("returns false for an unknown actor", () => {
    // Cast through unknown to simulate a runtime-injected actor (e.g. a
    // future caller widens the union but forgets to handle it).
    const badActor = "admin" as unknown as "user";
    expect(isValidStatusTransition("SCHEDULED", "CANCELLED", badActor)).toBe(
      false,
    );
    // Even a transition that would be valid under any known actor must be
    // rejected when the actor is unrecognized.
    expect(isValidStatusTransition("SCHEDULED", "PENDING_APPROVAL", badActor)).toBe(
      false,
    );
  });
});

describe("isValidStatusTransition — system actor", () => {
  it("system can do any A → B where A !== B", () => {
    for (const from of POST_STATUSES) {
      for (const to of POST_STATUSES) {
        const expected = from !== to;
        expect(
          isValidStatusTransition(from, to, "system"),
          `system should ${expected ? "allow" : "block"} ${from} → ${to}`,
        ).toBe(expected);
      }
    }
  });

  it("system still blocks A → A no-op", () => {
    expect(isValidStatusTransition("PUBLISHED", "PUBLISHED", "system")).toBe(
      false,
    );
  });
});

describe("isValidStatusTransition — defensive checks", () => {
  it("rejects an unknown from status", () => {
    expect(
      isValidStatusTransition(
        "DRAFT" as unknown as PostStatus,
        "SCHEDULED",
        "user",
      ),
    ).toBe(false);
  });

  it("rejects an unknown to status", () => {
    expect(
      isValidStatusTransition(
        "SCHEDULED",
        "DRAFT" as unknown as PostStatus,
        "user",
      ),
    ).toBe(false);
  });

  it("defaults actor to 'user' when omitted", () => {
    // SCHEDULED → PUBLISHING is worker-only — must reject under default.
    expect(isValidStatusTransition("SCHEDULED", "PUBLISHING")).toBe(false);
    // SCHEDULED → CANCELLED is allowed for user.
    expect(isValidStatusTransition("SCHEDULED", "CANCELLED")).toBe(true);
  });
});

describe("validTransitionsFor", () => {
  it("user from SCHEDULED → [PENDING_APPROVAL, CANCELLED]", () => {
    const moves = validTransitionsFor("SCHEDULED", "user");
    expect([...moves].sort()).toEqual(["CANCELLED", "PENDING_APPROVAL"]);
  });

  it("user from PUBLISHING → [] (terminal for user)", () => {
    expect(validTransitionsFor("PUBLISHING", "user")).toEqual([]);
  });

  it("worker from PUBLISHING includes PUBLISHED / FAILED / PARTIALLY_PUBLISHED / CANCELLED", () => {
    const moves = validTransitionsFor("PUBLISHING", "worker");
    expect([...moves].sort()).toEqual([
      "CANCELLED",
      "FAILED",
      "PARTIALLY_PUBLISHED",
      "PUBLISHED",
    ]);
  });

  it("worker from SCHEDULED merges user + worker moves with no duplicates", () => {
    const moves = validTransitionsFor("SCHEDULED", "worker");
    // user: PENDING_APPROVAL, CANCELLED. worker extra: PUBLISHING, FAILED.
    expect([...moves].sort()).toEqual([
      "CANCELLED",
      "FAILED",
      "PENDING_APPROVAL",
      "PUBLISHING",
    ]);
  });

  it("system from any state includes all 7 other statuses", () => {
    for (const from of POST_STATUSES) {
      const moves = validTransitionsFor(from, "system");
      expect(moves.length).toBe(POST_STATUSES.length - 1);
      expect(moves).not.toContain(from);
    }
  });

  it("defaults actor to 'user'", () => {
    expect([...validTransitionsFor("SCHEDULED")].sort()).toEqual([
      "CANCELLED",
      "PENDING_APPROVAL",
    ]);
  });

  it("returns [] for unknown from status (defensive — doesn't leak full enum)", () => {
    const badFrom = "DRAFT" as unknown as PostStatus;
    expect(validTransitionsFor(badFrom, "system")).toEqual([]);
    expect(validTransitionsFor(badFrom, "user")).toEqual([]);
    expect(validTransitionsFor(badFrom, "worker")).toEqual([]);
  });

  it("returns [] for unknown actor (defensive — no privilege escalation)", () => {
    const badActor = "admin" as unknown as "user";
    expect(validTransitionsFor("SCHEDULED", badActor)).toEqual([]);
  });
});

describe("explainBlockedTransition", () => {
  it("calls out a no-op explicitly", () => {
    expect(explainBlockedTransition("SCHEDULED", "SCHEDULED", "user")).toContain(
      "already",
    );
  });

  it("explains PUBLISHING is worker-locked", () => {
    expect(
      explainBlockedTransition("PUBLISHING", "SCHEDULED", "user"),
    ).toMatch(/being published/i);
  });

  it("explains PUBLISHED is terminal for users", () => {
    expect(
      explainBlockedTransition("PUBLISHED", "SCHEDULED", "user"),
    ).toMatch(/can't be reverted/i);
  });

  it("explains PARTIALLY_PUBLISHED needs retry-target", () => {
    expect(
      explainBlockedTransition("PARTIALLY_PUBLISHED", "SCHEDULED", "user"),
    ).toMatch(/retry-target/i);
  });

  it("explains CANCELLED is final", () => {
    expect(
      explainBlockedTransition("CANCELLED", "SCHEDULED", "user"),
    ).toMatch(/final/i);
  });

  it("points PENDING_APPROVAL → SCHEDULED users at the Approve action", () => {
    expect(
      explainBlockedTransition("PENDING_APPROVAL", "SCHEDULED", "user"),
    ).toMatch(/approve/i);
  });

  it("points PENDING_APPROVAL → REJECTED users at the Reject action", () => {
    expect(
      explainBlockedTransition("PENDING_APPROVAL", "REJECTED", "user"),
    ).toMatch(/reject/i);
  });

  it("falls back to a generic message for other invalid moves", () => {
    // PENDING_APPROVAL → PUBLISHED is invalid for user; no special-cased copy.
    const msg = explainBlockedTransition("PENDING_APPROVAL", "PUBLISHED", "user");
    expect(msg).toMatch(/PENDING_APPROVAL/);
    expect(msg).toMatch(/PUBLISHED/);
  });
});

describe("isValidStatusTransition — representative pairs (regression net)", () => {
  // Each entry: [from, to, actor, expected]
  const cases: Array<[PostStatus, PostStatus, "user" | "worker", boolean]> = [
    // User-facing happy paths
    ["PENDING_APPROVAL", "CANCELLED", "user", true], // cancel pending
    ["SCHEDULED", "PENDING_APPROVAL", "user", true], // re-submit
    ["SCHEDULED", "CANCELLED", "user", true], // cancel
    ["FAILED", "SCHEDULED", "user", true], // retry (via reschedule path — requires new date)
    ["FAILED", "CANCELLED", "user", true], // give up
    ["REJECTED", "SCHEDULED", "user", true], // fix-and-requeue
    ["REJECTED", "PENDING_APPROVAL", "user", true], // resubmit for review

    // User-facing critical BLOCKS
    // Approval-lifecycle moves are intentionally NOT user-PATCH'able — they
    // own atomic claims + publish-job enqueue + brand notifications via the
    // dedicated /approve and /reject endpoints. The picker UI should hit
    // those routes instead of the generic PATCH.
    ["PENDING_APPROVAL", "SCHEDULED", "user", false], // approve → POST /api/posts/[id]/approve
    ["PENDING_APPROVAL", "REJECTED", "user", false], // reject → POST /api/posts/[id]/reject
    ["PUBLISHING", "SCHEDULED", "user", false], // worker-only
    ["PUBLISHING", "PUBLISHED", "user", false], // worker-only
    ["PUBLISHED", "SCHEDULED", "user", false], // no reverting
    ["PUBLISHED", "CANCELLED", "user", false], // no reverting
    ["PUBLISHED", "PENDING_APPROVAL", "user", false], // no reverting
    ["PARTIALLY_PUBLISHED", "PUBLISHED", "user", false], // worker-only retry
    ["CANCELLED", "SCHEDULED", "user", false], // terminal
    ["CANCELLED", "PENDING_APPROVAL", "user", false], // terminal
    ["FAILED", "PUBLISHED", "user", false], // skip worker = nope
    ["FAILED", "PENDING_APPROVAL", "user", false], // failed posts aren't pending
    ["SCHEDULED", "PUBLISHED", "user", false], // skip worker = nope
    ["SCHEDULED", "FAILED", "user", false], // user can't mark failed
    ["PENDING_APPROVAL", "PUBLISHED", "user", false],
    ["PENDING_APPROVAL", "PUBLISHING", "user", false],

    // Worker happy paths
    ["SCHEDULED", "PUBLISHING", "worker", true],
    ["PUBLISHING", "PUBLISHED", "worker", true],
    ["PUBLISHING", "FAILED", "worker", true],
    ["PARTIALLY_PUBLISHED", "PUBLISHED", "worker", true],
    ["PENDING_APPROVAL", "SCHEDULED", "worker", true], // auto-approve

    // Worker still blocked on terminal states
    ["PUBLISHED", "SCHEDULED", "worker", false],
    ["CANCELLED", "FAILED", "worker", false],
  ];

  for (const [from, to, actor, expected] of cases) {
    it(`${actor}: ${from} → ${to} → ${expected}`, () => {
      expect(isValidStatusTransition(from, to, actor)).toBe(expected);
    });
  }
});
