/**
 * ONE COUNTING WINDOW, ONE NUMBER.
 *
 * `DEFAULT_VIEW_FREEZE_DAYS` is the platform default for how long after
 * posting a video's views keep counting — a PAY input, not a display nicety.
 * It is 14 by owner ruling (pay stack 3, PR #1092: bumped 30 -> 14 so the
 * counting window matches the default cycle-payout maturity window), it is
 * what `SiteSettings.viewFreezeDays` defaults to in the schema, and it is what
 * PayStructureForm prefills into "Freeze after (days)".
 *
 * WHY THIS GUARD EXISTS. `lib/sync/instagram-sync.ts`, `tiktok-sync.ts` and
 * `youtube-sync.ts` each declared their OWN module-local
 * `const DEFAULT_VIEW_FREEZE_DAYS = 30` and used it as the final fallback in
 * `resolveViewFreezeDays(campaignDays, options.viewFreezeDays ?? LOCAL)`. Same
 * name, same role, a different number — and because the local value is always
 * a valid number, it PRE-EMPTED the shared 14 that `resolveViewFreezeDays`
 * already falls back to, making that shared fallback unreachable from the sync
 * paths. Reading either file in isolation gave the wrong answer about what the
 * platform default is, and the callers that pass no site value (the manual
 * per-account sync, the brand pay-cycle refresh-views route, and the three
 * OAuth reconnect resyncs) counted views for a fortnight longer than every
 * other surface reported.
 *
 * The fix was to delete the three locals and pass `options.viewFreezeDays`
 * straight through, letting the one shared constant terminate the chain. This
 * guard stops a fourth module re-introducing the same shadow: the name may be
 * DECLARED in exactly one place. Importing it, re-exporting it (lib/view-freeze.ts
 * does) and reading it are all untouched.
 *
 * This is the same defect class as PR #1484 (six routes hand-writing a tenant
 * filter), #1487 (four doors hand-writing a campaign filter) and #1496 (an
 * identity key answered three ways): one value, several hand-written answers,
 * nothing reconciling them.
 */
import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { join, relative, sep } from "node:path";

const ROOT = process.cwd();
const SCAN_DIRS = ["lib", "app", "components", "worker"];
const SKIP_DIRS = new Set(["node_modules", ".next", "dist", "build", ".git"]);

/** The ONE file allowed to declare the constant. */
const OWNER = join("lib", "view-freeze-defaults.ts");

/** `const` / `let` / `var` DECLARATION of the name — not an import or re-export. */
const DECLARATION = /\b(?:const|let|var)\s+DEFAULT_VIEW_FREEZE_DAYS\s*(?::[^=]+)?=/;

function sourceFiles(dir: string, out: string[] = []): string[] {
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const e of entries) {
    if (e.isDirectory()) {
      if (!SKIP_DIRS.has(e.name)) sourceFiles(join(dir, e.name), out);
    } else if (/\.(ts|tsx)$/.test(e.name)) {
      out.push(join(dir, e.name));
    }
  }
  return out;
}

describe("DEFAULT_VIEW_FREEZE_DAYS is declared in exactly one place", () => {
  const files = SCAN_DIRS.flatMap((d) => sourceFiles(join(ROOT, d)));

  it("scans a non-trivial number of source files (the walk itself works)", () => {
    expect(files.length).toBeGreaterThan(100);
  });

  it("no module outside lib/view-freeze-defaults.ts declares the constant", () => {
    const offenders = files
      .map((f) => relative(ROOT, f))
      .filter((rel) => rel.split(sep).join(sep) !== OWNER)
      .filter((rel) => DECLARATION.test(readFileSync(join(ROOT, rel), "utf8")));

    expect(
      offenders,
      `These modules re-declare DEFAULT_VIEW_FREEZE_DAYS instead of importing it from ` +
        `lib/view-freeze-defaults.ts. A module-local copy SHADOWS the shared 14-day ` +
        `owner-ruled window and silently changes how long views count toward pay:\n` +
        offenders.map((o) => `  - ${o}`).join("\n"),
    ).toEqual([]);
  });

  it("lib/view-freeze-defaults.ts really does declare it, and as 14", () => {
    const src = readFileSync(join(ROOT, OWNER), "utf8");
    expect(DECLARATION.test(src)).toBe(true);
    expect(src).toMatch(/DEFAULT_VIEW_FREEZE_DAYS\s*=\s*14\s*;/);
  });

  it("every sync module terminates the chain at the shared constant", () => {
    // post-for-me.ts joined this list when the freeze was switched on there
    // (owner ruling 2026-08-24). It is the module that matters MOST: PFM
    // carries 100% of production PlatformPost rows, so a hand-written window
    // here would shadow the owner-ruled default on every real post.
    const MODULES = [
      join("lib", "sync", "instagram-sync.ts"),
      join("lib", "sync", "tiktok-sync.ts"),
      join("lib", "sync", "youtube-sync.ts"),
      join("lib", "providers", "post-for-me.ts"),
    ];
    for (const m of MODULES) {
      const src = readFileSync(join(ROOT, m), "utf8");
      expect(
        src,
        `${m} must not fall back to a hand-written window; resolveViewFreezeDays ` +
          `already ends at the shared default.`,
      ).not.toMatch(/\?\?\s*DEFAULT_VIEW_FREEZE_DAYS/);
    }
  });
});
