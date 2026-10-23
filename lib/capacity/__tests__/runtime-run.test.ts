import { describe, it, expect, vi, beforeEach } from "vitest";
const m = vi.hoisted(() => ({ record: vi.fn(), resolve: vi.fn(), send: vi.fn(), find: vi.fn() }));
vi.mock("@/lib/prisma", () => ({ prisma: { systemAlert: { findUnique: m.find } } }));
vi.mock("@/lib/alerts/record", () => ({ recordAlert: m.record, resolveAlert: m.resolve, computeFingerprint: (...args: string[]) => args.join(":") }));
vi.mock("@/lib/email/admin-alerts", () => ({ sendCapacityWarning: m.send }));
import { runRuntimeCapacity } from "../runtime-run";
import { resourceMetric } from "../runtime-state";
const metric = (used: number | null) => resourceMetric("memory", "Memory", used, 100);
beforeEach(() => { vi.clearAllMocks(); m.find.mockResolvedValue({ id: "incident", reopenCount: 0, resolvedAt: null, severity: "WARN" }); });
describe("runtime incident delivery", () => {
  it("warning retries reuse one durable incident email key, then critical uses ONLY health digest", async () => {
    let state = await runRuntimeCapacity([metric(70)], {}, "worker:a", 300_000);
    expect(m.record).not.toHaveBeenCalled();
    state = await runRuntimeCapacity([metric(70)], state, "worker:a", 600_000);
    expect(m.send.mock.calls[0][2]).toBe("runtime:incident:0:warn");
    state = await runRuntimeCapacity([metric(70)], state, "worker:a", 900_000);
    expect(m.send.mock.calls[1][2]).toBe(m.send.mock.calls[0][2]);
    state = await runRuntimeCapacity([metric(85)], state, "worker:a", 1_200_000);
    m.send.mockClear();
    await runRuntimeCapacity([metric(85)], state, "worker:a", 1_500_000);
    expect(m.record).toHaveBeenLastCalledWith(expect.objectContaining({ severity: "CRITICAL" }));
    expect(m.send).not.toHaveBeenCalled();
  });
  it("recovery closes only the same worker metric; reopen gets a new dedupe key", async () => {
    let state = await runRuntimeCapacity([metric(70)], {}, "worker:a", 300_000);
    state = await runRuntimeCapacity([metric(70)], state, "worker:a", 600_000);
    state = await runRuntimeCapacity([metric(40)], state, "worker:a", 900_000);
    state = await runRuntimeCapacity([metric(40)], state, "worker:a", 1_200_000);
    expect(m.resolve).toHaveBeenCalledWith(expect.objectContaining({ entityId: "worker:a:memory" }));
    m.find.mockResolvedValue({ id: "incident", reopenCount: 1, resolvedAt: null, severity: "WARN" });
    state = await runRuntimeCapacity([metric(70)], state, "worker:a", 1_500_000);
    await runRuntimeCapacity([metric(70)], state, "worker:a", 1_800_000);
    expect(m.send.mock.calls.at(-1)?.[2]).toBe("runtime:incident:1:warn");
  });
  it("missing allocation files an unknown incident without claiming recovery", async () => {
    let state = await runRuntimeCapacity([metric(null)], {}, "shared", 300_000);
    state = await runRuntimeCapacity([metric(null)], state, "shared", 600_000);
    expect(m.record).toHaveBeenCalledWith(expect.objectContaining({ severity: "WARN", entityId: "shared:memory:visibility" }));
    expect(m.resolve).not.toHaveBeenCalled();
    expect(m.send.mock.calls[0][0][0]).toMatchObject({ level: "unknown", used: null });
  });
  it("does not send when alert persistence failed or a critical incident already owns delivery", async () => {
    for (const row of [null, { id: "x", resolvedAt: null, severity: "CRITICAL" }]) {
      m.find.mockResolvedValue(row); m.send.mockClear();
      const state = await runRuntimeCapacity([metric(75)], {}, "s", 300_000);
      await runRuntimeCapacity([metric(75)], state, "s", 600_000);
      expect(m.send).not.toHaveBeenCalled();
    }
  });
});
