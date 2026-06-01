/**
 * Contract: when the publish worker finishes a post, it advances the post's
 * `creativePhase` to POSTED — but ONLY for a live outcome (PUBLISHED or
 * PARTIALLY_PUBLISHED) — so the planner shows the post as "Posted" and moves
 * it into the posted section.
 *
 * This is an INITIAL convenience write, NOT a lock: `creativePhase` stays
 * user-editable from any status (enforced in app/api/posts/[id]/route.ts,
 * which exempts creativePhase-only PATCHes from the editable-status gate), so
 * the user can move the post back out of "Posted" afterward.
 *
 * NOTE: this reverses the earlier "the worker must never write creativePhase"
 * guard. The user explicitly requested that a video which actually posts be
 * marked POSTED automatically (while remaining changeable). Both worker publish
 * paths (the main publish loop and the publish-recovery cron) must therefore
 * advance the phase to POSTED on a live result and leave it untouched for
 * FAILED / CANCELLED outcomes.
 *
 * We assert at the source level (a static-source contract): the worker writes
 * `creativePhase`, the ONLY value it ever writes is POSTED, and every such
 * write is gated on a PUBLISHED/PARTIALLY_PUBLISHED check so a non-live outcome
 * can never advance the phase.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";

const WORKER_INDEX_PATH = path.resolve(__dirname, "..", "index.ts");

describe("worker publish path — advances creativePhase to POSTED on a live result", () => {
  const src = readFileSync(WORKER_INDEX_PATH, "utf8");

  it("advances creativePhase to POSTED when a post goes live", () => {
    expect(src).toMatch(/creativePhase:\s*"POSTED"/);
  });

  it("only ever writes the POSTED phase (never another creative stage)", () => {
    const writes = src.match(/creativePhase:\s*"([A-Z_]+)"/g) ?? [];
    expect(writes.length).toBeGreaterThan(0);
    for (const w of writes) {
      expect(w.replace(/\s+/g, " ")).toBe('creativePhase: "POSTED"');
    }
  });

  it("guards every creativePhase write behind a PUBLISHED/PARTIALLY_PUBLISHED check", () => {
    // Split on each POSTED write and assert the preceding context contains the
    // live-status guard — so FAILED / CANCELLED outcomes never advance phase.
    const GUARD =
      'finalStatus === "PUBLISHED" || finalStatus === "PARTIALLY_PUBLISHED"';
    const occurrences = src.split(/creativePhase:\s*"POSTED"/);
    // N writes → N+1 split segments; the gap before each write (segments[0..N-1])
    // must end with the guard within a short window.
    expect(occurrences.length).toBeGreaterThan(1);
    for (let i = 0; i < occurrences.length - 1; i++) {
      const preceding = occurrences[i].slice(-160);
      expect(preceding).toContain(GUARD);
    }
  });
});
