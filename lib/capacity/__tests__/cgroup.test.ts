import { describe, it, expect } from "vitest";
import { cpuSetCount, readCgroupSnapshot, cgroupMetrics } from "../cgroup";
const files = (overrides: Record<string, string> = {}) => async (path: string) => {
  const all: Record<string, string> = { "/proc/self/cgroup": "0::/worker\n", "/sys/fs/cgroup/worker/cpu.max": "800000 100000", "/sys/fs/cgroup/worker/cpu.stat": "usage_usec 1000000", "/sys/fs/cgroup/worker/cpuset.cpus.effective": "2", "/sys/fs/cgroup/worker/memory.max": "1000", "/sys/fs/cgroup/worker/memory.current": "850", ...overrides };
  if (!(path in all)) throw new Error("missing"); return all[path];
};
describe("container allocation measurements", () => {
  it("uses the tighter effective cpuset, never the host processor count", async () => {
    expect(await readCgroupSnapshot(0, files())).toMatchObject({ cpuCores: 1, memoryLimit: 1000, memoryBytes: 850 });
    expect(cpuSetCount("0-3,6,8-9")).toBe(7);
    expect(cpuSetCount("2-1")).toBeNull(); expect(cpuSetCount("0-2,2")).toBeNull();
  });
  it("can measure finite cpuset without quota and reports absent memory allocation unknown", async () => {
    const s = await readCgroupSnapshot(0, files({ "/sys/fs/cgroup/worker/cpu.max": "max 100000", "/sys/fs/cgroup/worker/memory.max": "max" }));
    expect(s.cpuCores).toBe(1); expect(s.memoryLimit).toBeNull();
    expect(cgroupMetrics(s)[0].used).toBeNull();
  });
  it("uses tighter parent limit and the parent's matching usage counter", async () => {
    const s = await readCgroupSnapshot(0, files({ "/sys/fs/cgroup/cpu.max": "50000 100000", "/sys/fs/cgroup/cpu.stat": "usage_usec 2000000", "/sys/fs/cgroup/memory.max": "500", "/sys/fs/cgroup/memory.current": "450" }));
    expect(s).toMatchObject({ cpuCores: .5, cpuUsec: 2_000_000, memoryLimit: 500, memoryBytes: 450 });
  });
  it("CPU needs a same-domain delta and rejects reset counters, changed allocation and old baseline", async () => {
    const a = await readCgroupSnapshot(0, files());
    const b = { ...a, at: 300_000, cpuUsec: 271_000_000 };
    expect(cgroupMetrics(b, a)[0].used).toBe(.9);
    for (const changed of [{ cpuSource: "new-container" }, { cpuUsec: 0 }, { cpuCores: 2 }, { at: 999_999 }]) expect(cgroupMetrics({ ...b, ...changed }, a)[0].used).toBeNull();
  });
  it("unsupported/malformed hierarchy is unknown, not zero or host fallback", async () => {
    for (const membership of ["1:cpu:/x", "0::/../../host", "garbage"]) expect((await readCgroupSnapshot(0, files({ "/proc/self/cgroup": membership }))).cpuCores).toBeNull();
  });
});
