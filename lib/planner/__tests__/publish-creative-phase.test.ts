import { describe, it, expect } from "vitest";
import { creativePhaseForPublishOutcome } from "@/lib/planner/publish-creative-phase";

describe("creativePhaseForPublishOutcome", () => {
  it("maps full publish to POSTED", () => {
    expect(creativePhaseForPublishOutcome("PUBLISHED")).toBe("POSTED");
  });

  it("maps partial publish to ERROR", () => {
    expect(creativePhaseForPublishOutcome("PARTIALLY_PUBLISHED")).toBe("ERROR");
  });

  it("leaves failed/cancelled untouched", () => {
    expect(creativePhaseForPublishOutcome("FAILED")).toBeUndefined();
    expect(creativePhaseForPublishOutcome("CANCELLED")).toBeUndefined();
  });
});

// Owner, 2026-10-17: "Once a post has gone up move the post to posted status
// but dont force to be there, if the user tries to move it out that should be
// allowed". The settle write moves the phase on the status TRANSITION only.
import { writeSettledPostStatus } from "@/lib/planner/publish-creative-phase";

type Row = { id: string; status: string; creativePhase: string };
function fakeDb(row: Row) {
  const matches = (where: { id: string; status?: { not: string } }) =>
    where.id === row.id && (!where.status || row.status !== where.status.not);
  const db = {
    scheduledPost: {
      update: async ({ where, data }: { where: { id: string }; data: Partial<Row> }) => {
        if (!matches(where)) throw new Error("P2025");
        Object.assign(row, data);
        return row;
      },
      updateMany: async ({ where, data }: { where: { id: string; status?: { not: string } }; data: Partial<Row> }) => {
        if (!matches(where)) return { count: 0 };
        Object.assign(row, data);
        return { count: 1 };
      },
    },
  };
  return db as unknown as Parameters<typeof writeSettledPostStatus>[0];
}

describe("writeSettledPostStatus (the transition guard)", () => {
  it("moves the phase to POSTED once, when the post first becomes PUBLISHED", async () => {
    const row = { id: "p1", status: "PUBLISHING", creativePhase: "FEEDBACK" };
    expect(await writeSettledPostStatus(fakeDb(row), "p1", "PUBLISHED")).toBe("POSTED");
    expect(row).toEqual({ id: "p1", status: "PUBLISHED", creativePhase: "POSTED" });
  });

  it("the creator moves it to FEEDBACK: the next settle of the same status leaves FEEDBACK", async () => {
    const row = { id: "p1", status: "PUBLISHING", creativePhase: "EDITING" };
    const db = fakeDb(row);
    await writeSettledPostStatus(db, "p1", "PUBLISHED");
    row.creativePhase = "FEEDBACK"; // the creator's PATCH
    expect(await writeSettledPostStatus(db, "p1", "PUBLISHED")).toBeUndefined();
    expect(await writeSettledPostStatus(db, "p1", "PUBLISHED")).toBeUndefined();
    expect(row).toEqual({ id: "p1", status: "PUBLISHED", creativePhase: "FEEDBACK" });
  });

  it("partial publish keeps the ERROR rule on the transition, and a re-settle leaves the creator's move", async () => {
    const row = { id: "p1", status: "PUBLISHING", creativePhase: "FEEDBACK" };
    const db = fakeDb(row);
    expect(await writeSettledPostStatus(db, "p1", "PARTIALLY_PUBLISHED")).toBe("ERROR");
    expect(row.creativePhase).toBe("ERROR");
    row.creativePhase = "FILMING";
    expect(await writeSettledPostStatus(db, "p1", "PARTIALLY_PUBLISHED")).toBeUndefined();
    expect(row.creativePhase).toBe("FILMING");
    // The last account goes out later: that IS the transition to fully published.
    expect(await writeSettledPostStatus(db, "p1", "PUBLISHED")).toBe("POSTED");
    expect(row).toEqual({ id: "p1", status: "PUBLISHED", creativePhase: "POSTED" });
  });

  it("FAILED / CANCELLED write the status and never touch the phase", async () => {
    const row = { id: "p1", status: "PUBLISHING", creativePhase: "FEEDBACK" };
    expect(await writeSettledPostStatus(fakeDb(row), "p1", "FAILED")).toBeUndefined();
    expect(row).toEqual({ id: "p1", status: "FAILED", creativePhase: "FEEDBACK" });
  });
});
