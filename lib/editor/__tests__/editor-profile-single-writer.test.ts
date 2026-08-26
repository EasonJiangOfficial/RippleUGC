/**
 * `lib/editor/provisioning.ts` is the ONLY file allowed to WRITE
 * `EditorProfile`.
 *
 * The rule is deliberately CRUDE — no file outside that module may call
 * create/update/upsert/delete on the table at all. A guard that tried to
 * separate "access field" from "harmless preference field" is a guard somebody
 * out-clevers later by adding `status` to the harmless list. If this goes red,
 * the fix is to route the write through the audited module, not to widen the
 * allowlist. READS are unrestricted.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { describe, it, expect } from "vitest";

const REPO_ROOT = process.cwd();
const SCAN_DIRS = ["app", "lib", "components", "worker"];
const ALLOWED = "lib/editor/provisioning.ts";
const WRITE = /editorProfile\s*\.\s*(create|createMany|update|updateMany|upsert|delete|deleteMany)\b/;

function collect(dir: string): string[] {
  const out: string[] = [];
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const entry of entries) {
    const abs = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === "node_modules" || entry.name === "__tests__") continue;
      out.push(...collect(abs));
    } else if (/\.(ts|tsx)$/.test(entry.name)) {
      out.push(relative(REPO_ROOT, abs).split(sep).join("/"));
    }
  }
  return out;
}

const files = SCAN_DIRS.flatMap((d) => collect(join(REPO_ROOT, d)));

describe("EditorProfile has exactly one writer", () => {
  it("scans a realistic number of source files (guards against a broken walk)", () => {
    expect(files.length).toBeGreaterThan(200);
  });

  it("no file outside lib/editor/provisioning.ts writes editorProfile", () => {
    const offenders = files.filter(
      (f) => f !== ALLOWED && WRITE.test(readFileSync(join(REPO_ROOT, f), "utf8")),
    );
    expect(offenders).toEqual([]);
  });

  it("the allowed writer really does write it (the guard is not vacuous)", () => {
    expect(WRITE.test(readFileSync(join(REPO_ROOT, ALLOWED), "utf8"))).toBe(true);
  });
});
