/**
 * MONEY GUARD — `PostTarget.viewCount` must stay WRITE-DEAD.
 *
 * lib/pay-cycle-service.ts pays on `PlatformPost.viewCount` and falls back to
 * `PostTarget.viewCount` when a target never minted a PlatformPost row. Until
 * 2026-08-25 `PATCH /api/targets/[id]` let ANY creator set that fallback field
 * to ANY number on their own target — self-served pay, and it skipped the
 * view-freeze window as well, because the freeze only ever gates
 * `PlatformPost.viewCount` through the sync.
 *
 * Measured on production 2026-08-25, before the deletion: of 8,303 PostTarget
 * rows exactly TWO carried a non-zero `viewCount`, and both were `qa-862-*` QA
 * fixtures whose creator has no pay-cycle entry. ZERO real rows depend on the
 * fallback, and the PATCH route was the only writer of the column anywhere in
 * the app — its single UI caller (`handleUpdateViews` in
 * app/campaigns/[id]/page.tsx) was dead code that nothing rendered.
 *
 * So the fix is a deletion at the WRITE end, which leaves the documented
 * legacy read fallback intact for genuinely unlinked targets. These two cases
 * keep it that way.
 */
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, it, expect } from "vitest";

const REPO_ROOT = process.cwd();

/** Every non-test .ts/.tsx under the given roots. */
function collectSources(dir: string, out: string[] = []): string[] {
  if (!existsSync(dir)) return out;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const abs = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === "__tests__" || entry.name === "node_modules") continue;
      collectSources(abs, out);
    } else if (
      entry.isFile() &&
      /\.tsx?$/.test(entry.name) &&
      !/\.test\.tsx?$/.test(entry.name)
    ) {
      out.push(abs);
    }
  }
  return out;
}

const SOURCES = ["app", "lib", "worker", "scripts"].flatMap((d) =>
  collectSources(join(REPO_ROOT, d)),
);

describe("PostTarget.viewCount has no writer (creators cannot set their own paid views)", () => {
  it("finds a realistic number of source files (guards against a broken walk)", () => {
    expect(SOURCES.length).toBeGreaterThan(500);
  });

  it("the creator-writable PATCH /api/targets/[id] route stays deleted", () => {
    expect(existsSync(join(REPO_ROOT, "app", "api", "targets"))).toBe(false);
  });

  it("no source file writes viewCount through a postTarget mutation", () => {
    // ponytail: a windowed text scan, not a TS AST walk — it catches the shape
    // the deleted route used (`postTarget.update({ ... viewCount ... })`) and
    // any literal reintroduction of it. A write assembled into a variable far
    // from the call site would slip past; upgrade to ts-morph if that ever
    // happens. It is deliberately cheap because the real fix is the deletion.
    const MUTATORS = /\b(?:tx|prisma|db)\.postTarget\.(?:update|updateMany|upsert|create|createMany)\s*\(/g;
    const offenders: string[] = [];
    for (const abs of SOURCES) {
      const src = readFileSync(abs, "utf8");
      if (!src.includes("postTarget.")) continue;
      for (const m of src.matchAll(MUTATORS)) {
        // Look at the call's payload: from the call site to the next blank
        // line-with-`});` is unreliable, so take a generous fixed window.
        const window = src.slice(m.index ?? 0, (m.index ?? 0) + 1200);
        if (/\bviewCount\s*:/.test(window)) {
          const line = src.slice(0, m.index ?? 0).split("\n").length;
          offenders.push(`${abs.slice(REPO_ROOT.length + 1)}:${line}`);
        }
      }
    }
    expect(
      offenders,
      "A write to PostTarget.viewCount reopens the self-served-pay hole. " +
        "Either drop the write, or DELETE the `?? target.viewCount` fallback " +
        "in lib/pay-cycle-service.ts so pay stops reading the field:\n" +
        offenders.join("\n"),
    ).toEqual([]);
  });

  it("pay still reads PlatformPost.viewCount first", () => {
    // Cheap tripwire: if the source-of-truth read is ever reordered so the
    // legacy field wins, this guard's whole premise is void.
    const src = readFileSync(join(REPO_ROOT, "lib", "pay-cycle-service.ts"), "utf8");
    expect(src).toContain("viewCount: row?.viewCount ?? target.viewCount ?? 0");
    // And the file must not be silently made to depend on the deleted route.
    expect(statSync(join(REPO_ROOT, "lib", "pay-cycle-service.ts")).isFile()).toBe(true);
  });
});
