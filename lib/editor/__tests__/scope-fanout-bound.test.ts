/**
 * The marketplace notification fan-out has TWO bounds that must stay in step:
 *
 *   - `lib/editor/scope.ts` bounds the DB READ  (`take: LIMIT`)
 *   - `lib/editor/notifications.ts` bounds the WRITES (`MAX_RECIPIENTS`)
 *
 * The read is deliberately ONE larger than the write cap, because that extra
 * row is the only way the caller can tell "exactly at the cap" from "more than
 * the cap" and report `truncated` honestly.
 *
 * These were originally two independent literals (201 and 200). That is the
 * shape where a later edit raises one, nobody notices, and the "bounded" read
 * silently stops covering the cap it exists to serve — or worse, `truncated`
 * starts reading false while recipients are being dropped. The write cap is now
 * DERIVED from the read limit; this file is the guard that keeps it derived.
 */
import { describe, it, expect } from "vitest";

import { EDITOR_SCOPE_FANOUT_READ_LIMIT } from "@/lib/editor/scope";
import { EDITOR_FANOUT_MAX_RECIPIENTS } from "@/lib/editor/notifications";

describe("editor fan-out bounds (read limit vs write cap)", () => {
  it("reads exactly one more editor than it will ever notify", () => {
    expect(EDITOR_SCOPE_FANOUT_READ_LIMIT).toBe(
      EDITOR_FANOUT_MAX_RECIPIENTS + 1,
    );
  });

  it("both bounds are positive integers — a zero or negative bound would silently notify nobody", () => {
    for (const [name, value] of [
      ["EDITOR_SCOPE_FANOUT_READ_LIMIT", EDITOR_SCOPE_FANOUT_READ_LIMIT],
      ["EDITOR_FANOUT_MAX_RECIPIENTS", EDITOR_FANOUT_MAX_RECIPIENTS],
    ] as const) {
      expect(Number.isInteger(value), `${name} must be an integer`).toBe(true);
      expect(value, `${name} must be > 0`).toBeGreaterThan(0);
    }
  });

  it("the read limit is a real ceiling, not accidentally unbounded", () => {
    // Guards against someone "fixing" the bound by setting it to Infinity or a
    // number large enough to be meaningless — the whole point is that a request
    // on a charged creator path cannot load the entire editor table.
    expect(Number.isFinite(EDITOR_SCOPE_FANOUT_READ_LIMIT)).toBe(true);
    expect(EDITOR_SCOPE_FANOUT_READ_LIMIT).toBeLessThanOrEqual(1000);
  });
});
