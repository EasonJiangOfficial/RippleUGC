import { readFile } from "node:fs/promises";
import { posix } from "node:path";
import { resourceMetric, type RuntimeMetric } from "./runtime-state";

export type CgroupReader = (path: string) => Promise<string>;
export interface CgroupSnapshot { at: number; cpuSource: string | null; cpuUsec: number | null; cpuCores: number | null; memoryBytes: number | null; memoryLimit: number | null; }
const root = "/sys/fs/cgroup";
const finitePositive = (raw: string | null): number | null => { const n = Number(raw?.trim()); return raw !== null && Number.isFinite(n) && n > 0 ? n : null; };
async function optional(read: CgroupReader, path: string): Promise<string | null> { try { return await read(path); } catch { return null; } }
/** Linux cgroup v2: https://docs.kernel.org/admin-guide/cgroup-v2.html
 * Read the process hierarchy, including tighter ancestor limits. Never substitute
 * host RAM or host CPU count when a container allocation is unavailable. */
export async function readCgroupSnapshot(at: number, read: CgroupReader = path => readFile(path, "utf8")): Promise<CgroupSnapshot> {
  const snapshot: CgroupSnapshot = { at, cpuSource: null, cpuUsec: null, cpuCores: null, memoryBytes: null, memoryLimit: null };
  const membership = await optional(read, "/proc/self/cgroup");
  const relative = membership?.split("\n").find(line => line.startsWith("0::"))?.slice(3);
  if (relative === undefined || !relative.startsWith("/") || relative.split("/").includes("..")) return snapshot;
  let directory = posix.join(root, relative);
  for (let depth = 0; depth < 32; depth++) {
    const [cpuMax, cpuStat, memoryMax, memoryCurrent, cpuset] = await Promise.all([
      optional(read, `${directory}/cpu.max`), optional(read, `${directory}/cpu.stat`),
      optional(read, `${directory}/memory.max`), optional(read, `${directory}/memory.current`),
      optional(read, `${directory}/cpuset.cpus.effective`),
    ]);
    const [quota, period] = (cpuMax ?? "").trim().split(/\s+/);
    const quotaCores = finitePositive(quota) !== null && finitePositive(period) !== null ? Number(quota) / Number(period) : null;
    const setCores = cpuSetCount(cpuset);
    const cores = quotaCores === null ? setCores : setCores === null ? quotaCores : Math.min(quotaCores, setCores);
    const usage = cpuStat?.match(/^usage_usec\s+(\d+)$/m)?.[1];
    if (cores !== null && (snapshot.cpuCores === null || cores < snapshot.cpuCores)) {
      snapshot.cpuCores = cores;
      snapshot.cpuSource = directory;
      snapshot.cpuUsec = usage !== undefined && Number.isSafeInteger(Number(usage)) ? Number(usage) : null;
    }
    const limit = finitePositive(memoryMax);
    if (limit !== null && (snapshot.memoryLimit === null || limit < snapshot.memoryLimit)) {
      snapshot.memoryLimit = limit;
      const used = memoryCurrent === null ? NaN : Number(memoryCurrent.trim());
      snapshot.memoryBytes = Number.isFinite(used) && used >= 0 ? used : null;
    }
    if (directory === root) break;
    directory = posix.dirname(directory);
  }
  return snapshot;
}
export function cgroupMetrics(current: CgroupSnapshot, previous?: CgroupSnapshot): RuntimeMetric[] {
  let usedCores: number | null = null;
  const elapsed = previous ? current.at - previous.at : 0;
  if (previous && elapsed > 0 && elapsed <= 11 * 60_000 && current.cpuSource === previous.cpuSource && current.cpuCores === previous.cpuCores && current.cpuUsec !== null && previous.cpuUsec !== null && current.cpuUsec >= previous.cpuUsec) {
    usedCores = (current.cpuUsec - previous.cpuUsec) / (elapsed * 1000);
  }
  return [resourceMetric("cpu", "Worker CPU (allocated cores)", usedCores, current.cpuCores), resourceMetric("memory", "Worker memory (container allocation)", current.memoryBytes, current.memoryLimit, "bytes")];
}

/** Kernel cpuset lists contain disjoint single CPUs and inclusive ranges. */
export function cpuSetCount(raw: string | null): number | null {
  if (!raw?.trim()) return null;
  let count = 0, previousEnd = -1;
  for (const part of raw.trim().split(",")) {
    const match = /^(\d+)(?:-(\d+))?$/.exec(part);
    if (!match) return null;
    const start = Number(match[1]), end = Number(match[2] ?? match[1]);
    if (!Number.isSafeInteger(end) || start <= previousEnd || end < start) return null;
    count += end - start + 1;
    previousEnd = end;
  }
  return count > 0 ? count : null;
}
