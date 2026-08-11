/**
 * Add row must stay pressable back to back, and must not swallow a press when
 * the slot search is exhausted.
 *
 * ═══ TWO BUGS, FOUND BY A CODEX REVIEW OF MY OWN FIX ═══════════════════════
 *
 * ① THE DEAD PENDING CONTRACT.
 * The in-flight guard's key gained a third part (the resolved timestamp) so
 * consecutive Add-row presses would each get a distinct key and both land —
 * that was the fix for the owner's requirement (2026-08-10, verbatim):
 * *"when u add a new ropw it shpuldnt trigger the slideout the user should be
 * able to add new roles back to back"*. But `addRowPending` still probed the
 * OLD two-part key, so it was permanently false and the button's
 * `disabled` / `aria-busy` never fired. Its docblock still described the old
 * contract too.
 *
 * The trap is what "fixing" it would have meant: `EmptyStatusRow` wired
 * `isPending` straight to `disabled`, so repairing the key match would have
 * made the button disable itself for the duration of every request — silently
 * re-breaking the exact requirement the three-part key existed to satisfy.
 *
 * So the contract was DELETED, not repaired. Double-fire protection lives
 * entirely in the key: two events in ONE render resolve the same timestamp,
 * hence the same key, hence a de-dupe. Feedback is the optimistic row, which
 * appears immediately.
 *
 * ② THE EXHAUSTION-PATH KEY COLLISION.
 * `nextAddRowSlot` searches 09:00-23:00 over a 14-day lookahead and, when
 * every slot is taken, deliberately falls back to today 23:00 — its docblock
 * accepts the duplicate timestamp because it wants "press the button, get a
 * row" to be UNCONDITIONALLY true. But the key is built FROM that timestamp,
 * so on exactly that path a second press computed the same key and was
 * swallowed as a double-click, quietly breaking the guarantee the module
 * states. The caller now salts the key with a per-press counter there, and
 * only there.
 *
 * These are SOURCE GUARDS. Driving the real table through two in-flight adds
 * needs the full planner harness (campaigns, posts, SSE, slide-out) and the
 * thing under test is a key-construction contract, not a rendering one. Both
 * assertions were verified failing against the pre-fix code. Comments are
 * stripped before matching because the file's own prose names every symbol
 * involved.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it, expect } from "vitest";

const read = (p: string) => readFileSync(join(process.cwd(), p), "utf8");
const stripComments = (src: string) =>
  src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");

const TABLE = stripComments(read("components/posts/PostPlannerTable.tsx"));
const EMPTY_ROW = stripComments(read("components/posts/EmptyStatusRow.tsx"));

describe("Add row stays pressable back to back", () => {
  it("the Add-row button has no disabled/aria-busy state at all", () => {
    // `disabled` on this button is incompatible with back-to-back adds. The
    // prop was removed rather than left inert, so nobody can re-wire it
    // without deleting this test first.
    expect(EMPTY_ROW).not.toMatch(/\bdisabled=/);
    expect(EMPTY_ROW).not.toMatch(/aria-busy=/);
    expect(EMPTY_ROW).not.toMatch(/\bisPending\b/);
  });

  it("nothing reads a pending flag for the Add-row button any more", () => {
    // The dead reader probed `${addRowCampaignId}:${QUICK_ADD_SLOT}` — a key
    // no writer produces. Its absence is the fix.
    expect(TABLE).not.toMatch(/addRowPending/);
    expect(TABLE).not.toMatch(/pendingAdds\.has\(\s*`\$\{addRowCampaignId\}/);
  });

  it("the in-flight key still carries the resolved timestamp", () => {
    // This is what makes consecutive presses distinct. Guard-the-guard: if
    // this were dropped, test 1 would pass vacuously on a component that
    // de-dupes every Add-row press into one.
    expect(TABLE).toMatch(
      /const addKey = `\$\{campaignId\}:\$\{slotIndex\}:\$\{scheduledAtIso\}/,
    );
  });

  it("the exhausted slot path salts the key so the press is not swallowed", () => {
    // `nextAddRowSlot` promises a row on EVERY press; on the exhausted path
    // the timestamp repeats, so the key needs a per-press discriminator.
    expect(TABLE).toMatch(/dedupeSalt/);
    expect(TABLE).toMatch(
      /slot\.exhausted\s*\?\s*String\(\+\+addPressSeqRef\.current\)\s*:\s*undefined/,
    );
    // ...and ONLY there: an unconditional salt would defeat the double-fire
    // de-dupe entirely, which is the opposite failure.
    expect(TABLE).not.toMatch(/dedupeSalt:\s*String\(\+\+addPressSeqRef/);
  });
});
