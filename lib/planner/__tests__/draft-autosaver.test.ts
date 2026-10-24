import { describe, it, expect, vi } from "vitest";
import { createDraftAutosaver } from "@/lib/planner/draft-autosaver";

/** Manual clock: collect scheduled callbacks; advance() fires the due ones. */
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

function mockFetch() {
  // Typed to `fetch`'s call signature so `mock.calls[i]` is the real
  // [input, init?] tuple — a bare `vi.fn(async () => …)` infers a zero-arg
  // signature, so `calls[i][0]`/`[i][1]` would be indexing an empty tuple.
  return vi.fn(
    async (_input: RequestInfo | URL, _init?: RequestInit) =>
      ({ ok: true }) as Response,
  );
}
const bodyOf = (f: ReturnType<typeof mockFetch>, i = 0) =>
  JSON.parse((f.mock.calls[i][1] as RequestInit).body as string);

function make(overrides: Record<string, unknown> = {}) {
  const clock = manualClock();
  const fetchImpl = mockFetch();
  const saver = createDraftAutosaver({
    postId: "p1",
    enabled: true,
    fetchImpl,
    debounceMs: 500,
    setTimeoutImpl: clock.setTimeoutImpl,
    clearTimeoutImpl: clock.clearTimeoutImpl,
    ...overrides,
  });
  return { saver, clock, fetchImpl };
}

describe("createDraftAutosaver", () => {
  it("debounces and PATCHes only fields that differ from the baseline", () => {
    const { saver, clock, fetchImpl } = make();
    saver.setBaseline({
      description: "a",
      script: null,
      hashtags: null,
      campaignId: null,
    });
    saver.queueSave({
      description: "a",
      script: "s1",
      hashtags: null,
      campaignId: null,
    });
    saver.queueSave({
      description: "a",
      script: "s12",
      hashtags: null,
      campaignId: null,
    });
    expect(fetchImpl).not.toHaveBeenCalled();
    clock.advance(500);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(fetchImpl.mock.calls[0][0]).toBe("/api/posts/p1");
    expect(bodyOf(fetchImpl)).toEqual({ script: "s12" }); // coalesced, only diff
  });

  it("does nothing when disabled or postId is null", () => {
    const a = make({ enabled: false });
    a.saver.queueSave({ description: "x" });
    a.clock.advance(1000);
    expect(a.fetchImpl).not.toHaveBeenCalled();

    const b = make({ postId: null });
    b.saver.queueSave({ description: "x" });
    b.clock.advance(1000);
    expect(b.fetchImpl).not.toHaveBeenCalled();
  });

  it("flush() sends immediately without waiting for the debounce", () => {
    const { saver, fetchImpl } = make();
    saver.queueSave({ description: "a" });
    saver.flush();
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(bodyOf(fetchImpl)).toEqual({ description: "a" });
  });

  it("setBaseline suppresses a save for fully-unchanged values", () => {
    const { saver, clock, fetchImpl } = make();
    saver.setBaseline({
      description: "hello",
      script: null,
      hashtags: null,
      campaignId: "c1",
    });
    saver.queueSave({
      description: "hello",
      script: null,
      hashtags: null,
      campaignId: "c1",
    });
    clock.advance(500);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("reverting an edit before the debounce fires cancels the save", () => {
    const { saver, clock, fetchImpl } = make();
    saver.setBaseline({ description: "a" });
    saver.queueSave({ description: "ab" }); // pending
    saver.queueSave({ description: "a" }); // reverted → no diff
    clock.advance(1000);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("dispose() flushes a pending save", () => {
    const { saver, fetchImpl } = make();
    saver.queueSave({ description: "a" });
    expect(fetchImpl).not.toHaveBeenCalled();
    saver.dispose();
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(bodyOf(fetchImpl)).toEqual({ description: "a" });
  });

  it("update() can disable autosave at runtime", () => {
    const { saver, clock, fetchImpl } = make();
    saver.update({ postId: "p1", enabled: false });
    saver.queueSave({ description: "a" });
    clock.advance(1000);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("a second change after a send PATCHes only the new diff", () => {
    const { saver, clock, fetchImpl } = make();
    saver.setBaseline({
      description: "a",
      script: null,
      hashtags: null,
      campaignId: null,
    });
    saver.queueSave({
      description: "ab",
      script: null,
      hashtags: null,
      campaignId: null,
    });
    clock.advance(500);
    expect(bodyOf(fetchImpl, 0)).toEqual({ description: "ab" });

    saver.queueSave({
      description: "ab",
      script: "s",
      hashtags: null,
      campaignId: null,
    });
    clock.advance(500);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(bodyOf(fetchImpl, 1)).toEqual({ script: "s" }); // only the new diff
  });

  it("markSaved folds a server-side write into the baseline without dropping other edits", () => {
    const { saver, clock, fetchImpl } = make();
    saver.setBaseline({ description: "", script: null, hashtags: "#a", campaignId: "c1" });
    // The creator has an unsaved script edit pending.
    saver.queueSave({ description: "", script: "mine", hashtags: "#a", campaignId: "c1" });
    // The reference attach filled the caption on the server.
    saver.markSaved({ description: "from ref" });
    expect(saver.baseline()).toEqual({
      description: "from ref",
      script: null,
      hashtags: "#a",
      campaignId: "c1",
    });
    // Mirroring the fill into the form re-queues: only the script is sent.
    saver.queueSave({ description: "from ref", script: "mine", hashtags: "#a", campaignId: "c1" });
    clock.advance(500);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(bodyOf(fetchImpl)).toEqual({ script: "mine" });
  });
});
