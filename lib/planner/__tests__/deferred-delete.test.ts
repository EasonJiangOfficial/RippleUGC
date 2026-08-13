/**
 * Red-first pin for the planner row-delete undo feature (owner, 2026-08-13).
 *
 * `DELETE /api/posts/[id]` is a hard delete with cascades and no soft-delete
 * column, so undo cannot mean "restore what was deleted" — it means the
 * fetch is never sent. These tests pin exactly that contract against the
 * framework-agnostic controller (no React, no DOM): undo cancels the send
 * outright; letting the window expire sends exactly one DELETE; a forced
 * flush (unmount / beforeunload) sends immediately instead of waiting; and a
 * failed deferred DELETE still rolls the row back.
 */
import { describe, it, expect, vi } from "vitest";
import {
  createDeferredDeleteController,
  PLANNER_UNDO_MS,
} from "@/lib/planner/deferred-delete";

/** Manual clock, mirrors lib/planner/__tests__/draft-autosaver.test.ts. */
function manualClock() {
  let nextId = 1;
  let now = 0;
  const timers = new Map<number, { fn: () => void; at: number }>();
  return {
    setTimeoutImpl: (fn: () => void, ms: number) => {
      const id = nextId++;
      timers.set(id, { fn, at: now + ms });
      return id as unknown as ReturnType<typeof setTimeout>;
    },
    clearTimeoutImpl: (h: ReturnType<typeof setTimeout>) => {
      timers.delete(h as unknown as number);
    },
    advance: (ms: number) => {
      now += ms;
      for (const [id, t] of [...timers.entries()]) {
        if (t.at <= now) {
          timers.delete(id);
          t.fn();
        }
      }
    },
  };
}

interface Snapshot {
  readonly id: string;
  readonly title: string;
}

function make(overrides: {
  fetchImpl?: ReturnType<typeof vi.fn>;
  onListChange?: ReturnType<typeof vi.fn>;
  onRestore?: ReturnType<typeof vi.fn>;
  onSweep?: ReturnType<typeof vi.fn>;
  onError?: ReturnType<typeof vi.fn>;
} = {}) {
  const clock = manualClock();
  const fetchImpl =
    overrides.fetchImpl ?? vi.fn(async () => ({ ok: true }) as Response);
  const onListChange = overrides.onListChange ?? vi.fn();
  const onRestore = overrides.onRestore ?? vi.fn();
  const onSweep = overrides.onSweep ?? vi.fn();
  const onError = overrides.onError ?? vi.fn();
  const controller = createDeferredDeleteController<Snapshot>({
    fetchImpl: fetchImpl as unknown as typeof fetch,
    setTimeoutImpl: clock.setTimeoutImpl,
    clearTimeoutImpl: clock.clearTimeoutImpl,
    deleteUrl: (id) => `/api/posts/${id}`,
    onListChange: onListChange as (items: readonly unknown[]) => void,
    onRestore: onRestore as (snapshot: Snapshot, id: string) => void,
    onSweep: onSweep as (id: string) => void,
    onError: onError as (message: string) => void,
  });
  return { controller, clock, fetchImpl, onListChange, onRestore, onSweep, onError };
}

describe("createDeferredDeleteController — undo cancels the send", () => {
  it("undo before the window expires sends no DELETE at all", async () => {
    const { controller, fetchImpl } = make();
    controller.schedule("p1", "My post", { id: "p1", title: "My post" });
    expect(controller.undo("p1")).toBe(true);
    // Give any stray microtask a turn — there must be nothing to flush.
    await Promise.resolve();
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("undo restores the snapshot and clears pending state", () => {
    const snapshot: Snapshot = { id: "p1", title: "My post" };
    const { controller, onRestore } = make();
    controller.schedule("p1", "My post", snapshot);
    expect(controller.isPending("p1")).toBe(true);
    controller.undo("p1");
    expect(onRestore).toHaveBeenCalledWith(snapshot, "p1");
    expect(controller.isPending("p1")).toBe(false);
  });

  it("undoing an id with nothing pending is a no-op (returns false)", () => {
    const { controller, onRestore } = make();
    expect(controller.undo("ghost")).toBe(false);
    expect(onRestore).not.toHaveBeenCalled();
  });
});

describe("createDeferredDeleteController — expiry sends exactly one DELETE", () => {
  it("advancing past the window commits the delete", async () => {
    const { controller, clock, fetchImpl } = make();
    controller.schedule("p1", "My post", { id: "p1", title: "My post" });
    clock.advance(PLANNER_UNDO_MS);
    await Promise.resolve();
    await Promise.resolve();
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(fetchImpl).toHaveBeenCalledWith(
      "/api/posts/p1",
      expect.objectContaining({ method: "DELETE", keepalive: true }),
    );
  });

  it("a second undo after the timer already committed does nothing further", async () => {
    const { controller, clock, fetchImpl } = make();
    controller.schedule("p1", "My post", { id: "p1", title: "My post" });
    clock.advance(PLANNER_UNDO_MS);
    await Promise.resolve();
    await Promise.resolve();
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    // The request is already in flight/sent — undo can no longer cancel it.
    expect(controller.undo("p1")).toBe(false);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });
});

describe("createDeferredDeleteController — isPending spans the whole window", () => {
  it("stays true through schedule AND the in-flight commit, false only after it settles", async () => {
    let resolveFetch!: (v: Response) => void;
    const fetchImpl = vi.fn(
      () => new Promise<Response>((resolve) => (resolveFetch = resolve)),
    );
    const { controller, clock } = make({ fetchImpl: fetchImpl as unknown as ReturnType<typeof vi.fn> });
    controller.schedule("p1", "My post", { id: "p1", title: "My post" });
    expect(controller.isPending("p1")).toBe(true);

    clock.advance(PLANNER_UNDO_MS);
    await Promise.resolve();
    // Timer fired, fetch is in flight, not yet resolved — must STILL read
    // pending, or a poll racing this exact instant would resurrect the row.
    expect(controller.isPending("p1")).toBe(true);

    resolveFetch({ ok: true } as Response);
    await Promise.resolve();
    await Promise.resolve();
    expect(controller.isPending("p1")).toBe(false);
  });
});

describe("createDeferredDeleteController — failed deferred DELETE rolls back", () => {
  it("a non-ok response restores the row and reports the server error", async () => {
    const fetchImpl = vi.fn(async () => ({
      ok: false,
      json: async () => ({ error: "Published posts cannot be deleted." }),
    }) as unknown as Response);
    const snapshot: Snapshot = { id: "p1", title: "My post" };
    const { controller, clock, onRestore, onError } = make({
      fetchImpl: fetchImpl as unknown as ReturnType<typeof vi.fn>,
    });
    controller.schedule("p1", "My post", snapshot);
    clock.advance(PLANNER_UNDO_MS);
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
    expect(onRestore).toHaveBeenCalledWith(snapshot, "p1");
    expect(onError).toHaveBeenCalledWith("Published posts cannot be deleted.");
  });

  it("a network throw also restores the row", async () => {
    const fetchImpl = vi.fn(async () => {
      throw new Error("network down");
    });
    const snapshot: Snapshot = { id: "p1", title: "My post" };
    const { controller, clock, onRestore, onError } = make({
      fetchImpl: fetchImpl as unknown as ReturnType<typeof vi.fn>,
    });
    controller.schedule("p1", "My post", snapshot);
    clock.advance(PLANNER_UNDO_MS);
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
    expect(onRestore).toHaveBeenCalledWith(snapshot, "p1");
    expect(onError).toHaveBeenCalledWith("network down");
  });
});

describe("createDeferredDeleteController — flushAll (unmount / beforeunload)", () => {
  it("sends immediately without waiting for the timer", async () => {
    const { controller, fetchImpl } = make();
    controller.schedule("p1", "My post", { id: "p1", title: "My post" });
    expect(fetchImpl).not.toHaveBeenCalled();
    controller.flushAll();
    await Promise.resolve();
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it("flushes every pending id, not just the most recent", async () => {
    const { controller, fetchImpl } = make();
    controller.schedule("p1", "A", { id: "p1", title: "A" });
    controller.schedule("p2", "B", { id: "p2", title: "B" });
    controller.flushAll();
    await Promise.resolve();
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });
});

describe("createDeferredDeleteController — stacking + most-recent tracking", () => {
  it("mostRecentId is the last scheduled id, and undoing it leaves the rest pending", () => {
    const { controller } = make();
    controller.schedule("p1", "A", { id: "p1", title: "A" });
    controller.schedule("p2", "B", { id: "p2", title: "B" });
    expect(controller.mostRecentId()).toBe("p2");
    expect(controller.undo("p2")).toBe(true);
    expect(controller.isPending("p1")).toBe(true);
    expect(controller.isPending("p2")).toBe(false);
    expect(controller.mostRecentId()).toBe("p1");
  });

  it("the displayed list drops an id the instant its commit starts sending", async () => {
    const { controller, clock, onListChange } = make();
    controller.schedule("p1", "A", { id: "p1", title: "A" });
    onListChange.mockClear();
    clock.advance(PLANNER_UNDO_MS);
    await Promise.resolve();
    // The most recent onListChange call must no longer include p1 — it's
    // committing (unstoppable), even though the fetch hasn't settled yet.
    const lastCall = onListChange.mock.calls.at(-1)?.[0];
    expect(lastCall.some((item: { id: string }) => item.id === "p1")).toBe(
      false,
    );
  });
});
