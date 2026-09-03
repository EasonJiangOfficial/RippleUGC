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
 * literal and skip the config entirely.
 *
 * THIS GUARD NOW POLICES THREE SPELLINGS, NOT ONE. The `rounded-[…]` sweep
 * shipped first and was clean within a day; the *same* drift simply sat in
 * the two spellings it could not see:
 *
 *   1. `rounded-[12px]`                    — the Tailwind arbitrary value
 *   2. `borderRadius: 12` / `"0.75rem"`    — inline style objects and the
 *                                            recharts `contentStyle` props
 *   3. `border-radius: 12px`               — our own CSS files
 *
 * Eleven sites were re-spelling a token the config already had a name for, so
 * the value silently stopped tracking the token if it ever moved. Restricting
 * the guard to spelling (1) is what let (2) and (3) sit there unnoticed.
 *
 * ⚠️ IT IS A NORMALISED SCAN, NOT A LINE SCAN. Guards in this repo match raw
 * source text, so prettier can hide a violation across a line break —
 * `rounded-[\n  20px\n]` or `borderRadius:\n  12,` are invisible to grep and
 * identical to the CSS engine. Each file is therefore flattened to one
 * whitespace-normalised string before matching, and comments are stripped
 * FIRST so that prose about a radius (including the comments in this repo
 * explaining a deliberate keep) cannot trip it. The cost is line numbers: a
 * failure reports `file: match`, so search the file for the match.
 *
 * `rounded-[inherit]`, `borderRadius: "inherit"` and `border-radius: 0` are
 * allowed and are not escapes: they name no literal of their own. `0` is a
 * square corner, i.e. the absence of a radius.
 *
 * ⚠️ CSS_SPELLING_IS_STYLESHEETS_ONLY. Spelling (3) is checked in `.css`
 * files and nowhere else, and that is a scope decision rather than an
 * oversight. `border-radius:` inside a `.ts`/`.tsx` file is always a CSS
 * *string* being assembled into a self-contained HTML document — the
 * transactional emails (`lib/email/**`, `lib/notifications.ts`,
 * `lib/brand-invite-email.ts`, `lib/portfolio/email.ts`), and the shell-less
 * OAuth return pages (`lib/oauth-webview.ts`, `lib/oauth-pfm-return.ts`,
 * `app/api/**`). None of those load `app/globals.css`, so `var(--radius-card)`
 * resolves to NOTHING in them: Gmail and Outlook strip custom properties
 * outright, and a standalone document has no `:root` block to read them from.
 * Forcing the vocabulary there would not unify the corners, it would delete
 * them. Those files keep literal px on purpose. Spelling (1) still applies
 * everywhere, so a `rounded-[20px]` in a component is caught regardless.
 *
 * If a value genuinely needs to exist, it belongs in `app/globals.css` as a
 * token and in `tailwind.config.ts` as a name — not inline in one component.
 * The three DELIBERATE exceptions live in ALLOWED_SITES below, keyed by file
 * AND by the exact literal, so allowlisting one site never blesses a pattern.
 */
import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";

const SOURCE_DIRS = ["app", "components", "lib"];
const EXTENSIONS = [".tsx", ".ts", ".css"];

/** Values that carry no literal of their own, so bypass nothing. */
const ALLOWED_VALUES = new Set([
  "inherit",
  "unset",
  "initial",
  "revert",
  "0",
  "0px",
]);

/**
 * Deliberate escapes, `file` → the exact literals it may use. Each one is
 * commented at the source site with the reason. Keyed by literal on purpose:
 * a file on this list still fails on a NEW value it did not have before.
 */
const ALLOWED_SITES: Record<string, string[]> = {
  // A 12vw card: a fixed token radius reads chunky at 1440 and square at 390.
  "components/landing/InteractiveDemo.tsx": ["clamp(10px, 1.2vw, 16px)"],
  // Confetti particles, not UI chrome — the 50%/2px coin-flip IS the variety.
  "components/ui/Confetti.tsx": ['Math.random() > 0.5 ? "50%" : "2px"'],
  // A hairline on a ~2px-wide heat cell; any vocabulary value rounds it to a dot.
  "components/sapient/ScanResults.tsx": ["1"],
  /**
   * THE WARM-UP SCENE'S iPHONE. Owner, 2026-09-03, describing the second
   * landing section: *"It could be like a phone, an iPhone, and then it's like
   * scrolling on the actual TikTok or Instagram feed"*.
   *
   * A real iPhone's corner is about 11% of the device width. The largest role
   * radius in the vocabulary is `--radius-card` (0.75rem = 12px), which on a
   * ~240px frame reads as a cheap tablet and destroys the one thing the scene
   * has to be recognisable as. `2.1rem` is the frame; `1.75rem` is the screen
   * inside it, the frame's radius minus the 7px bezel.
   *
   * ⬅️ THE VALUES CHANGED SHAPE ON 2026-09-03, and the new ones are strictly
   * better than the `2.1rem` / `1.75rem` they replace. Owner, with an iPhone
   * 15 reference: *"the phone should look like this"*. The frame is
   * HEIGHT-driven, so its width is whatever the scene box leaves — about
   * 390px on a 1440 desktop and about 135px on a 375 phone. A fixed `rem`
   * corner was therefore right at one size and wrong at the other.
   *
   * These are `x% / y%` pairs: a percentage radius resolves against each axis
   * separately, so a single `12%` on a 9:19.5 box gives a corner nearly twice
   * as tall as it is wide. Each pair is that layer's own aspect worked out so
   * the corner is CIRCULAR, at every width — which is what a `rem` could not
   * do. Three layers, three pairs: the titanium band, the dark bezel inside
   * it, and the screen inside that.
   *
   * ⛔ THREE VALUES, IN ONE FILE, FOR ONE OBJECT. This is not a licence for
   * the landing page: `ALLOWED_SITES` is keyed by literal, so this file still
   * fails on a FOURTH value, and every other radius in the word-stack section
   * (the clips, the badges, the moodboard tiles, the platform pills, the
   * island) is a vocabulary role.
   */
  "components/landing/WordStackScenes.tsx": [
    "12.5% / 5.77%",
    "11.66% / 5.31%",
    "9.9% / 4.4%",
  ],
};

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((entry) => {
    const path = join(dir, entry);
    if (statSync(path).isDirectory()) return sourceFiles(path);
    return EXTENSIONS.some((ext) => path.endsWith(ext)) ? [path] : [];
  });
}

function stripComments(src: string): string {
  return src.replace(/\/\*[\s\S]*?\*\//g, " ").replace(/\/\/[^\n]*/g, " ");
}

/**
 * Every literal corner radius in `src`, in any of the three spellings,
 * as `[fullMatch, value]` so the caller can allowlist by value.
 */
export function radiusEscapes(src: string, file = ".css"): Array<[string, string]> {
  const flat = stripComments(src).replace(/\s+/g, " ");
  const patterns = [
    // 1. Tailwind arbitrary value, including every side/logical variant.
    /rounded(?:-(?:t|b|l|r|s|e|tl|tr|bl|br|ss|se|es|ee))?-\[ ?([^\]]*?) ?\]/g,
    // 2. Inline style object / recharts contentStyle.
    /borderRadius: ?("[^"]*"|'[^']*'|`[^`]*`|[^,}]+?) ?(?=[,}])/g,
    // 3. Real stylesheets ONLY — see CSS_SPELLING_IS_STYLESHEETS_ONLY below.
    ...(file.endsWith(".css")
      ? [/border-radius: ?([^;!}]*?) ?(?:!important)? ?[;}]/g]
      : []),
  ];
  const out: Array<[string, string]> = [];
  for (const pattern of patterns) {
    for (const m of flat.matchAll(pattern)) {
      const raw = m[1].trim();
      // Unwrap only a WHOLE quoted string. `Math.random() > 0.5 ? "a" : "b"`
      // is an expression, not a literal, and must survive intact so that
      // ALLOWED_SITES can key on it exactly.
      const quoted = /^(["'`])([\s\S]*)\1$/.exec(raw);
      out.push([m[0].trim(), quoted ? quoted[2] : raw]);
    }
  }
  return out;
}

/** A value is fine if it is a token reference or a no-op. */
function isVocabulary(value: string): boolean {
  return (
    /^var\(--radius-(badge|control|card|pill)\)$/.test(value) ||
    ALLOWED_VALUES.has(value)
  );
}

describe("radius vocabulary", () => {
  it("the config still maps every radius key onto a token", () => {
    // If this drifts, the whole premise above is stale and the guard below is
    // policing a vocabulary that no longer exists.
    const cfg = readFileSync("tailwind.config.ts", "utf8");
    for (const token of [
      "--radius-badge",
      "--radius-control",
      "--radius-card",
      "--radius-pill",
    ]) {
      expect(cfg).toContain(token);
    }
  });

  it("catches every spelling, including across a prettier line break", () => {
    // The self-test is the whole point: each of these HAS been the real shape
    // of a violation in this repo, and the flattened `rounded-[\n…]` case is
    // exactly what a line-based grep guard cannot see.
    const values = (src: string) => radiusEscapes(src).map(([, v]) => v);

    expect(values(`<div className="rounded-[20px]" />`)).toContain("20px");
    expect(values(`<div className="sm:rounded-tl-[3px]" />`)).toContain("3px");
    expect(values(`<div\n  className="rounded-[\n  20px\n]"\n/>`)).toContain(
      "20px",
    );
    expect(values(`style={{ borderRadius: 12, padding: 4 }}`)).toContain("12");
    expect(values(`style={{ borderRadius:\n  12,\n}}`)).toContain("12");
    expect(values(`contentStyle={{ borderRadius: "0.5rem" }}`)).toContain(
      "0.5rem",
    );
    expect(values(`{ borderRadius: '9999px' }`)).toContain("9999px");
    expect(values(`.x { border-radius: 12px !important; }`)).toContain("12px");
    expect(values(`.x {\n  border-radius:\n    4px;\n}`)).toContain("4px");
    // …but the same spelling inside an email/OAuth HTML string is out of
    // scope, because no custom property resolves there.
    expect(
      radiusEscapes(`html += 'border-radius:16px;'`, "lib/email/brand.ts"),
    ).toEqual([]);
    // An expression, not a literal — it must survive whole for ALLOWED_SITES.
    expect(values(`{ borderRadius: cond ? "50%" : "2px" }`)).toContain(
      `cond ? "50%" : "2px"`,
    );

    // …and the passing spellings really do pass.
    for (const clean of [
      `<div className="rounded-[inherit]" />`,
      `<div className="rounded-2xl" />`,
      `{ borderRadius: "var(--radius-card)" }`,
      `.x { border-radius: var(--radius-control); }`,
      `.x { border-radius: 0; }`,
      `// a comment mentioning rounded-[20px] is not a violation`,
      `/* border-radius: 12px lives only in this comment */`,
    ]) {
      expect(radiusEscapes(clean).every(([, v]) => isVocabulary(v))).toBe(true);
    }
  });

  it("no source file sets a literal corner radius", () => {
    const offenders = SOURCE_DIRS.flatMap(sourceFiles).flatMap((file) =>
      radiusEscapes(readFileSync(file, "utf8"), file)
        .filter(
          ([, value]) =>
            !isVocabulary(value) &&
            !(ALLOWED_SITES[file] ?? []).includes(value),
        )
        .map(([match]) => `${file}: ${match}`),
    );
    expect(offenders).toEqual([]);
  });
});
