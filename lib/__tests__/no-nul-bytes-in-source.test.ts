import { describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";

/**
 * Guards against a defect class that has bitten this repo three times: a raw
 * 0x00 (NUL) byte embedded in a TypeScript/JS/JSON/etc. source string or
 * template literal.
 *
 * A raw NUL is invisible in most editors but:
 *   - makes `file(1)` classify the file as `data` instead of text,
 *   - makes `grep` silently SKIP the entire file (no error, no warning —
 *     a false negative that has previously hidden real matches from an
 *     audit),
 *   - makes `git diff`/`git blame` treat the file as binary.
 *
 * This test enumerates every TRACKED source file (via `git ls-files -z`, so
 * filenames with embedded newlines can't corrupt the list) and asserts none
 * of them contain a raw NUL byte. Legitimate binary assets (images, zips,
 * 3D models, etc.) are excluded by restricting to source-code extensions,
 * not by grep — grep is exactly what silently misses these files.
 */

// Resolve the repo root via git itself so this test is correct regardless of
// vitest's cwd (root vitest run vs. a scoped/sub-package invocation).
const REPO_ROOT = execFileSync("git", ["rev-parse", "--show-toplevel"], {
  encoding: "utf8",
}).trim();

const SOURCE_EXTENSIONS = new Set([
  ".ts",
  ".tsx",
  ".js",
  ".jsx",
  ".mjs",
  ".cjs",
  ".json",
  ".css",
  ".md",
  ".sql",
  ".prisma",
]);

function listTrackedSourceFiles(): string[] {
  // `-z` NUL-delimits the output so we split on NUL instead of newline —
  // required for correctness in general, and darkly appropriate here since
  // the whole point of this test is not trusting newline-based tooling.
  const raw = execFileSync("git", ["ls-files", "-z"], {
    cwd: REPO_ROOT,
    encoding: "buffer",
    maxBuffer: 64 * 1024 * 1024,
  });
  const paths = raw
    .toString("utf8")
    .split("\0")
    .filter((p) => p.length > 0);
  return paths.filter((p) => SOURCE_EXTENSIONS.has(path.extname(p)));
}

function findNulOffenders(files: string[]): string[] {
  const offenders: string[] = [];
  for (const relPath of files) {
    const abs = path.join(REPO_ROOT, relPath);
    let buf: Buffer;
    try {
      buf = readFileSync(abs);
    } catch {
      // Tracked-but-deleted-in-worktree (e.g. mid-rebase) — not this test's
      // concern.
      continue;
    }
    const idx = buf.indexOf(0);
    if (idx === -1) continue;

    // Report file path AND line number so the failure is actionable.
    const before = buf.subarray(0, idx).toString("utf8");
    const line = before.split("\n").length;
    offenders.push(`${relPath}:${line}`);
  }
  return offenders;
}

describe("no raw NUL bytes in tracked source files", () => {
  it("is non-vacuous: finds at least one tracked source file to check", () => {
    const files = listTrackedSourceFiles();
    expect(files.length).toBeGreaterThan(100);
  });

  it("contains no raw 0x00 bytes in any tracked source file", () => {
    const files = listTrackedSourceFiles();
    const offenders = findNulOffenders(files);
    if (offenders.length > 0) {
      throw new Error(
        `Found raw NUL (0x00) byte(s) in tracked source file(s):\n` +
          offenders.map((o) => `  - ${o}`).join("\n") +
          `\n\nA raw NUL makes file(1) classify the file as "data", makes grep ` +
          `silently skip it, and makes git treat it as binary. Replace the byte ` +
          `with the two-character escape "\\u0000" (or "\\x00" in a regex) — ` +
          `same runtime string/byte value, but visible to every text tool.`,
      );
    }
    expect(offenders).toEqual([]);
  });
});
