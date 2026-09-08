// @vitest-environment jsdom
/**
 * A REFUND IS A BALANCE CHANGE, AND THE RAIL HAS TO HEAR ABOUT IT.
 *
 * Owner, 2026-09-06, deleting a boosted post with the planner row's X:
 * *"I delted the video row with the x and it didnt reufnd me the credits"*, then
 * *"when I refreshed it did but it should be live"*.
 *
 * It HAD refunded. From their own database, the two rows for one post id:
 *
 *   04:01:27  DEBIT   PREMIUM_POST  -2.00  balanceAfter 498.00
 *   04:46:42  REFUND                +2.00  balanceAfter 500.00
 *
 * The money was right both times and the READOUT was stale both times. The
 * spend half was fixed hours earlier and the refund half was knowingly left out
 * of that diff; the owner hit it within the hour. This is the test that stops it
 * being left out again.
 *
 * ⚠️ IT GUARDS THE DEFERRED PATH SPECIFICALLY. The planner's X does not delete
 * on click: it holds the row for a 5s undo window and only then fires
 * `DELETE /api/posts/[id]` from the commit. So the announcement belongs at the
 * COMMIT, not at the click — announcing on click would tell every rail the
 * balance moved for a delete the creator is still able to undo.
 */
import { describe, it, expect, vi, afterEach } from "vitest";
import { CREDITS_CHANGED_EVENT } from "@/components/credits/credits-changed";
import { createDeferredDeleteController } from "@/lib/planner/deferred-delete";

type Snap = { id: string };
const SNAPSHOT: Snap = { id: "p1" };

/** Drives the undo window by hand: no real clock, no waiting 5 seconds. */
function harness(ok: boolean) {
  let fire: (() => void) | null = null;
  const fetchImpl = vi.fn().mockResolvedValue({
    ok,
    json: async () => (ok ? {} : { error: "Couldn't delete post" }),
  } as unknown as Response);
  const heard: string[] = [];
  const onChanged = () => heard.push("changed");
  window.addEventListener(CREDITS_CHANGED_EVENT, onChanged);

  const controller = createDeferredDeleteController<Snap>({
    deleteUrl: (id) => `/api/posts/${id}`,
    fetchImpl: fetchImpl as unknown as typeof fetch,
    setTimeoutImpl: (fn) => {
      fire = fn;
      return 0 as unknown as ReturnType<typeof setTimeout>;
    },
    clearTimeoutImpl: () => {
      fire = null;
    },
    onListChange: vi.fn(),
    onRestore: vi.fn(),
    onSweep: vi.fn(),
    onError: vi.fn(),
  });

  return {
    controller,
    fetchImpl,
    heard,
    /** Let the 5s window elapse, then flush the commit's promise chain. */
    async elapse() {
      fire?.();
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    },
    stop: () => window.removeEventListener(CREDITS_CHANGED_EVENT, onChanged),
  };
}

let h: ReturnType<typeof harness> | null = null;
afterEach(() => {
  h?.stop();
  h = null;
});

describe("the planner's deferred delete announces the refund", () => {
  it("partial provider cancellation refreshes credits and planner after pending guard clears", async () => {
    h = harness(false);
    h.fetchImpl.mockResolvedValue({ ok: false, json: async () => ({ error: "One target cancelled", refreshRequired: true }) });
    const refreshed = vi.fn(() => expect(h!.controller.isPending("p1")).toBe(false));
    window.addEventListener("ripple:planner-refresh", refreshed);
    try {
      h.controller.schedule("p1", "New video", SNAPSHOT);
      await h.elapse();
      expect(h.heard).toEqual(["changed"]); expect(refreshed).toHaveBeenCalledTimes(1);
    } finally { window.removeEventListener("ripple:planner-refresh", refreshed); }
  });
  it("says nothing while the row is still undoable, then announces on success", async () => {
    h = harness(true);
    h.controller.schedule("p1", "New video", SNAPSHOT);
    expect(h.fetchImpl, "the DELETE is HELD for the undo window").not.toHaveBeenCalled();
    expect(h.heard, "and nothing is announced for a delete that may be undone").toEqual(
      [],
    );

    await h.elapse();

    expect(h.fetchImpl).toHaveBeenCalledTimes(1);
    expect(h.heard, "the refund reaches every mounted readout").toEqual(["changed"]);
  });

  it("stays SILENT when the server refuses — nothing was refunded", async () => {
    // A boosted post inside its 3-hour freeze answers 409 and KEEPS its charge.
    // Announcing there would make every rail re-fetch a balance that never moved,
    // and would train the next reader to fire the event before checking `ok`.
    h = harness(false);
    h.controller.schedule("p1", "New video", SNAPSHOT);
    await h.elapse();

    expect(h.fetchImpl).toHaveBeenCalledTimes(1);
    expect(h.heard).toEqual([]);
  });

  it("never announces for a delete the creator undid", async () => {
    h = harness(true);
    h.controller.schedule("p1", "New video", SNAPSHOT);
    expect(h.controller.undo("p1")).toBe(true);
    await h.elapse();

    expect(h.fetchImpl, "an undone delete never reaches the server").not.toHaveBeenCalled();
    expect(h.heard).toEqual([]);
  });
});
