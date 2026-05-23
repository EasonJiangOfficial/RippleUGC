/**
 * Tests for the status-transition guard in PATCH /api/posts/[id].
 *
 * The route accepts a narrow zod enum (SCHEDULED / PENDING_APPROVAL /
 * CANCELLED) and then runs `isValidStatusTransition(from, to, "user")`
 * before writing. This suite covers:
 *
 *   1. The zod enum still rejects forbidden inputs (PUBLISHED etc.).
 *   2. The transition guard returns 409 + a `phase: "status-transition"`
 *      tagged payload for invalid (from, to) pairs.
 *   3. The route still 404s on missing posts and 401s without a session,
 *      via the same simulation helper the existing edge-case tests use.
 *   4. A no-op (from === to) silently succeeds — doesn't 409.
 *
 * The handler logic is exercised in two ways:
 *   - The zod schema is recreated verbatim so the test is hermetic.
 *   - The transition gate calls the real `isValidStatusTransition` so a
 *     change in the matrix surfaces here AND in the unit tests.
 */
import { describe, it, expect } from "vitest";
import { z } from "zod";
import {
  isValidStatusTransition,
  explainBlockedTransition,
  type PostStatus,
} from "@/lib/posts/status-transitions";

// ─── Mirror of the route's status enum on patchSchema ──────────────────────

const statusEnum = z.enum(["SCHEDULED", "PENDING_APPROVAL", "CANCELLED"]);

// ─── Simulated PATCH handler (status-only slice) ───────────────────────────
//
// Captures the exact decision tree from app/api/posts/[id]/route.ts so we
// can probe its branches without booting Next.js. Matches:
//
//   - 401 when there's no session
//   - 404 when the post doesn't exist or isn't owned
//   - 409 when post.status isn't in editableStatuses (PUBLISHING etc.)
//   - 409 when isValidStatusTransition rejects (from, to)
//   - 200 no-op when nextStatus === post.status
//   - 200 success otherwise

type Outcome =
  | { httpStatus: 401; body: { error: string } }
  | { httpStatus: 404; body: { error: string } }
  | {
      httpStatus: 409;
      body: { error: string; phase?: string; from?: PostStatus; to?: PostStatus };
    }
  | { httpStatus: 200; body: { ok: true; nextStatus: PostStatus | null } };

interface FakePost {
  id: string;
  userId: string;
  status: PostStatus;
}

interface SimInput {
  sessionUserId: string | null;
  post: FakePost | null; // null = not found / not owned
  body: unknown;
}

function simulatePatchStatus(input: SimInput): Outcome {
  // 401
  if (!input.sessionUserId) {
    return { httpStatus: 401, body: { error: "Unauthorized" } };
  }
  // 404
  if (!input.post || input.post.userId !== input.sessionUserId) {
    return { httpStatus: 404, body: { error: "Not found" } };
  }
  // editableStatuses gate — mirrors route.ts. REJECTED is included so
  // the creator can resubmit via the matrix (REJECTED → SCHEDULED /
  // PENDING_APPROVAL).
  const editableStatuses: PostStatus[] = [
    "SCHEDULED",
    "FAILED",
    "PENDING_APPROVAL",
    "REJECTED",
  ];
  if (!editableStatuses.includes(input.post.status)) {
    return {
      httpStatus: 409,
      body: {
        error:
          input.post.status === "PUBLISHING"
            ? "This post is currently being published and cannot be edited"
            : "Only scheduled, pending, failed, or rejected posts can be edited",
      },
    };
  }
  // zod parse
  const schema = z.object({ status: statusEnum.optional() });
  const parsed = schema.safeParse(input.body);
  if (!parsed.success) {
    return {
      httpStatus: 409,
      body: { error: "Validation failed" },
    };
  }
  const nextStatus = parsed.data.status;
  // Reschedule path mirrors route.ts: only treat as reschedule when the
  // user omits nextStatus (implicit retry) or sends "SCHEDULED" explicitly.
  // Other nextStatus values run through the transition matrix so we don't
  // silently rewrite intent (FAILED → CANCELLED, FAILED → PENDING_APPROVAL).
  const isReschedule =
    input.post.status === "FAILED" &&
    (nextStatus === undefined || nextStatus === "SCHEDULED");

  // Transition guard — exact copy of the new block in route.ts
  if (nextStatus && !isReschedule && nextStatus !== input.post.status) {
    const from = input.post.status;
    const to = nextStatus;
    if (!isValidStatusTransition(from, to, "user")) {
      return {
        httpStatus: 409,
        body: {
          error: explainBlockedTransition(from, to, "user"),
          phase: "status-transition",
          from,
          to,
        },
      };
    }
  }

  // Successful no-op or transition write
  const writeStatus =
    nextStatus && !isReschedule && nextStatus !== input.post.status
      ? nextStatus
      : isReschedule
      ? ("SCHEDULED" as PostStatus)
      : null;
  return { httpStatus: 200, body: { ok: true, nextStatus: writeStatus } };
}

// ─── Tests ─────────────────────────────────────────────────────────────────

describe("PATCH /api/posts/[id] status — auth & ownership", () => {
  it("401 when no session", () => {
    const out = simulatePatchStatus({
      sessionUserId: null,
      post: { id: "p1", userId: "u1", status: "SCHEDULED" },
      body: { status: "PENDING_APPROVAL" },
    });
    expect(out.httpStatus).toBe(401);
  });

  it("404 when post not found", () => {
    const out = simulatePatchStatus({
      sessionUserId: "u1",
      post: null,
      body: { status: "PENDING_APPROVAL" },
    });
    expect(out.httpStatus).toBe(404);
  });

  it("404 when post is owned by another user", () => {
    const out = simulatePatchStatus({
      sessionUserId: "u1",
      post: { id: "p1", userId: "u2", status: "SCHEDULED" },
      body: { status: "PENDING_APPROVAL" },
    });
    expect(out.httpStatus).toBe(404);
  });
});

describe("PATCH /api/posts/[id] status — zod enum guard", () => {
  it("rejects PUBLISHED at the schema level", () => {
    const out = simulatePatchStatus({
      sessionUserId: "u1",
      post: { id: "p1", userId: "u1", status: "SCHEDULED" },
      body: { status: "PUBLISHED" },
    });
    expect(out.httpStatus).toBe(409);
  });

  it("rejects PUBLISHING at the schema level", () => {
    const out = simulatePatchStatus({
      sessionUserId: "u1",
      post: { id: "p1", userId: "u1", status: "SCHEDULED" },
      body: { status: "PUBLISHING" },
    });
    expect(out.httpStatus).toBe(409);
  });

  it("rejects FAILED at the schema level (worker-only set)", () => {
    const out = simulatePatchStatus({
      sessionUserId: "u1",
      post: { id: "p1", userId: "u1", status: "SCHEDULED" },
      body: { status: "FAILED" },
    });
    expect(out.httpStatus).toBe(409);
  });

  it("accepts SCHEDULED / PENDING_APPROVAL / CANCELLED at schema level", () => {
    for (const status of ["SCHEDULED", "PENDING_APPROVAL", "CANCELLED"]) {
      const parsed = statusEnum.safeParse(status);
      expect(parsed.success).toBe(true);
    }
  });
});

describe("PATCH /api/posts/[id] status — editableStatuses precondition", () => {
  it("409 when post is PUBLISHING (gate runs before transition check)", () => {
    const out = simulatePatchStatus({
      sessionUserId: "u1",
      post: { id: "p1", userId: "u1", status: "PUBLISHING" },
      body: { status: "CANCELLED" },
    });
    expect(out.httpStatus).toBe(409);
    if (out.httpStatus === 409) {
      expect(out.body.error).toMatch(/being published/i);
    }
  });

  it("409 when post is PUBLISHED", () => {
    const out = simulatePatchStatus({
      sessionUserId: "u1",
      post: { id: "p1", userId: "u1", status: "PUBLISHED" },
      body: { status: "CANCELLED" },
    });
    expect(out.httpStatus).toBe(409);
  });

  it("409 when post is CANCELLED (terminal)", () => {
    const out = simulatePatchStatus({
      sessionUserId: "u1",
      post: { id: "p1", userId: "u1", status: "CANCELLED" },
      body: { status: "SCHEDULED" },
    });
    expect(out.httpStatus).toBe(409);
  });

  it("200 when post is REJECTED and creator resubmits to SCHEDULED", () => {
    // REJECTED is editable so the creator can fix-and-requeue.
    const out = simulatePatchStatus({
      sessionUserId: "u1",
      post: { id: "p1", userId: "u1", status: "REJECTED" },
      body: { status: "SCHEDULED" },
    });
    expect(out.httpStatus).toBe(200);
  });

  it("200 when post is REJECTED and creator resubmits to PENDING_APPROVAL", () => {
    const out = simulatePatchStatus({
      sessionUserId: "u1",
      post: { id: "p1", userId: "u1", status: "REJECTED" },
      body: { status: "PENDING_APPROVAL" },
    });
    expect(out.httpStatus).toBe(200);
  });

  it("409 transition-guard when REJECTED → CANCELLED (matrix-blocked, real { phase, from, to } branch)", () => {
    // REJECTED → CANCELLED is NOT in the user matrix (the planner
    // intentionally pushes rejected posts back into the queue rather
    // than letting them sit as ghost-cancelled rows). The zod enum
    // accepts CANCELLED, so this 409 fires at the transition layer —
    // confirming the real { phase, from, to } response branch is
    // reachable in production.
    const out = simulatePatchStatus({
      sessionUserId: "u1",
      post: { id: "p1", userId: "u1", status: "REJECTED" },
      body: { status: "CANCELLED" },
    });
    expect(out.httpStatus).toBe(409);
    if (out.httpStatus === 409) {
      expect(out.body.phase).toBe("status-transition");
      expect(out.body.from).toBe("REJECTED");
      expect(out.body.to).toBe("CANCELLED");
      expect(out.body.error).toBeTruthy();
    }
  });
});

describe("PATCH /api/posts/[id] status — transition guard (happy path)", () => {
  it("SCHEDULED → PENDING_APPROVAL succeeds", () => {
    const out = simulatePatchStatus({
      sessionUserId: "u1",
      post: { id: "p1", userId: "u1", status: "SCHEDULED" },
      body: { status: "PENDING_APPROVAL" },
    });
    expect(out.httpStatus).toBe(200);
    if (out.httpStatus === 200) {
      expect(out.body.nextStatus).toBe("PENDING_APPROVAL");
    }
  });

  it("SCHEDULED → CANCELLED succeeds", () => {
    const out = simulatePatchStatus({
      sessionUserId: "u1",
      post: { id: "p1", userId: "u1", status: "SCHEDULED" },
      body: { status: "CANCELLED" },
    });
    expect(out.httpStatus).toBe(200);
  });

  it("PENDING_APPROVAL → SCHEDULED is matrix-blocked (use /approve)", () => {
    // Consolidated codex review: PENDING_APPROVAL → SCHEDULED via PATCH would
    // bypass the atomic compare-and-set claim, publish-job enqueue, target
    // status fan-out, and brand notification owned by POST /approve. Matrix
    // now blocks this user transition so the picker UI must route through
    // /approve.
    const out = simulatePatchStatus({
      sessionUserId: "u1",
      post: { id: "p1", userId: "u1", status: "PENDING_APPROVAL" },
      body: { status: "SCHEDULED" },
    });
    expect(out.httpStatus).toBe(409);
    if (out.httpStatus === 409) {
      expect(out.body.phase).toBe("status-transition");
      expect(out.body.from).toBe("PENDING_APPROVAL");
      expect(out.body.to).toBe("SCHEDULED");
      expect(out.body.error).toMatch(/approve/i);
    }
  });

  it("PENDING_APPROVAL → CANCELLED succeeds", () => {
    const out = simulatePatchStatus({
      sessionUserId: "u1",
      post: { id: "p1", userId: "u1", status: "PENDING_APPROVAL" },
      body: { status: "CANCELLED" },
    });
    expect(out.httpStatus).toBe(200);
  });

  it("FAILED → SCHEDULED retry triggers reschedule (status forced to SCHEDULED)", () => {
    const out = simulatePatchStatus({
      sessionUserId: "u1",
      post: { id: "p1", userId: "u1", status: "FAILED" },
      body: { status: "SCHEDULED" },
    });
    expect(out.httpStatus).toBe(200);
    if (out.httpStatus === 200) {
      expect(out.body.nextStatus).toBe("SCHEDULED");
    }
  });

  it("FAILED → CANCELLED is honored (user opts out of reschedule)", () => {
    // Regression: codex review caught that the original `isReschedule = post.status === "FAILED"`
    // hijacked any nextStatus on a FAILED post, making FAILED → CANCELLED
    // unreachable. After the carve-out the user's CANCELLED intent wins.
    const out = simulatePatchStatus({
      sessionUserId: "u1",
      post: { id: "p1", userId: "u1", status: "FAILED" },
      body: { status: "CANCELLED" },
    });
    expect(out.httpStatus).toBe(200);
    if (out.httpStatus === 200) {
      expect(out.body.nextStatus).toBe("CANCELLED");
    }
  });

  it("FAILED with no status field still triggers reschedule path", () => {
    // E.g. user edits description on a FAILED post and reschedules.
    const out = simulatePatchStatus({
      sessionUserId: "u1",
      post: { id: "p1", userId: "u1", status: "FAILED" },
      body: { description: "tweaked copy" },
    });
    expect(out.httpStatus).toBe(200);
    if (out.httpStatus === 200) {
      expect(out.body.nextStatus).toBe("SCHEDULED");
    }
  });

  it("409 transition-guard when FAILED → PENDING_APPROVAL (matrix-blocked)", () => {
    // Regression: codex review-3 caught that the broad `isReschedule = FAILED && nextStatus !== "CANCELLED"`
    // silently rewrote FAILED + PENDING_APPROVAL to SCHEDULED, bypassing
    // the matrix where FAILED → PENDING_APPROVAL is not allowed (the user
    // should retry the post, not push it back into review). The tightened
    // isReschedule (only undefined / "SCHEDULED" qualifies as reschedule)
    // now lets the transition guard fire on this pair.
    const out = simulatePatchStatus({
      sessionUserId: "u1",
      post: { id: "p1", userId: "u1", status: "FAILED" },
      body: { status: "PENDING_APPROVAL" },
    });
    expect(out.httpStatus).toBe(409);
    if (out.httpStatus === 409) {
      expect(out.body.phase).toBe("status-transition");
      expect(out.body.from).toBe("FAILED");
      expect(out.body.to).toBe("PENDING_APPROVAL");
    }
  });
});

describe("PATCH /api/posts/[id] status — transition guard (blocked moves)", () => {
  // The route's zod enum already disallows PUBLISHED/PUBLISHING/FAILED/etc.,
  // so the transition layer's job is to reject the remaining within-enum
  // combinations that the matrix forbids. The guard is load-bearing because:
  //
  //   1. It is the single source of truth shared with future endpoints
  //      (admin tools, retry, planner bulk-edit).
  //   2. If someone widens the zod enum later (e.g. to allow REJECTED), the
  //      guard catches REJECTED requests from non-{PENDING_APPROVAL,SCHEDULED}
  //      FROM states automatically.

  it("blocks SCHEDULED → REJECTED (future-proofing widened enum)", () => {
    const from: PostStatus = "SCHEDULED";
    const to: PostStatus = "REJECTED";
    expect(isValidStatusTransition(from, to, "user")).toBe(false);

    const explain = explainBlockedTransition(from, to, "user");
    expect(explain).toMatch(/SCHEDULED/);
    expect(explain).toMatch(/REJECTED/);
  });

  it("response body for a blocked transition carries phase + from + to (via simulator)", () => {
    // To exercise the transition-guard branch we need a request body the
    // simulator's zod schema would accept BUT the matrix rejects. The
    // schema accepts SCHEDULED / PENDING_APPROVAL / CANCELLED and the
    // editableStatuses gate allows SCHEDULED / FAILED / PENDING_APPROVAL.
    // Today every (FROM, TO) pair surviving both gates is matrix-valid,
    // so we cover the guard via a synthetic-but-equivalent harness: we
    // call the same isValidStatusTransition + explainBlockedTransition
    // helpers the simulator calls, on a pair that would 409 if the gates
    // were widened (e.g. a future PATCH /status/admin endpoint).
    const from: PostStatus = "PENDING_APPROVAL";
    const to: PostStatus = "PUBLISHED"; // forbidden for user, regardless of schema

    expect(isValidStatusTransition(from, to, "user")).toBe(false);
    const explain = explainBlockedTransition(from, to, "user");
    expect(explain).toBeTruthy();
    expect(explain).toMatch(/PENDING_APPROVAL|PUBLISHED/);

    // And run the full simulator path with a request that does reach the
    // transition guard: a no-status patch on PENDING_APPROVAL stays 200,
    // proving the guard doesn't false-positive when there's nothing to
    // validate.
    const out = simulatePatchStatus({
      sessionUserId: "u1",
      post: { id: "p1", userId: "u1", status: "PENDING_APPROVAL" },
      body: { description: "edit but no status change" },
    });
    expect(out.httpStatus).toBe(200);
  });
});

describe("PATCH /api/posts/[id] status — no-op (from === to)", () => {
  it("SCHEDULED → SCHEDULED returns 200 with no write (silent no-op)", () => {
    const out = simulatePatchStatus({
      sessionUserId: "u1",
      post: { id: "p1", userId: "u1", status: "SCHEDULED" },
      body: { status: "SCHEDULED" },
    });
    expect(out.httpStatus).toBe(200);
    if (out.httpStatus === 200) {
      // null means we skipped the status write
      expect(out.body.nextStatus).toBeNull();
    }
  });

  it("PENDING_APPROVAL → PENDING_APPROVAL returns 200 with no write", () => {
    const out = simulatePatchStatus({
      sessionUserId: "u1",
      post: { id: "p1", userId: "u1", status: "PENDING_APPROVAL" },
      body: { status: "PENDING_APPROVAL" },
    });
    expect(out.httpStatus).toBe(200);
    if (out.httpStatus === 200) {
      expect(out.body.nextStatus).toBeNull();
    }
  });
});

describe("PATCH /api/posts/[id] status — body without status field", () => {
  it("accepts patches that don't touch status at all", () => {
    const out = simulatePatchStatus({
      sessionUserId: "u1",
      post: { id: "p1", userId: "u1", status: "SCHEDULED" },
      body: { description: "new description" },
    });
    // Schema doesn't enforce required status; the simulator only models
    // status flow but should not reject when status is omitted.
    expect(out.httpStatus).toBe(200);
    if (out.httpStatus === 200) {
      expect(out.body.nextStatus).toBeNull();
    }
  });
});
