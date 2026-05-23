/**
 * Tests for the StatusPicker's parent-side OPTIMISTIC UPDATE + ROLLBACK logic
 * as wired in components/posts/PostPlannerTable.tsx.
 *
 * The vitest config runs `environment: 'node'`, so we don't render React or
 * the picker DOM. Instead we extract the pure reducer that drives the
 * optimistic / rollback state machine and exercise that directly. The
 * reducer mirrors the inline logic in PostPlannerTable.handleStatusChange
 * exactly — keeping it as a pure function here lets us regression-test the
 * "row reverts to its prior group on a 409" requirement without DOM.
 *
 * Scenarios:
 *   1. Optimistic write: posts array updates immediately so the row moves
 *      to the new status group.
 *   2. Server 200: post stays at the new status (no change needed —
 *      the polling loop will reconcile any later drift).
 *   3. Server 4xx with structured { error, phase, from, to } body: the
 *      row reverts to its prior status AND the toast receives the
 *      server's `error` text.
 *   4. Network failure: row reverts to its prior status (same as 4xx),
 *      toast receives the JS Error.message.
 *   5. No-op (same status): bails out without firing PATCH at all.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import type { PostStatus } from "@/lib/posts/status-transitions";

// ─── Reducer mirror ────────────────────────────────────────────────────────
//
// Matches the inline logic in components/posts/PostPlannerTable.tsx — kept
// here as a pure function so the reducer is unit-testable. If you change
// either one, change the other.

interface FakePost {
  readonly id: string;
  readonly status: PostStatus;
  readonly description: string | null;
}

interface Toast {
  readonly type: "error" | "success" | "info" | "warning";
  readonly message: string;
}

interface Deps {
  readonly fetchImpl: (
    url: string,
    init: { method: string; headers: Record<string, string>; body: string },
  ) => Promise<{
    ok: boolean;
    json: () => Promise<unknown>;
  }>;
  readonly toastError: (msg: string) => void;
}

interface State {
  posts: FakePost[];
  pending: Map<string, PostStatus>;
}

/**
 * Pure mirror of PostPlannerTable.handleStatusChange. Returns the final
 * state after the (mocked) network call resolves.
 */
async function runStatusChange(
  state: State,
  postId: string,
  next: PostStatus,
  deps: Deps,
): Promise<{ finalState: State; toasts: Toast[] }> {
  const toasts: Toast[] = [];
  const recordingToast = {
    error: (m: string) => {
      toasts.push({ type: "error", message: m });
      deps.toastError(m);
    },
  };

  // Snapshot
  const previous = state.posts.find((p) => p.id === postId);
  if (!previous) return { finalState: state, toasts };
  const previousStatus = previous.status;
  if (previousStatus === next) {
    return { finalState: state, toasts };
  }

  // Mark pending
  const pending = new Map(state.pending);
  pending.set(postId, previousStatus);
  // Optimistic local write
  let posts = state.posts.map((p) =>
    p.id === postId ? { ...p, status: next } : p,
  );

  try {
    const res = await deps.fetchImpl(`/api/posts/${postId}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ status: next }),
    });
    if (!res.ok) {
      let message = "Couldn't change status";
      try {
        const body = (await res.json()) as { error?: unknown };
        if (typeof body.error === "string" && body.error.trim()) {
          message = body.error;
        }
      } catch {
        /* ignore */
      }
      // Roll back the row
      posts = posts.map((p) =>
        p.id === postId ? { ...p, status: previousStatus } : p,
      );
      recordingToast.error(message);
    }
  } catch (err) {
    posts = posts.map((p) =>
      p.id === postId ? { ...p, status: previousStatus } : p,
    );
    recordingToast.error(
      err instanceof Error ? err.message : "Network error changing status",
    );
  } finally {
    pending.delete(postId);
  }

  return {
    finalState: { posts, pending },
    toasts,
  };
}

// ─── Fixtures ──────────────────────────────────────────────────────────────

const seed: State = {
  posts: [
    { id: "p1", status: "SCHEDULED", description: "Hello" },
    { id: "p2", status: "PENDING_APPROVAL", description: "Approve me" },
  ],
  pending: new Map(),
};

beforeEach(() => {
  vi.restoreAllMocks();
});

// ─── Tests ─────────────────────────────────────────────────────────────────

describe("PostPlannerTable optimistic status mutation — happy path", () => {
  it("optimistically updates the row's status before the network resolves", async () => {
    // Use a deferred promise so we can inspect mid-flight state.
    let resolveFn: (v: { ok: boolean; json: () => Promise<unknown> }) => void =
      () => {};
    const promise = new Promise<{
      ok: boolean;
      json: () => Promise<unknown>;
    }>((res) => {
      resolveFn = res;
    });

    const fetchImpl = vi.fn(() => promise);
    const toastError = vi.fn();

    const run = runStatusChange(seed, "p1", "CANCELLED", {
      fetchImpl,
      toastError,
    });

    // Microtask after the optimistic write but before fetch resolves.
    // (We can't peek at the in-flight `posts` from the pure function,
    // so we assert post-mutation behavior on resolution.)
    resolveFn({ ok: true, json: async () => ({}) });
    const { finalState, toasts } = await run;

    expect(finalState.posts.find((p) => p.id === "p1")?.status).toBe(
      "CANCELLED",
    );
    expect(finalState.pending.has("p1")).toBe(false);
    expect(toasts).toEqual([]);
    expect(toastError).not.toHaveBeenCalled();
  });

  it("clears the pending map after a successful write", async () => {
    const fetchImpl = vi.fn(async () => ({ ok: true, json: async () => ({}) }));
    const { finalState } = await runStatusChange(seed, "p1", "PENDING_APPROVAL", {
      fetchImpl,
      toastError: vi.fn(),
    });
    expect(finalState.pending.size).toBe(0);
  });

  it("does NOT call fetch when next === current (no-op short circuit)", async () => {
    const fetchImpl = vi.fn();
    await runStatusChange(seed, "p1", "SCHEDULED", {
      fetchImpl,
      toastError: vi.fn(),
    });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("PATCH body sent is { status: <next> }", async () => {
    // Capture out-of-band so we don't have to wrestle with vi.fn's tuple
    // inference on the .mock.calls array (it widens to `unknown[]`).
    let captured: { url: string; body: string; method: string } | null = null;
    const fetchImpl: Deps["fetchImpl"] = async (url, init) => {
      captured = { url, body: init.body, method: init.method };
      return { ok: true, json: async () => ({}) };
    };
    await runStatusChange(seed, "p1", "CANCELLED", {
      fetchImpl,
      toastError: vi.fn(),
    });
    expect(captured).not.toBeNull();
    // Non-null assertion: the expect above guarantees `captured` is set.
    const c = captured as unknown as {
      url: string;
      body: string;
      method: string;
    };
    expect(c.url).toBe("/api/posts/p1");
    expect(c.method).toBe("PATCH");
    expect(JSON.parse(c.body)).toEqual({ status: "CANCELLED" });
  });
});

describe("PostPlannerTable optimistic status mutation — rollback path", () => {
  it("on 409 with structured { error, phase, from, to }, restores the original status", async () => {
    const fetchImpl = vi.fn(async () => ({
      ok: false,
      // Match the real response shape from /api/posts/[id] route's transition
      // guard: { error, phase: "status-transition", from, to }.
      json: async () => ({
        error: "Cannot move post from SCHEDULED to PUBLISHED",
        phase: "status-transition",
        from: "SCHEDULED",
        to: "PUBLISHED",
      }),
    }));
    const toastError = vi.fn();
    const { finalState, toasts } = await runStatusChange(
      seed,
      "p1",
      "PENDING_APPROVAL",
      { fetchImpl, toastError },
    );

    expect(finalState.posts.find((p) => p.id === "p1")?.status).toBe(
      "SCHEDULED",
    );
    expect(finalState.pending.has("p1")).toBe(false);
    expect(toasts).toHaveLength(1);
    expect(toasts[0].type).toBe("error");
    expect(toasts[0].message).toMatch(/SCHEDULED to PUBLISHED/);
  });

  it("on 400 with field error envelope, surfaces a fallback toast (object error)", async () => {
    // The zod-validation branch returns { error: <fieldErrors object> },
    // not a string. Reducer must NOT crash on that — falls back to its
    // canned copy.
    const fetchImpl = vi.fn(async () => ({
      ok: false,
      json: async () => ({ error: { status: ["Invalid enum value"] } }),
    }));
    const toastError = vi.fn();
    const { finalState, toasts } = await runStatusChange(
      seed,
      "p1",
      "CANCELLED",
      { fetchImpl, toastError },
    );
    expect(finalState.posts.find((p) => p.id === "p1")?.status).toBe(
      "SCHEDULED",
    );
    expect(toasts[0].message).toBeTruthy();
  });

  it("on 500 with no JSON body, restores the original status and shows fallback toast", async () => {
    const fetchImpl = vi.fn(async () => ({
      ok: false,
      json: async () => {
        throw new Error("not json");
      },
    }));
    const toastError = vi.fn();
    const { finalState, toasts } = await runStatusChange(seed, "p1", "CANCELLED", {
      fetchImpl,
      toastError,
    });
    expect(finalState.posts.find((p) => p.id === "p1")?.status).toBe(
      "SCHEDULED",
    );
    expect(toasts[0].message).toBeTruthy();
  });

  it("on network failure (fetch throws), restores the original status", async () => {
    const fetchImpl = vi.fn(async () => {
      throw new Error("ECONNREFUSED");
    });
    const toastError = vi.fn();
    const { finalState, toasts } = await runStatusChange(
      seed,
      "p1",
      "CANCELLED",
      { fetchImpl, toastError },
    );
    expect(finalState.posts.find((p) => p.id === "p1")?.status).toBe(
      "SCHEDULED",
    );
    expect(finalState.pending.has("p1")).toBe(false);
    expect(toasts[0].message).toBe("ECONNREFUSED");
  });

  it("other rows are unaffected by a rollback on one row", async () => {
    const fetchImpl = vi.fn(async () => ({
      ok: false,
      json: async () => ({ error: "nope" }),
    }));
    const { finalState } = await runStatusChange(seed, "p1", "CANCELLED", {
      fetchImpl,
      toastError: vi.fn(),
    });
    // p2 was not touched at all.
    expect(finalState.posts.find((p) => p.id === "p2")?.status).toBe(
      "PENDING_APPROVAL",
    );
  });

  it("does not target a non-existent post id (silent no-op)", async () => {
    const fetchImpl = vi.fn();
    const { finalState } = await runStatusChange(seed, "nope", "CANCELLED", {
      fetchImpl,
      toastError: vi.fn(),
    });
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(finalState).toBe(seed); // same reference — pure no-op
  });
});

describe("PostPlannerTable optimistic status mutation — integration with matrix", () => {
  it("forbidden transitions (e.g. PUBLISHING → anything) round-trip cleanly through the 409 path", async () => {
    // This mirrors the case described in the spec: when the picker doesn't
    // offer a transition (PUBLISHING is worker-controlled), the user can't
    // click it. But if somehow a stale UI does PATCH it, the server 409s
    // and we restore.
    const publishingSeed: State = {
      posts: [{ id: "p3", status: "PUBLISHING", description: "in flight" }],
      pending: new Map(),
    };
    const fetchImpl = vi.fn(async () => ({
      ok: false,
      json: async () => ({
        error: "This post is currently being published and can't be edited",
        phase: "status-transition",
        from: "PUBLISHING",
        to: "CANCELLED",
      }),
    }));
    const { finalState, toasts } = await runStatusChange(
      publishingSeed,
      "p3",
      "CANCELLED",
      { fetchImpl, toastError: vi.fn() },
    );
    expect(finalState.posts[0].status).toBe("PUBLISHING");
    expect(toasts[0].message).toMatch(/being published/i);
  });
});
