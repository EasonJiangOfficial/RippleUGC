/**
 * Inspiration niche bar — legibility guard (owner report, 2026-08: "I cant even
 * read it").
 *
 * The sticky niche bar sits OVER the video-thumbnail feed. It was rendered with
 * `bg-[var(--surface)]/80` + `backdrop-blur-xl`, so the thumbnails showed
 * straight through the plate and every chip's contrast became a function of
 * whatever frame happened to be underneath it. Measured against the 80% plate
 * (WCAG 2.x relative luminance, Day theme, worst-case bright frame): the chip
 * labels fell to 4.32:1 and the count badges to 2.67:1 — the counts always
 * worse than their own labels, because the count sat on a SECOND tint
 * (`surface-secondary` / `bg-white/20`) stacked on the already-translucent
 * plate. Zero-count niches ("Design 0", "music 0") read as dimmer still: same
 * ratio, but a single narrow glyph carries the least ink on the bar.
 *
 * That treatment is also off-language. app/globals.css states it in prose:
 * "V2.1 depth is structural: opaque surfaces, hairlines and frames, never a
 * blur or an offset plate."
 *
 * This guard pins BOTH halves of the fix:
 *   1. The plate is opaque and framed with a hairline — no alpha, no blur.
 *   2. The count badge carries NO background fill of its own, so the number
 *      shares its label's backdrop and its contrast EQUALS the label's by
 *      construction, in every theme and for every brand primary. This is the
 *      structural property; a ratio assertion here could only re-measure
 *      constants, whereas "the count has its own fill" is the thing that
 *      actually regressed and the thing a future edit would reintroduce.
 *
 * COMMENTS ARE STRIPPED BEFORE MATCHING. Both source files now explain the
 * retired treatment by NAME (`backdrop-blur-xl`, `bg-white/20`,
 * `surface-secondary`), so a naive scan would fail on the very documentation
 * that records why the rule exists — the exact bug
 * __tests__/design/no-hardcoded-palette.test.ts shipped with and fixed.
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "fs";
import path from "path";

const REPO_ROOT = path.resolve(process.cwd());

function readStripped(rel: string): string {
  const src = readFileSync(path.join(REPO_ROOT, rel), "utf8");
  return src
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[^:])\/\/.*$/gm, "$1");
}

const PAGE = "components/inspiration/InspirationCreatorsPage.tsx";
const CHIPS = "components/inspiration/NicheFilterChips.tsx";

describe("inspiration niche bar — the sticky plate is opaque, not glass", () => {
  const src = readStripped(PAGE);

  it("still renders a sticky niche bar (precondition — this guard cannot pass vacuously)", () => {
    expect(src).toMatch(/sticky/);
    expect(src).toContain("<NicheFilterChips");
  });

  it("fills with an un-aliased --surface token", () => {
    const stickyLine = src
      .split("\n")
      .find((l) => l.includes("sticky") && l.includes("bg-["));
    expect(stickyLine, "the sticky bar must still carry its own background").toBeTruthy();
    expect(stickyLine).toContain("bg-[var(--surface)]");
  });

  it("never puts alpha on the plate — a translucent fill is what let the video through", () => {
    // `bg-[var(--surface)]/80` and friends. Tailwind's slash-alpha on the
    // arbitrary-value background is the exact defect.
    expect(src).not.toMatch(/bg-\[var\(--[a-z-]+\)\]\/\d+/);
    expect(src).not.toMatch(/bg-(?:white|black)\/\d+/);
  });

  it("never blurs — V2.1 depth is structural, not optical", () => {
    expect(src).not.toMatch(/backdrop-blur/);
  });

  it("keeps a hairline frame so the bar still reads as a plate over the feed", () => {
    const stickyLine = src
      .split("\n")
      .find((l) => l.includes("sticky") && l.includes("bg-["));
    expect(stickyLine).toMatch(/\bborder-themed\b/);
  });
});

describe("niche chips — a count is never less legible than its own label", () => {
  const src = readStripped(CHIPS);

  it("still renders a count badge (precondition)", () => {
    expect(src).toContain("chip.count");
    expect(src).toMatch(/tabular-nums/);
  });

  it("gives the count no background fill of its own", () => {
    // The badge's className list, i.e. the block that also carries the
    // `tabular-nums` the number is typeset with.
    const badge = src.slice(src.indexOf("tabular-nums") - 400, src.indexOf("chip.count}") + 20);
    expect(badge).not.toMatch(/bg-white\//);
    expect(badge).not.toMatch(/bg-black\//);
    expect(badge).not.toMatch(/\bsurface-secondary\b/);
    expect(badge).not.toMatch(/\bbg-\[/);
  });

  it("types the count in the same colour family as the label beside it", () => {
    // Unselected: label is text-themed-muted, so the count is too (6.93:1 Day /
    // 8.05:1 Night on the opaque plate). Selected: both are
    // --color-primary-foreground on the pill.
    expect(src).toMatch(/text-themed-muted/);
    expect(src).toMatch(/text-\[var\(--color-primary-foreground\)\]/);
  });

  it("never types a count in the dim tier — the weakest text on the bar", () => {
    const badge = src.slice(src.indexOf("tabular-nums") - 400, src.indexOf("chip.count}") + 20);
    expect(badge).not.toMatch(/text-themed-dim/);
  });
});

/**
 * ── The same rule, everywhere a sticky bar sits over content ─────────────────
 *
 * The guard above reads ONE file, and that gap shipped the defect twice more.
 * `components/onboarding/WizardChrome.tsx` and `app/onboarding/brand/page.tsx`
 * carried the identical wash+blur shape, spelled `bg-[var(--surface)]/80`,
 * which Tailwind 3.4 compiles to NOTHING — so the treatment was inert and
 * invisible for as long as it existed. PR #1495 respelled those dead classes
 * with `color-mix`, which was correct, and the blurred plate appeared on
 * screen for the first time. `components/alerts/AlertsFilterBar.tsx` was a
 * third case hiding behind an UNDEFINED token (`--surface-primary`, never
 * declared), falling back to `rgba(0,0,0,0.02)` under a `backdrop-blur`.
 *
 * A sticky bar is the one surface where translucency is guaranteed to matter:
 * content scrolls underneath it by definition, so its contrast is a function
 * of whatever happens to be behind it. app/globals.css: "V2.1 depth is
 * structural (opaque surfaces, hairlines, frames), never a blur or a
 * translucent plate."
 *
 * Scoped to STICKY elements on purpose. Modal scrims (`fixed inset-0
 * bg-black/40 backdrop-blur-sm`) are a different idiom — they are meant to
 * obscure, not to be read through — and this guard must not fail on them.
 */
describe("sticky bars, repo-wide — opaque, never a blurred plate", () => {
  const ROOTS = ["app", "components"];

  function walk(dir: string, out: string[] = []): string[] {
    const fs = require("fs") as typeof import("fs");
    if (!fs.existsSync(dir)) return out;
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, e.name);
      if (e.isDirectory()) {
        if (e.name === "node_modules" || e.name === ".next") continue;
        // Visual-regression harnesses deliberately reproduce retired shapes.
        if (full.includes("/review/harness")) continue;
        walk(full, out);
      } else if (e.name.endsWith(".tsx")) {
        out.push(full);
      }
    }
    return out;
  }

  const stickyLines = ROOTS.flatMap((r) => walk(path.join(REPO_ROOT, r)))
    .flatMap((file) => {
      const rel = path.relative(REPO_ROOT, file);
      return readStripped(rel)
        .split("\n")
        .map((text, i) => ({ where: `${rel}:${i + 1}`, text }))
        .filter(({ text }) => /\bsticky\b/.test(text) && /className/.test(text));
    });

  it("finds sticky bars to check (precondition — this guard cannot pass vacuously)", () => {
    expect(stickyLines.length).toBeGreaterThan(3);
  });

  it("never blurs behind a sticky bar", () => {
    const bad = stickyLines.filter(({ text }) => /backdrop-blur/.test(text));
    expect(
      bad.map((b) => b.where),
      `A sticky bar has content scrolling under it, so a blurred translucent ` +
        `plate makes its own labels' contrast depend on that content. Use an ` +
        `opaque token fill plus a hairline border.\n` +
        bad.map((b) => `${b.where}\n  ${b.text.trim()}`).join("\n"),
    ).toEqual([]);
  });

  it("never puts alpha on a sticky bar's fill", () => {
    const bad = stickyLines.filter(
      ({ text }) =>
        /bg-\[var\(--[a-z-]+\)\]\/\d+/.test(text) ||
        /bg-(?:white|black|gray-\d+)\/\d+/.test(text) ||
        /bg-\[color-mix\([^\]]*transparent[^\]]*\)\]/.test(text),
    );
    expect(
      bad.map((b) => b.where),
      `Translucent sticky fill — take it to 100%.\n` +
        bad.map((b) => `${b.where}\n  ${b.text.trim()}`).join("\n"),
    ).toEqual([]);
  });
});
