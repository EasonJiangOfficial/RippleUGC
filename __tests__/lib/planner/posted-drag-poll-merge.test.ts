/**
 * Regression for the "posted cards can't be dragged back" bug.
 *
 * Removing the client-side POSTED drag guard lets a published card be dragged
 * into another phase, but the 15s /api/posts poll returns that row with
 * creativePhase=null (status PUBLISHED → derivedStage POSTED). The fix holds
 * the row id in `pendingPhase` during the PATCH so `mergeWithPending` keeps the
 * local (dragged) phase instead of snapping it back to Posted. These tests pin
 * that merge contract — the exact behavior the drag path now relies on.
 */
import { describe, it, expect } from "vitest";
import { mergeWithPending } from "@/lib/planner/creative-phase-picker";

type Row = {
  id: string;
  status: string;
  creativePhase: "NOT_STARTED" | "FILMING" | "EDITING" | "FEEDBACK" | "POSTED" | null;
};

describe("mergeWithPending — posted card dragged out stays out while pending", () => {
  it("keeps the locally-dragged phase for a PUBLISHED row that the poll still reports as null", () => {
    const incoming: Row[] = [{ id: "p1", status: "PUBLISHED", creativePhase: null }];
    const local: Row[] = [{ id: "p1", status: "PUBLISHED", creativePhase: "FILMING" }];
    const pending = new Map<string, Row["creativePhase"]>([["p1", "FILMING"]]);

    const merged = mergeWithPending(incoming, local, pending as never);
    expect(merged[0].creativePhase).toBe("FILMING"); // NOT snapped back to POSTED
  });

  it("once the id is no longer pending, the server value wins (move has persisted)", () => {
    // After the PATCH resolves the server returns the new phase; with the id
    // cleared from pending the poll value is authoritative again.
    const incoming: Row[] = [{ id: "p1", status: "PUBLISHED", creativePhase: "FILMING" }];
    const local: Row[] = [{ id: "p1", status: "PUBLISHED", creativePhase: "FILMING" }];
    const merged = mergeWithPending(incoming, local, new Map() as never);
    expect(merged[0].creativePhase).toBe("FILMING");
  });

  it("does not touch rows that are not pending", () => {
    const incoming: Row[] = [{ id: "p2", status: "PUBLISHED", creativePhase: null }];
    const local: Row[] = [{ id: "p2", status: "PUBLISHED", creativePhase: "EDITING" }];
    const merged = mergeWithPending(incoming, local, new Map() as never);
    expect(merged[0].creativePhase).toBe(null); // server wins when not pending
  });
});
