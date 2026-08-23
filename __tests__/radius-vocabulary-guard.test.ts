/**
 * The corner-radius vocabulary is FIVE values, and nothing may bypass them.
 *
 * OWNER, 2026-08-23: "the corner radiuses across the UI are kind of
 * inconsistent. Is that on purpose?"
 *
 * It was not. The vocabulary itself is enforced at config level — every
 * Tailwind radius key in `tailwind.config.ts` maps onto one of five tokens:
 *
 *     rounded-sm                 → --radius-badge    (4px)
 *     rounded / -md / -lg        → --radius-control  (8px)
 *     rounded-xl / -2xl / -3xl   → --radius-card     (12px)
 *     rounded-full               → --radius-pill     (9999px)
 *
 * So most of the UI is consistent by construction. What the owner was seeing
 * was 25 arbitrary-value escapes — `rounded-[20px]`, `rounded-[3px]`,
 * `rounded-[2px]`, `rounded-[8px]`, `rounded-[12px]` — which go straight to a
 * literal and skip the config entirely. Two of those (20px) were not even in
 * the vocabulary's range; the rest re-spelled a token the config already had a
 * name for, so the value silently stopped tracking the token if it ever moved.
 *
 * This guard fails on any NEW one. Use the vocabulary; if a value genuinely
 * needs to exist, it belongs in `app/globals.css` as a token and in
 * `tailwind.config.ts` as a name — not inline in one component.
 *
 * `rounded-[inherit]` is allowed and is not an escape: it is how a child
 * adopts whatever token its parent already resolved (components/shadcn/
 * scroll-area.tsx). It names no literal of its own.
 */
import { describe, it, expect } from "vitest";
import { execFileSync } from "node:child_process";

const SOURCE_DIRS = ["app", "components", "lib"];

/** Arbitrary radii that carry no literal of their own, so bypass nothing. */
const ALLOWED_ARBITRARY = new Set(["inherit", "unset", "initial", "revert"]);

/** Every `rounded-[…]` (including side variants) as `file:line:class`. */
function radiusEscapes(): string[] {
  const out = execFileSync(
    "grep",
    [
      "-rno",
      // `-E` MUST stand alone — bundled into `-rnoE…` the short-flag parser
      // reads `-e`/`-f` out of it and the pattern is eaten as a filename,
      // which makes this guard pass by finding nothing.
      "-E",
      "rounded(-(t|b|l|r|s|e|tl|tr|bl|br|ss|se|es|ee))?-\\[[^]]*\\]",
      "--include=*.tsx",
      "--include=*.ts",
      "--include=*.css",
      ...SOURCE_DIRS,
    ],
    { cwd: process.cwd(), encoding: "utf8", maxBuffer: 1e8 },
  );
  return out
    .split("\n")
    .filter(Boolean)
    .filter((line) => {
      const value = line.match(/rounded(?:-[a-z]{1,2})?-\[([^\]]*)\]/)?.[1];
      return value !== undefined && !ALLOWED_ARBITRARY.has(value.trim());
    });
}

describe("radius vocabulary", () => {
  it("the config still maps every radius key onto a token", async () => {
    // If this drifts, the whole premise above is stale and the guard below is
    // policing a vocabulary that no longer exists.
    const cfg = await import("node:fs").then((fs) =>
      fs.readFileSync("tailwind.config.ts", "utf8"),
    );
    for (const token of [
      "--radius-badge",
      "--radius-control",
      "--radius-card",
      "--radius-pill",
    ]) {
      expect(cfg).toContain(token);
    }
  });

  it("no component sets a literal corner radius", () => {
    // grep exits 1 with no matches; the empty result IS the passing state.
    let escapes: string[] = [];
    try {
      escapes = radiusEscapes();
    } catch (err) {
      if ((err as { status?: number }).status !== 1) throw err;
    }
    expect(escapes).toEqual([]);
  });
});
