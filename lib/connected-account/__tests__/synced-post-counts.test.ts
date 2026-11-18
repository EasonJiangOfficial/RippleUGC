/**
 * countSyncedPosts: the bounded replacement for
 * `_count: { select: { platformPosts: true } }` (2026-11-16 audit, finding R1).
 *
 * The relation count compiled to a GROUP BY over every user's PlatformPost
 * rows: 5,089 buffers and 165 ms mean per call in production. The measured
 * effect of this read is in docs/perf/DATA-ARCHITECTURE-AUDIT-2026-11-16.md.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import { walkFiles } from "@/__tests__/helpers/walk-files";

const mockGroupBy = vi.hoisted(() => vi.fn());
vi.mock("@/lib/prisma", () => ({
  prisma: { platformPost: { groupBy: (...a: unknown[]) => mockGroupBy(...a) } },
}));

import { countSyncedPosts } from "@/lib/connected-account/synced-post-counts";

beforeEach(() => vi.clearAllMocks());

describe("countSyncedPosts", () => {
  it("counts only the accounts asked for, in one grouped read", async () => {
    mockGroupBy.mockResolvedValue([
      { connectedAccountId: "a1", _count: { _all: 51 } },
      { connectedAccountId: "a3", _count: { _all: 2 } },
    ]);

    const counts = await countSyncedPosts(["a1", "a2", "a3"]);

    expect(mockGroupBy).toHaveBeenCalledTimes(1);
    expect(mockGroupBy).toHaveBeenCalledWith({
      by: ["connectedAccountId"],
      where: { connectedAccountId: { in: ["a1", "a2", "a3"] } },
      _count: { _all: true },
    });
    expect(counts.get("a1")).toBe(51);
    expect(counts.get("a3")).toBe(2);
    // No posts means no row from Postgres; callers read `?? 0`.
    expect(counts.has("a2")).toBe(false);
  });

  it("asks the database nothing for an empty roster", async () => {
    expect((await countSyncedPosts([])).size).toBe(0);
    expect(mockGroupBy).not.toHaveBeenCalled();
  });
});

describe("no relation _count over PlatformPost anywhere in the app", () => {
  it("app/, lib/ and worker/ never select `_count.platformPosts`", () => {
    const root = path.resolve(__dirname, "../../..");
    const offenders = ["app", "lib", "worker"]
      .flatMap((dir) => walkFiles(path.join(root, dir)))
      .filter((f) => /\.tsx?$/.test(f) && !f.includes("__tests__"))
      // Comments may name the pattern; only code may not use it.
      .filter((f) =>
        /_count:\s*\{\s*select:\s*\{[^}]*\bplatformPosts\b/.test(
          readFileSync(f, "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/[^\n]*/g, ""),
        ),
      )
      .map((f) => path.relative(root, f));

    expect(
      offenders,
      "These files count PlatformPost rows through a relation `_count`, which " +
        "scans every user's posts on each call. Use countSyncedPosts(accountIds).",
    ).toEqual([]);
  });
});
