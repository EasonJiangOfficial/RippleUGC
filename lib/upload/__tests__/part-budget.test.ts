/**
 * The shared part budget: the cap, and — the reason it exists — the fairness.
 *
 * A plain FIFO semaphore would satisfy every "never exceeds the limit" test in
 * this file and still reproduce the reported bug exactly, because the first
 * upload's workers queue first and would win every slot forever. So the
 * fairness properties here are asserted directly, not left as a comment.
 */
import { describe, it, expect } from "vitest";
import { PartBudget, partBudget, type PartSlot } from "@/lib/upload/part-budget";
import { MAX_CONCURRENT_PARTS } from "@/lib/upload/part-plan";

/** Let every already-resolvable microtask run. */
const settle = () => new Promise((r) => setTimeout(r, 0));

describe("the shipped singleton", () => {
  it("is sized to the global part cap and starts empty", () => {
    expect(partBudget.limit).toBe(MAX_CONCURRENT_PARTS);
    expect(partBudget.inFlight).toBe(0);
    expect(partBudget.queued).toBe(0);
  });
});

describe("the cap", () => {
  it("never lets more slots be held at once than the limit, however many lanes ask", async () => {
    const budget = new PartBudget(5);
    const lanes = [budget.openLane(), budget.openLane(), budget.openLane(), budget.openLane()];

    let live = 0;
    let peak = 0;
    const held: PartSlot[] = [];

    // 4 uploads x 5 workers = the 20 simultaneous PUTs the old code asked for.
    // Nothing is released, so only the winners ever resolve — hence no `await`
    // on the whole set, which would simply never settle.
    for (const lane of lanes) {
      for (let n = 0; n < 5; n++) {
        void lane.acquire().then((slot) => {
          if (!slot) return;
          live++;
          peak = Math.max(peak, live);
          held.push(slot);
        });
      }
    }
    await settle();

    expect(peak).toBe(5);
    expect(budget.inFlight).toBe(5);
    // The other 15 are queued in OUR scheduler, not in the browser's socket
    // pool where they would be invisible and unorderable.
    expect(budget.queued).toBe(15);

    // Releasing hands each slot straight to a queued waiter, so the ceiling is
    // held continuously rather than only at the start.
    for (const slot of held) slot.release();
    await settle();
    expect(budget.inFlight).toBe(5);
    expect(budget.queued).toBe(10);
  });

  it("hands a released slot straight to the next waiter", async () => {
    const budget = new PartBudget(1);
    const lane = budget.openLane();
    const first = await lane.acquire();
    const second = lane.acquire();

    expect(budget.inFlight).toBe(1);
    first!.release();
    expect(await second).not.toBeNull();
    expect(budget.inFlight).toBe(1);
  });

  it("treats a double release as one — a slot cannot be handed back twice", async () => {
    const budget = new PartBudget(2);
    const lane = budget.openLane();
    const slot = (await lane.acquire())!;
    slot.release();
    slot.release();
    expect(budget.inFlight).toBe(0);
  });
});

describe("a single upload is not slowed down", () => {
  it("gives one lane the entire budget when nothing else is running", async () => {
    const budget = new PartBudget(MAX_CONCURRENT_PARTS);
    const lane = budget.openLane();
    const slots = await Promise.all(
      Array.from({ length: MAX_CONCURRENT_PARTS }, () => lane.acquire()),
    );
    expect(slots.every((s) => s !== null)).toBe(true);
    expect(lane.held).toBe(MAX_CONCURRENT_PARTS);
  });
});

describe("fairness — the four-file case", () => {
  /**
   * WHAT FAIRNESS CAN AND CANNOT DO, stated as a test rather than a claim.
   *
   * An already-running PUT is never revoked — killing it would throw away the
   * bytes already sent. So the first upload legitimately holds the whole budget
   * for as long as it takes its in-flight parts to land, and the rebalance
   * happens on RELEASE. The bound this asserts is that it costs at most
   * `limit` part completions, not the rest of the first file.
   */
  it("rebalances to every waiting upload within one round of part completions", async () => {
    const budget = new PartBudget(5);
    const lanes = Array.from({ length: 4 }, () => budget.openLane());
    const granted = [0, 0, 0, 0];

    // Upload 1 starts alone and takes the whole budget — correct, since at that
    // moment nothing else is running.
    const firstSlots = await Promise.all(Array.from({ length: 5 }, () => lanes[0].acquire()));
    expect(lanes[0].held).toBe(5);

    // Uploads 2-4 start. Every one of their workers queues behind a full budget,
    // which is the 0% / 0% / 0% moment from the bug report.
    lanes.slice(1).forEach((lane, offset) => {
      for (let n = 0; n < 5; n++) {
        void lane.acquire().then((s) => s && granted[offset + 1]++);
      }
    });
    await settle();
    expect(lanes.map((l) => l.held)).toEqual([5, 0, 0, 0]);

    // Upload 1's workers now behave like real workers: finish a part, ask for
    // the next one. Under FIFO each would immediately reclaim its own slot and
    // uploads 2-4 would stay at zero for the whole file.
    for (const slot of firstSlots) {
      slot!.release();
      void lanes[0].acquire().then((s) => s && granted[0]++);
    }
    await settle();

    const held = lanes.map((l) => l.held);
    expect(held.reduce((a, b) => a + b, 0)).toBe(5);
    // THE ASSERTION THE WHOLE CHANGE IS FOR: after five part completions —
    // one round of the budget — nobody is at zero and nobody is hoarding.
    expect(Math.min(...held)).toBeGreaterThanOrEqual(1);
    expect(Math.max(...held) - Math.min(...held)).toBeLessThanOrEqual(1);
  });

  it("keeps rotating as parts finish — no lane monopolises the budget over time", async () => {
    const budget = new PartBudget(5);
    const lanes = Array.from({ length: 4 }, () => budget.openLane());
    const completed = [0, 0, 0, 0];
    /** The other lanes' totals at the instant the first lane finishes its work. */
    let atFirstFinish: number[] | null = null;

    // Each lane wants 10 equal-cost parts, so any divergence in the totals is
    // the scheduler's doing and not the workload's.
    await Promise.all(
      lanes.flatMap((lane, i) =>
        Array.from({ length: 10 }, async () => {
          const slot = await lane.acquire();
          if (!slot) return;
          await settle();
          completed[i]++;
          if (completed[i] === 10 && atFirstFinish === null) atFirstFinish = [...completed];
          slot.release();
        }),
      ),
    );

    expect(completed).toEqual([10, 10, 10, 10]);
    expect(budget.inFlight).toBe(0);

    const [winner, ...rest] = atFirstFinish!;
    expect(winner).toBe(10);
    // Lane 0 asked first and so banked one full budget of parts while it was
    // genuinely the only thing running — that head start is correct, and is not
    // what this asserts. What must not happen is the head start COMPOUNDING.
    // The three lanes that started together are served identically...
    expect(Math.max(...rest) - Math.min(...rest)).toBeLessThanOrEqual(1);
    // ...and are around half done when the winner crosses the line, rather than
    // on zero. Measured: 5 with round-robin tie-breaking, 3 with FIFO.
    expect(Math.min(...rest)).toBeGreaterThanOrEqual(4);
  });

  it("lets a late upload in without waiting for the running one to finish", async () => {
    const budget = new PartBudget(5);
    const early = budget.openLane();
    const late = budget.openLane();

    // The early upload is already saturating the budget.
    const earlySlots = await Promise.all(Array.from({ length: 5 }, () => early.acquire()));
    expect(early.held).toBe(5);

    // A second upload starts and queues. Under FIFO it would now wait for all
    // five of the early upload's parts AND everything the early upload queues
    // behind them.
    let lateGrants = 0;
    for (let n = 0; n < 5; n++) void late.acquire().then((s) => s && lateGrants++);
    for (let n = 0; n < 5; n++) void early.acquire().then((s) => s && s.release());

    // One early part lands.
    earlySlots[0]!.release();
    await settle();

    // The freed slot went to the NEW upload, even though five of the early
    // upload's waiters were queued ahead of it.
    expect(lateGrants).toBe(1);
  });
});

describe("cancellation", () => {
  it("resolves null immediately for a signal that already fired, and takes no slot", async () => {
    const budget = new PartBudget(5);
    const lane = budget.openLane();
    const controller = new AbortController();
    controller.abort();

    expect(await lane.acquire(controller.signal)).toBeNull();
    expect(budget.inFlight).toBe(0);
    expect(budget.queued).toBe(0);
  });

  it("drops a QUEUED waiter the instant its upload is cancelled, without waiting for the slot", async () => {
    const budget = new PartBudget(1);
    const busy = budget.openLane();
    const cancelled = budget.openLane();
    const controller = new AbortController();

    // The budget is fully held by an upload whose part never finishes — the
    // real "hit X while three files are queued behind the first" shape.
    const heldForever = (await busy.acquire())!;

    let resolved: PartSlot | null | "pending" = "pending";
    void cancelled.acquire(controller.signal).then((s) => {
      resolved = s;
    });
    await settle();
    expect(resolved).toBe("pending");
    expect(budget.queued).toBe(1);

    controller.abort();
    await settle();

    // Resolved null WITHOUT `heldForever` ever being released: the abort is not
    // gated on the other upload's in-flight part.
    expect(resolved).toBeNull();
    expect(budget.queued).toBe(0);
    expect(budget.inFlight).toBe(1);

    heldForever.release();
    expect(budget.inFlight).toBe(0);
  });

  it("does not strand the slot a cancelled waiter would have taken", async () => {
    const budget = new PartBudget(1);
    const cancelled = budget.openLane();
    const other = budget.openLane();
    const controller = new AbortController();
    const holder = (await cancelled.acquire())!;

    const dropped = cancelled.acquire(controller.signal);
    const wanted = other.acquire();
    await settle();

    controller.abort();
    expect(await dropped).toBeNull();

    // The slot the cancelled waiter was next in line for goes to the survivor.
    holder.release();
    expect(await wanted).not.toBeNull();
    expect(budget.inFlight).toBe(1);
  });
});

describe("construction", () => {
  it("refuses a nonsensical limit rather than silently serialising or deadlocking", () => {
    expect(() => new PartBudget(0)).toThrow(/positive integer/);
    expect(() => new PartBudget(-1)).toThrow(/positive integer/);
    expect(() => new PartBudget(2.5)).toThrow(/positive integer/);
  });
});
