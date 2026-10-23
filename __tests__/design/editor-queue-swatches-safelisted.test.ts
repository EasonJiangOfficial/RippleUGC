/**
 * Every editor-queue swatch colour must be safelisted.
 *
 * ═══ WHY THIS EXISTS ═══════════════════════════════════════════════════════
 * `tailwind.config.ts` scans ONLY `./app/**` and `./components/**`.
 * `lib/editor/queue.ts` defines EDITOR_QUEUE_META's `colorClass` values, and
 * `app/api/editor/dashboard/route.ts` reads them through a RUNTIME lookup
 * (`EDITOR_QUEUE_META[state].colorClass`) — so the class strings are never
 * literals in a scanned file and Tailwind's scanner cannot see them.
 *
 * The repo has been bitten by this exact mechanism twice already: the admin
 * plan badge (fixed by relocating the module) and lib/spotlight.ts's two
 * runtime-computed classes (fixed by the safelist entry above these).
 *
 * When this guard was written the two classes were NOT missing from the
 * bundle — but only by accident, which is the worse failure mode because it
 * breaks later and silently. Probed in a live browser by reading computed
 * backgroundColor off an injected node:
 *
 *   bg-slate-400  -> rgb(148,163,184)  emitted only because a TEST FIXTURE
 *                                      names it (app/api/editor/dashboard/
 *                                      __tests__/route.test.ts), which the
 *                                      ./app glob incidentally scans
 *   bg-indigo-500 -> rgb(99,102,241)   emitted only because one unrelated
 *                                      line in app/api/va/dashboard/route.ts
 *                                      happens to use the same hue
 *
 * Rewriting that test assertion to reference EDITOR_QUEUE_META instead of a
 * literal — the obvious, desirable cleanup — would silently strip the colour
 * from production. This guard makes the dependency explicit instead.
 */
import { describe, it, expect } from "vitest";
import { EDITOR_QUEUE_META } from "@/lib/editor/queue";
import tailwindConfig from "../../tailwind.config";

/** Safelist entries may be plain strings or pattern objects; we only use strings. */
const SAFELIST: string[] = (tailwindConfig.safelist ?? []).filter(
  (entry): entry is string => typeof entry === "string",
);

const SCANNED_GLOBS = (tailwindConfig.content as string[]) ?? [];

describe("editor-queue swatch colours survive Tailwind purging", () => {
  it("the config still scans only app/ and components/ (the premise)", () => {
    // If lib/** is ever added to `content`, this guard's reason to exist is
    // gone and it should be revisited rather than deleted.
    expect(SCANNED_GLOBS.some((g) => g.startsWith("./app/"))).toBe(true);
    expect(SCANNED_GLOBS.some((g) => g.startsWith("./components/"))).toBe(true);
    expect(SCANNED_GLOBS.some((g) => g.includes("lib/"))).toBe(false);
  });

  it("every EDITOR_QUEUE_META colorClass is safelisted", () => {
    const states = Object.keys(EDITOR_QUEUE_META);
    expect(states.length).toBeGreaterThan(0);

    const missing = states
      .map((s) => EDITOR_QUEUE_META[s as keyof typeof EDITOR_QUEUE_META].colorClass)
      .filter((cls) => !SAFELIST.includes(cls));

    expect(missing).toEqual([]);
  });

  it("keeps the pre-existing spotlight entries (the safelist only grows here)", () => {
    // Those two are load-bearing for lib/spotlight.ts; a careless rewrite of
    // this array must not drop them.
    expect(SAFELIST).toContain("spotlight-flash");
    expect(SAFELIST).toContain("spotlight-ring-static");
  });
});
