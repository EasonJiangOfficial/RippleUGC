/**
 * Integration tests for the StatusPicker mutation flow as wired in
 * components/posts/PostPlannerTable.tsx.
 *
 * The vitest config runs `environment: 'node'`, so we don't render React
 * or the picker DOM. Instead we drive the SAME production helpers the
 * component calls (applyOptimisticStatus, rollbackStatus,
 * toastMessageForError, mergeWithPending) — codex-review-2 finding: the
 * earlier version of this suite copied the reducer logic inline, which
 * meant a divergence between production and test would silently pass.
 */
import { describe, it, expect, vi } from "vitest";
import {
  applyOptimisticStatus,
  mergeWithPending,
  rollbackStatus,
  toastMessageForError,
} from "@/lib/planner/status-picker";
import type { PostStatus } from "@/lib/posts/status-transitions";

// ─── Production-mirror runner ──────────────────────────────────────────────
//
// Mirrors components/posts/PostPlannerTable.tsx :: handleStatusChange.
// Calls the SAME helpers the component uses — only the React setState +
// toast wrappers are replaced with in-memory equivalents.

interface FakePost {
  readonly id: string;
  readonly status: string;
  readonly description: string | null;
}

interface Toast {
  readonly type: "error" | "success" | "info" | "warning";
  readonly message: string;
}

interface FetchInit {
  readonly method: string;
  readonly headers: Record<string, string>;
  readonly body: string;
}

interface FetchResponse {
  readonly ok: boolean;
  readonly json: () => Promise<unknown>;
}

interface Deps {
  readonly fetchImpl: (url: string, init: FetchInit) => Promise<FetchResponse>;
}

interface State {
  readonly posts: ReadonlyArray<FakePost>;
  readonly pending: ReadonlyMap<string, PostStatus>;
}

async function runStatusChange(
  state: State,
  postId: string,
  next: PostStatus,
  deps: Deps,
): Promise<{ finalState: State; toasts: Toast[] }> {
  const toasts: Toast[] = [];

  const { posts: optimistic, previousStatus } = applyOptimisticStatus(
    state.posts,
    postId,
    next,
  );
  if (previousStatus === null) {
    return { finalState: state, toasts };
  }

  const pending = new Map(state.pending);
  pending.set(postId, previousStatus);
  let posts = optimistic;

  try {
    const res = await deps.fetchImpl(`/api/posts/${postId}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ status: next }),
    });
    if (!res.ok) {
      let body: unknown = null;
      try {
        body = await res.json();
      } catch {
        /* tolerate non-JSON */
      }
      posts = rollbackStatus(posts, postId, previousStatus);
      toasts.push({ type: "error", message: toastMessageForError(body) });
    }
  } catch (err) {
    posts = rollbackStatus(posts, postId, previousStatus);
    toasts.push({
      type: "error",
      message:
        err instanceof Error ? err.message : "Network error changing status",
    });
  } finally {
    pending.delete(postId);
  }

  return { finalState: { posts, pending }, toasts };
}

const seed: State = {
  posts: [
    { id: "p1", status: "SCHEDULED", description: "Hello" },
    { id: "p2", status: "PENDING_APPROVAL", description: "Approve me" },
  ],
  pending: new Map(),
};

// ─── Tests ─────────────────────────────────────────────────────────────────

describe("handleStatusChange — happy path", () => {
  it("optimistically updates the row's status", async () => {
    const fetchImpl = vi.fn(async () => ({ ok: true, json: async () => ({}) }));
    const { finalState, toasts } = await runStatusChange(
      seed,
      "p1",
      "CANCELLED",
      { fetchImpl },
    );
    expect(finalState.posts.find((p) => p.id === "p1")?.status).toBe(
      "CANCELLED",
    );
    expect(finalState.pending.has("p1")).toBe(false);
    expect(toasts).toEqual([]);
  });

  it("clears the pending map after a successful write", async () => {
    const fetchImpl = vi.fn(async () => ({ ok: true, json: async () => ({}) }));
    const { finalState } = await runStatusChange(seed, "p1", "PENDING_APPROVAL", {
      fetchImpl,
    });
    expect(finalState.pending.size).toBe(0);
  });

  it("does NOT call fetch when next === current (no-op)", async () => {
    const fetchImpl = vi.fn();
    await runStatusChange(seed, "p1", "SCHEDULED", { fetchImpl });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("PATCH body sent is { status: <next> }", async () => {
    let captured: { url: string; body: string; method: string } | null = null;
    const fetchImpl: Deps["fetchImpl"] = async (url, init) => {
      captured = { url, body: init.body, method: init.method };
      return { ok: true, json: async () => ({}) };
    };
    await runStatusChange(seed, "p1", "CANCELLED", { fetchImpl });
    expect(captured).not.toBeNull();
    const c = captured as unknown as { url: string; body: string; method: string };
    expect(c.url).toBe("/api/posts/p1");
    expect(c.method).toBe("PATCH");
    expect(JSON.parse(c.body)).toEqual({ status: "CANCELLED" });
  });

  it("does not target a non-existent post id (silent no-op)", async () => {
    const fetchImpl = vi.fn();
    const { finalState } = await runStatusChange(seed, "nope", "CANCELLED", {
      fetchImpl,
    });
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(finalState).toBe(seed);
  });
});

describe("handleStatusChange — rollback path", () => {
  it("on 409 with structured { error, phase, from, to }, restores the original status", async () => {
    const fetchImpl: Deps["fetchImpl"] = async () => ({
      ok: false,
      json: async () => ({
        error: "Cannot move post from SCHEDULED to PUBLISHED",
        phase: "status-transition",
        from: "SCHEDULED",
        to: "PUBLISHED",
      }),
    });
    const { finalState, toasts } = await runStatusChange(
      seed,
      "p1",
      "PENDING_APPROVAL",
      { fetchImpl },
    );
    expect(finalState.posts.find((p) => p.id === "p1")?.status).toBe(
      "SCHEDULED",
    );
    expect(finalState.pending.has("p1")).toBe(false);
    expect(toasts[0].message).toMatch(/SCHEDULED to PUBLISHED/);
  });

  it("on 400 with field-error envelope, surfaces a fallback toast", async () => {
    const fetchImpl: Deps["fetchImpl"] = async () => ({
      ok: false,
      json: async () => ({ error: { status: ["Invalid enum value"] } }),
    });
    const { finalState, toasts } = await runStatusChange(
      seed,
      "p1",
      "CANCELLED",
      { fetchImpl },
    );
    expect(finalState.posts.find((p) => p.id === "p1")?.status).toBe(
      "SCHEDULED",
    );
    expect(toasts[0].message).toBeTruthy();
    expect(toasts[0].message).not.toMatch(/Invalid enum/);
  });

  it("on 500 with no JSON body, restores and shows fallback toast", async () => {
    const fetchImpl: Deps["fetchImpl"] = async () => ({
      ok: false,
      json: async () => {
        throw new Error("not json");
      },
    });
    const { finalState, toasts } = await runStatusChange(seed, "p1", "CANCELLED", {
      fetchImpl,
    });
    expect(finalState.posts.find((p) => p.id === "p1")?.status).toBe(
      "SCHEDULED",
    );
    expect(toasts[0].message).toBeTruthy();
  });

  it("on network failure, restores and surfaces error.message", async () => {
    const fetchImpl: Deps["fetchImpl"] = async () => {
      throw new Error("ECONNREFUSED");
    };
    const { finalState, toasts } = await runStatusChange(seed, "p1", "CANCELLED", {
      fetchImpl,
    });
    expect(finalState.posts.find((p) => p.id === "p1")?.status).toBe(
      "SCHEDULED",
    );
    expect(toasts[0].message).toBe("ECONNREFUSED");
  });

  it("other rows are unaffected by a rollback on one row", async () => {
    const fetchImpl: Deps["fetchImpl"] = async () => ({
      ok: false,
      json: async () => ({ error: "nope" }),
    });
    const { finalState } = await runStatusChange(seed, "p1", "CANCELLED", {
      fetchImpl,
    });
    expect(finalState.posts.find((p) => p.id === "p2")?.status).toBe(
      "PENDING_APPROVAL",
    );
  });
});

describe("Polling-vs-pending merge — codex-review-2 race", () => {
  it("stale poll completing AFTER optimistic write does NOT clobber the optimistic status", () => {
    const localOptimistic = [
      { id: "p1", status: "CANCELLED", description: "Hello" },
      { id: "p2", status: "PENDING_APPROVAL", description: "Approve me" },
    ];
    const stalePoll = [
      { id: "p1", status: "SCHEDULED", description: "Hello" }, // stale
      { id: "p2", status: "PENDING_APPROVAL", description: "Approve me" },
    ];
    const pending = new Map<string, PostStatus>([["p1", "SCHEDULED"]]);
    const merged = mergeWithPending(stalePoll, localOptimistic, pending);
    expect(merged.find((p) => p.id === "p1")?.status).toBe("CANCELLED");
  });

  it("after PATCH resolves, pending map is empty so the next poll wins", async () => {
    const fetchImpl: Deps["fetchImpl"] = async () => ({
      ok: true,
      json: async () => ({}),
    });
    const { finalState } = await runStatusChange(seed, "p1", "CANCELLED", {
      fetchImpl,
    });
    expect(finalState.pending.size).toBe(0);
    const serverNow = [{ id: "p1", status: "CANCELLED", description: "Hello" }];
    const merged = mergeWithPending(
      serverNow,
      finalState.posts as unknown as { id: string; status: string }[],
      finalState.pending,
    );
    expect(merged[0].status).toBe("CANCELLED");
  });
});

describe("Integration with server matrix", () => {
  it("PUBLISHING -> anything round-trips cleanly through the 409 path", async () => {
    const publishingSeed: State = {
      posts: [{ id: "p3", status: "PUBLISHING", description: "in flight" }],
      pending: new Map(),
    };
    const fetchImpl: Deps["fetchImpl"] = async () => ({
      ok: false,
      json: async () => ({
        error: "This post is currently being published and can't be edited",
        phase: "status-transition",
        from: "PUBLISHING",
        to: "CANCELLED",
      }),
    });
    const { finalState, toasts } = await runStatusChange(
      publishingSeed,
      "p3",
      "CANCELLED",
      { fetchImpl },
    );
    expect(finalState.posts[0].status).toBe("PUBLISHING");
    expect(toasts[0].message).toMatch(/being published/i);
  });
});
