import { describe, it, expect } from "vitest";
import { advanceRuntimeState, resourceMetric } from "../runtime-state";
const metric = (used: number | null) => resourceMetric("cpu", "CPU", used, 100);
const tick = (used: number | null, previous?: ReturnType<typeof advanceRuntimeState>, at = 300_000) => advanceRuntimeState(previous, metric(used), at);
describe("sustained runtime pressure", () => {
  it("warns at exactly 70%, escalates at 85%, and recovers only twice below 60%", () => {
    let s = tick(70); expect(s.pressure).toBeNull();
    s = tick(70, s, 600_000); expect(s.pressure).toBe("warn");
    s = tick(85, s, 900_000); expect(s.pressure).toBe("warn");
    s = tick(85, s, 1_200_000); expect(s.pressure).toBe("crit");
    s = tick(60, s, 1_500_000); expect(s.pressure).toBe("crit");
    s = tick(59, s, 1_800_000); expect(s.pressure).toBe("crit");
    s = tick(59, s, 2_100_000); expect(s.pressure).toBeNull();
  });
  it("does not manufacture sustained pressure from duplicate, backwards, or widely separated ticks", () => {
    const s = tick(90);
    expect(tick(90, s, 300_001).crit).toBe(1);
    expect(tick(90, s, 200_000).crit).toBe(1);
    expect(tick(90, s, 2_000_000).pressure).toBeNull();
  });
  it("unreadable values never clear pressure and need two readable samples to close visibility gap", () => {
    let s = tick(90, tick(90), 600_000);
    s = tick(null, s, 900_000); s = tick(null, s, 1_200_000);
    expect(s).toMatchObject({ pressure: "crit", visibilityGap: true });
    s = tick(75, s, 1_500_000); expect(s.visibilityGap).toBe(true);
    s = tick(75, s, 1_800_000); expect(s).toMatchObject({ pressure: "crit", visibilityGap: false });
  });
});
