/**
 * Palette contrast guard — Ripple V2.2 (neutral off-white Day / warm near-black Night).
 *
 * Owner, 2026-08-08: "I don't really like the grayish background, unsaturated…
 * I want it to seem more lively… more warm… lively, techno, modern, minimal."
 *
 * Two things shipped in response, and BOTH are guarded here:
 *   1. the ground moved off #F4F5F7 (a literal cool grey), and every alpha
 *      tint moved off the cool ink base onto a warm one. Two WARM BONE
 *      grounds were tried and rejected by the owner (#F8F5F0, then #FAF9F7);
 *      what shipped is the NEUTRAL off-white #FAFAFA they asked for
 *      ("slightly off white"). The tints stayed warm — they are the shade,
 *      not the paper;
 *   2. --chart-1..8, which were EIGHT LIGHTNESS STEPS OF ONE NAVY (so every
 *      dashboard rendered monochrome), became eight genuine hues.
 *
 * ── WHY THIS TEST PARSES THE CSS INSTEAD OF RESTATING IT ──────────────────
 * Every colour used below is READ OUT OF app/globals.css at run time. This file
 * contains no palette hex for the contrast maths, so it cannot drift into
 * agreeing with a stale copy of the palette: change a token and this test
 * recomputes against the NEW value. What the test does own is the FLOORS (what
 * each token is allowed to be used for) and the PAIRINGS (what each token is
 * measured against) — those are the design contract, not the pigment.
 *
 * ── THE STALE-COMMENT CLAUSE ──────────────────────────────────────────────
 * globals.css documents a measured ratio in a comment next to most tokens
 * ("13.08:1 on bg"). A comment claiming a ratio it does not have is worse than
 * no comment; this repo has been bitten by stale comments four times. So
 * `every documented ratio matches the recomputed one` re-derives every single
 * claim from the CSS and fails on a 0.02 drift. Change a colour without
 * changing its comment and this test goes red.
 */
import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";

const CSS = readFileSync(join(__dirname, "..", "..", "app", "globals.css"), "utf8");

/* Comments are stripped before ANY matching: in this repo a comment has
   outranked real code four times, and this file deliberately quotes the OLD
   rgba() tint bases in its prose, which would otherwise be read as live
   declarations. */
const stripComments = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, "");

function block(startMarker: string): Record<string, string> {
  const i = CSS.indexOf(startMarker);
  if (i < 0) throw new Error(`globals.css: cannot find block ${startMarker}`);
  const end = CSS.indexOf("\n  }", i);
  const body = stripComments(CSS.slice(i, end));
  const out: Record<string, string> = {};
  for (const m of body.matchAll(/(--[a-z0-9-]+)\s*:\s*([^;]+);/g)) out[m[1]] = m[2].trim();
  return out;
}

const DAY = block("  :root,\n  .light {");
const NIGHT = block("  .dark {");
const THEMES: ReadonlyArray<readonly [string, Record<string, string>]> = [
  ["Day", DAY],
  ["Night", NIGHT],
];

type RGB = [number, number, number];

function parseHex(hex: string): RGB | null {
  const m = /^#([a-f\d]{2})([a-f\d]{2})([a-f\d]{2})$/i.exec(hex.trim());
  return m ? [parseInt(m[1], 16), parseInt(m[2], 16), parseInt(m[3], 16)] : null;
}
function parseRgba(v: string): { rgb: RGB; a: number } | null {
  const m = /^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*(?:,\s*([\d.]+)\s*)?\)$/i.exec(v.trim());
  if (!m) return null;
  return { rgb: [+m[1], +m[2], +m[3]], a: m[4] === undefined ? 1 : parseFloat(m[4]) };
}
/** WCAG 2.x relative luminance. */
function luminance([r, g, b]: RGB): number {
  const f = (c: number) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
}
function contrast(a: RGB, b: RGB): number {
  const la = luminance(a);
  const lb = luminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}
function over(fg: { rgb: RGB; a: number }, bg: RGB): RGB {
  return [0, 1, 2].map((i) => Math.round(fg.rgb[i] * fg.a + bg[i] * (1 - fg.a))) as RGB;
}
/**
 * Production's plain hex reader — the merge dropped it while keeping the
 * blocks below that use it. Distinct from `resolve` above on purpose: these
 * tokens must be OPAQUE hex, so an rgba() value is an error rather than
 * something to composite.
 */
function hex(theme: Record<string, string>, token: string, label: string): RGB {
  const raw = theme[token];
  if (raw === undefined) throw new Error(`${label}: token ${token} missing from globals.css`);
  const rgb = parseHex(raw);
  if (!rgb) throw new Error(`${label}: token ${token} is not a hex value (${raw})`);
  return rgb;
}

/** WCAG AA floor for anything carrying text. */
const AA_TEXT_FLOOR = 4.5;

/** Resolve a token to an opaque RGB, compositing an alpha token over `bgToken`. */
function resolve(theme: Record<string, string>, token: string, bgToken: string, label: string): RGB {
  const raw = theme[token];
  if (raw === undefined) throw new Error(`${label}: token ${token} missing from globals.css`);
  const hex = parseHex(raw);
  if (hex) return hex;
  const rgba = parseRgba(raw);
  if (!rgba) throw new Error(`${label}: token ${token} is not a hex or rgba() value (${raw})`);
  const bgRaw = theme[bgToken];
  const bg = parseHex(bgRaw ?? "");
  if (!bg) throw new Error(`${label}: ${bgToken} must be an opaque hex to composite ${token} over`);
  return over(rgba, bg);
}
function hueOf([r, g, b]: RGB): number | null {
  const mx = Math.max(r, g, b);
  const mn = Math.min(r, g, b);
  const d = mx - mn;
  if (d === 0) return null;
  let h: number;
  if (mx === r) h = 60 * (((g - b) / d + 6) % 6);
  else if (mx === g) h = 60 * ((b - r) / d + 2);
  else h = 60 * ((r - g) / d + 4);
  return h;
}

/* ── THE CONTRACT ─────────────────────────────────────────────────────────
   `against`: the token this one is MEASURED against (contrast is symmetric,
   so fg/bg order does not matter).
   `floor`:   4.5 for anything that may carry text; 3.0 for graphic-only marks
              (WCAG non-text contrast). A token allowed only 3.0 here is a
              token that must never be spent on small text.
   Chart 3/4 (coral/amber) are deliberately 3.0: they may fill a bar, never
   label one. The four SEMANTIC accents are 4.5 because they are already spent
   as text — app/brand/dashboard/CostPerDownloadTile.tsx colours a figure with
   --chart-earnings. */
const TEXT = 4.5;
const GRAPHIC = 3.0;
const PAIRS: ReadonlyArray<{
  token: string;
  against: string;
  floor: number;
  /** Themes this pairing is meaningful in. Defaults to both. */
  themes?: ReadonlyArray<string>;
  /**
   * Composite an alpha `token` over THIS token instead of over `against`.
   * A border drawn on a button is composited over the BUTTON FILL and then
   * measured against the surface the button sits on; without this the maths
   * silently measures the edge against the thing it was already blended into,
   * which is a ratio nobody can see.
   */
  over?: string;
}> = [
  { token: "--foreground", against: "--background", floor: TEXT },
  { token: "--glass-text", against: "--background", floor: TEXT },
  { token: "--glass-text-muted", against: "--background", floor: TEXT },
  { token: "--glass-text-dim", against: "--background", floor: TEXT },
  { token: "--link", against: "--background", floor: TEXT },
  { token: "--focus", against: "--background", floor: GRAPHIC },
  { token: "--color-success", against: "--background", floor: TEXT },
  { token: "--color-warning", against: "--background", floor: TEXT },
  { token: "--color-danger", against: "--background", floor: TEXT },
  { token: "--border-strong", against: "--background", floor: GRAPHIC },
  { token: "--surface", against: "--foreground", floor: TEXT },
  /* Night-only: all three consumers write `bg-[var(--surface)]
     dark:bg-[var(--elevated)]` (PostPlannerTable, Sidebar, WorkspaceSidebar),
     so the Day value is dormant — and in Day it is literally the same ink as
     --foreground, which would make this pair a meaningless 1.00:1. */
  { token: "--elevated", against: "--foreground", floor: TEXT, themes: ["Night"] },
  { token: "--loud-text", against: "--loud", floor: TEXT },
  { token: "--loud-muted", against: "--loud", floor: TEXT },
  /* The display surface's own accent pair. --loud is theme-stable, so both of
     these are declared identically in Day and Night; the floors are asserted
     in both anyway, so a future edit that flips only one theme is caught. */
  { token: "--loud-link", against: "--loud", floor: TEXT },
  { token: "--loud-border", against: "--loud", over: "--accent-fill", floor: GRAPHIC },
  { token: "--accent-fill-label", against: "--accent-fill", floor: TEXT },
  { token: "--danger-fill-label", against: "--danger-fill", floor: TEXT },
  /* The ok/warn siblings, added with --success-fill/--warning-fill (2026-08,
     the severity-1 contrast sweep). Same construction as the danger pair: a
     theme-STABLE solid fill so the white label on it is legible in BOTH
     themes, which --color-success/--color-warning cannot be because they flip
     to light hues in Night. */
  { token: "--success-fill-label", against: "--success-fill", floor: TEXT },
  { token: "--warning-fill-label", against: "--warning-fill", floor: TEXT },
  { token: "--input-text", against: "--input-bg", floor: TEXT },
  { token: "--input-placeholder", against: "--input-bg", floor: TEXT },
  { token: "--input-border", against: "--input-bg", floor: GRAPHIC },
  { token: "--chart-1", against: "--background", floor: GRAPHIC },
  { token: "--chart-2", against: "--background", floor: GRAPHIC },
  { token: "--chart-3", against: "--background", floor: GRAPHIC },
  { token: "--chart-4", against: "--background", floor: GRAPHIC },
  { token: "--chart-5", against: "--background", floor: GRAPHIC },
  { token: "--chart-6", against: "--background", floor: GRAPHIC },
  { token: "--chart-7", against: "--background", floor: GRAPHIC },
  { token: "--chart-8", against: "--background", floor: GRAPHIC },
  { token: "--chart-positive", against: "--background", floor: TEXT },
  { token: "--chart-negative", against: "--background", floor: TEXT },
  { token: "--chart-neutral", against: "--background", floor: TEXT },
  { token: "--chart-axis", against: "--background", floor: TEXT },
  { token: "--chart-views", against: "--background", floor: TEXT },
  { token: "--chart-videos", against: "--background", floor: TEXT },
  { token: "--chart-earnings", against: "--background", floor: TEXT },
  { token: "--chart-members", against: "--background", floor: TEXT },
];

/* ── THE CLAIM MACHINERY ──────────────────────────────────────────────────
   Shared by the globals.css guard and the spec guard below: a "claim" is a
   documented ratio plus the PAIR it is a ratio between. Colours always come
   out of globals.css; only the pairing lives here. */
const RATIO_RE = /(\d+\.\d+):1/g;

/** One measurable claim: contrast(a, b), each side optionally composited. */
type Claim = {
  a: string;
  b: string;
  /** Composite an alpha `a`/`b` over this token instead of the other side. */
  aOver?: string;
  bOver?: string;
  /** Read the side from the OTHER theme (Day's crimson on the Night ground). */
  aTheme?: string;
  bTheme?: string;
};
const THEME_BY_NAME: Record<string, Record<string, string>> = { Day: DAY, Night: NIGHT };

function sideColour(
  themeName: string,
  ref: string,
  over: string | undefined,
  other: string,
  label: string,
): RGB {
  const hex = parseHex(ref);
  if (hex) return hex;
  const theme = THEME_BY_NAME[themeName];
  return resolve(theme, ref, over ?? other, label);
}
function measure(themeName: string, claim: Claim, label: string): number {
  const aTheme = claim.aTheme ?? themeName;
  const bTheme = claim.bTheme ?? themeName;
  return contrast(
    sideColour(aTheme, claim.a, claim.aOver, claim.b, label),
    sideColour(bTheme, claim.b, claim.bOver, claim.a, label),
  );
}

describe("V2.2 palette — contrast floors, recomputed from app/globals.css", () => {
  it("parses both theme blocks out of globals.css", () => {
    expect(Object.keys(DAY).length).toBeGreaterThan(40);
    expect(Object.keys(NIGHT).length).toBeGreaterThan(40);
    // If the blocks ever collapse to the same object the whole suite is vacuous.
    expect(DAY["--background"]).not.toBe(NIGHT["--background"]);
  });

  for (const [themeName, theme] of THEMES) {
    describe(themeName, () => {
      for (const { token, against, floor, themes, over } of PAIRS) {
        if (themes && !themes.includes(themeName)) continue;
        it(`${token} clears ${floor.toFixed(1)}:1 against ${against}`, () => {
          const label = `${themeName} ${token}`;
          const a = resolve(theme, token, over ?? against, label);
          const b = resolve(theme, against, token, label);
          const ratio = contrast(a, b);
          expect(
            ratio,
            `${label} vs ${against} = ${ratio.toFixed(2)}:1, below the ${floor.toFixed(1)}:1 floor`,
          ).toBeGreaterThanOrEqual(floor);
        });
      }
    });
  }
});

describe("V2.2 palette — the documented ratios are not stale", () => {
  /* ── WHAT CHANGED, AND WHY ─────────────────────────────────────────────
     The first version of this guard read the FIRST "N.NN:1" of an inline
     declaration comment and nothing else. It therefore never looked at:
       - the second and third ratios on a line ("chalk 14.95:1; 7.90:1; 6.97:1"),
       - any ratio written in PROSE rather than next to a declaration,
       - the spec's own tables.
     Seven live claims were stale behind that hole when it was found, several
     of them introduced by the very edit that moved the ground. This version
     scans EVERY "N.NN:1" in the file and, crucially, asserts COMPLETENESS:
     each occurrence must be accounted for by a registered claim or by an
     explicitly-registered non-measurement (a floor, or a design target). Add
     a ratio comment without registering its pairing and the test fails; there
     is no "skip what I don't recognise" path left.

     A number written `13.04→13.62:1` is an arrow: the LEFT value is the
     historical one and carries no `:1`, so only the live right-hand value is
     scanned. That convention is what keeps before/after prose checkable. */
  /* Declaration comments. The default pairing is the one PAIRS already owns —
     the design contract, not a restatement of the palette. These are the
     tokens whose comment documents the ratio FROM THE OTHER SIDE (a fill
     describing its own label), plus any line carrying more than one ratio;
     the array is ordered, one entry per ratio on the line. */
  const DECL_CLAIMS: Record<string, ReadonlyArray<Claim>> = {
    "--accent-fill": [{ a: "--accent-fill-label", b: "--accent-fill" }],
    "--danger-fill": [{ a: "--danger-fill-label", b: "--danger-fill" }],
    "--success-fill": [{ a: "--success-fill-label", b: "--success-fill" }],
    "--warning-fill": [{ a: "--warning-fill-label", b: "--warning-fill" }],
    /* The edge is composited over the FILL, then measured against the display
       surface the button sits on — same construction as --accent-fill-border. */
    "--loud-border": [{ a: "--loud-border", aOver: "--accent-fill", b: "--loud" }],
  };
  const byToken = new Map(PAIRS.map((p) => [p.token, p]));

  /* Prose comments. Keyed by a unique substring of the line so the entry
     cannot silently detach from the sentence it is checking. `null` marks a
     mention that is NOT a measurement — a floor being stated, or a design
     target — and each one says which. */
  const PROSE: ReadonlyArray<{
    find: string;
    theme: string;
    claims: ReadonlyArray<Claim | null>;
  }> = [
    {
      find: "). The 12 `text-destructive` sites are handled by the Night",
      theme: "Day",
      claims: [{ a: "--danger-fill-label", b: "--danger-fill" }],
    },
    /* V2.2.1's dark-cooling note. Each entry is written `historical→live:1`
       and only the LIVE number carries the `:1` the extractor matches, so
       these pair against the current tokens — which is the point: the note
       claims the hue rotation held luminance, and the guard re-derives it. */
    {
      find: "(16.26→16.26:1, 8.58→8.58:1",
      theme: "Night",
      claims: [
        { a: "--foreground", b: "--background" },
        { a: "--glass-text-muted", b: "--background" },
        { a: "--glass-text-dim", b: "--background" },
        { a: "--border-strong", b: "--background" },
      ],
    },
    {
      find: "the structural ratios 3.43:1 on bg / 3.47:1 on raised",
      theme: "Day",
      claims: [
        { a: "--border-strong", b: "--background" },
        { a: "--border-strong", b: "--surface" },
      ],
    },
    {
      find: "marks. The two marked GRAPHIC ONLY are below",
      theme: "Day",
      claims: [null], // states the AA floor, does not measure anything
    },
    {
      find: "colours a figure with --chart-earnings), so each must clear",
      theme: "Day",
      claims: [null], // states the AA floor
    },
    {
      find: "preserved or improved (16.23",
      theme: "Night",
      claims: [
        { a: "--foreground", b: "--background" },
        { a: "--glass-text-muted", b: "--background" },
        { a: "--glass-text-dim", b: "--background" },
      ],
    },
    {
      find: "— the arrow's LEFT number is the historical value",
      theme: "Night",
      claims: [{ a: "--border-strong", b: "--background" }],
    },
    {
      find: "its READABLE uses lift to #7C96FF, which is unchanged at",
      theme: "Night",
      claims: [{ a: "--link", b: "--background" }],
    },
    {
      find: "so this is too: Day's --link (#0B62C4) measures",
      theme: "Day",
      claims: [{ a: "--link", b: "--loud" }],
    },
    {
      find: "The fill stays #3791E3 in the dark",
      theme: "Night",
      claims: [{ a: "--accent-fill", b: "--background" }],
    },
    {
      find: "white on this fill is 3.32:1 and fails AA",
      theme: "Night",
      claims: [{ a: "#FFFFFF", b: "--accent-fill" }],
    },
    {
      find: "that border, composited over the fill, measures",
      theme: "Night",
      claims: [
        { a: "--accent-fill-border", aOver: "--accent-fill", b: "--background" },
      ],
    },
    {
      find: "fill in Night. The fill lives in --accent-fill above; the",
      theme: "Night",
      claims: [{ a: "--accent-fill", b: "--background" }],
    },
    {
      find: "Klein, so the label is ink, not white: #0C1428 measures",
      theme: "Night",
      claims: [{ a: "--color-primary-foreground", b: "--color-primary" }],
    },
    {
      find: "white would be",
      theme: "Night",
      claims: [{ a: "#FFFFFF", b: "--color-primary" }],
    },
    {
      find: "night steps are tuned to a common",
      theme: "Night",
      claims: [null], // "~7.25:1" is the design target the eight are tuned to
    },
    {
      find: "focus treatment still get this as the floor. Day",
      theme: "Day",
      claims: [
        { a: "--focus", b: "--background" },
        { a: "--focus", b: "--background", aTheme: "Night", bTheme: "Night" },
      ],
    },
    {
      find: "+ white label,",
      theme: "Day",
      claims: [{ a: "--danger-fill-label", b: "--danger-fill" }],
    },
    {
      find: "un-lifted crimson only reaches",
      theme: "Night",
      claims: [{ a: "--danger-fill", aTheme: "Day", b: "--background" }],
    },
    {
      find: "12 sites at the lifted rose (--color-danger,",
      theme: "Night",
      claims: [{ a: "--color-danger", b: "--background" }],
    },
  ];

  /* Which theme block a line belongs to, so a declaration comment is measured
     against the right palette. */
  const DAY_START = CSS.indexOf("  :root,\n  .light {");
  const NIGHT_START = CSS.indexOf("  .dark {");
  const NIGHT_END = CSS.indexOf("\n  /* Fluid root font size");

  type Site = { line: string; index: number; themeName: string; claims: ReadonlyArray<Claim | null> };
  const sites: Site[] = [];
  const unregistered: string[] = [];
  let totalRatios = 0;

  {
    const DECL_RE = /^\s*(--[a-z0-9-]+)\s*:\s*([^;]+);\s*\/\*(.*?)\*\//;
    let offset = 0;
    for (const line of CSS.split("\n")) {
      const start = offset;
      offset += line.length + 1;
      const ratios = line.match(RATIO_RE);
      if (!ratios) continue;
      totalRatios += ratios.length;
      /* Lines inside the `.dark` block are Night; everything else (the Day
         block, the bridge notes at the top, the utilities layer at the
         bottom) documents Day values unless a PROSE entry says otherwise. */
      const themeName =
        start >= NIGHT_START && start < NIGHT_END ? "Night" : "Day";
      const decl = DECL_RE.exec(line);
      if (decl) {
        const token = decl[1];
        const registered =
          DECL_CLAIMS[token] ??
          (byToken.has(token)
            ? [{ a: token, b: byToken.get(token)!.against }]
            : undefined);
        if (!registered || registered.length !== ratios.length) {
          unregistered.push(line.trim());
          continue;
        }
        sites.push({ line, index: start, themeName, claims: registered });
        continue;
      }
      const prose = PROSE.find((p) => line.includes(p.find));
      if (!prose || prose.claims.length !== ratios.length) {
        unregistered.push(line.trim());
        continue;
      }
      sites.push({ line, index: start, themeName: prose.theme, claims: prose.claims });
    }
  }

  it("every ratio written in globals.css is REGISTERED — nothing is skipped", () => {
    expect(
      unregistered,
      `globals.css states a contrast ratio this guard has no pairing for. Register it in DECL_CLAIMS/PROSE (or as null if it is a floor, not a measurement):\n  ${unregistered.join("\n  ")}`,
    ).toEqual([]);
    const covered = sites.reduce((n, s) => n + s.claims.length, 0);
    expect(covered).toBe(totalRatios);
    // The scan must actually be finding things — a broken regex would make
    // every assertion below vanish silently.
    expect(totalRatios).toBeGreaterThan(50);
  });

  for (const site of sites) {
    const ratios = [...site.line.matchAll(RATIO_RE)].map((m) => parseFloat(m[1]));
    site.claims.forEach((claim, i) => {
      if (!claim) return;
      const label = `${site.themeName} ${claim.a} vs ${claim.b}`;
      it(`${label} really is ${ratios[i].toFixed(2)}:1 (${site.line.trim().slice(0, 60)})`, () => {
        const actual = measure(site.themeName, claim, label);
        expect(
          Math.abs(actual - ratios[i]),
          `globals.css claims ${ratios[i]}:1 for ${label} but it measures ${actual.toFixed(2)}:1 — RECOMPUTE the comment, never hand-edit it`,
        ).toBeLessThanOrEqual(0.02);
      });
    });
  }
});


describe("V2.2 palette — the owner's two complaints cannot silently regress", () => {
  /* ── "grayish" — WHAT THE OWNER ACTUALLY ASKED FOR ─────────────────────
     This assertion used to be `R >= B` ("never a COOL grey"), which was too
     weak to guard the requirement: BOTH of the grounds the owner explicitly
     REJECTED satisfy R >= G >= B and would pass it.

       #F4F5F7  the V2.1 cool grey     — "I don't really like the grayish
                                          background"        (R-B −3)
       #F8F5F0  warm bone, attempt 1   — REJECTED, still reads bone (R-B +8)
       #FAF9F7  warm bone, attempt 2   — REJECTED, still reads bone (R-B +3)

     After the second rejection the owner asked for "slightly off white". So
     the requirement is NEUTRALITY, not warmth: the Day ground must have no
     warm cast AND no cool cast. The bound is on total chroma (max channel −
     min channel), which is the only form that rejects all three rejected
     grounds — #FAF9F7 is only 3 levels of chroma and any `>=`-shaped rule
     lets it back in. DO NOT relax this back to a signed comparison; that is
     precisely the "fix" that reintroduces bone.

     NIGHT IS DIFFERENT ON PURPOSE, and its direction REVERSED in V2.2.1.
     V2.2 shipped a warm near-black (#0B0905) and this guard asserted
     STRICTLY WARM. The owner then rejected it outright: "for darkmode on v2
     I dont like how warm it is, it should have a slight tint of blue not
     this yellowish thing". So Night is now asserted STRICTLY COOL — the
     assertion is INVERTED, not deleted, because the reason it exists is
     unchanged: Night must have a deliberate cast of its own, which also
     stops this pair of tests from being satisfiable by making everything
     neutral. Day stays neutral; Night leans blue. */
  const DAY_GROUND_MAX_CHROMA = 1;

  it("Day ground is NEUTRAL — no warm cast and no cool cast", () => {
    const bg = parseHex(DAY["--background"]);
    expect(bg, "Day --background must be an opaque hex").not.toBeNull();
    const [r, g, b] = bg as RGB;
    const chroma = Math.max(r, g, b) - Math.min(r, g, b);
    expect(
      chroma,
      `Day --background ${DAY["--background"]} has a colour cast (chroma ${chroma}). The owner rejected #F8F5F0 (chroma 8) and #FAF9F7 (chroma 3) as "bone" and asked for "slightly off white"`,
    ).toBeLessThanOrEqual(DAY_GROUND_MAX_CHROMA);
    // …and "slightly off white", not white: paper, not a blown highlight.
    expect(DAY["--background"].toLowerCase()).not.toBe("#ffffff");
    expect(Math.max(r, g, b)).toBeLessThan(255);
    expect(Math.min(r, g, b)).toBeGreaterThanOrEqual(244);
  });

  it("the neutrality bound actually rejects every ground the owner turned down", () => {
    /* A bound nobody can fail is worse than no bound. These are the three
       real rejected grounds, run through the same rule. */
    for (const rejected of ["#F4F5F7", "#F8F5F0", "#FAF9F7"]) {
      const [r, g, b] = parseHex(rejected) as RGB;
      expect(
        Math.max(r, g, b) - Math.min(r, g, b),
        `${rejected} would pass the Day neutrality bound — the bound is too loose`,
      ).toBeGreaterThan(DAY_GROUND_MAX_CHROMA);
    }
    // …and the shipped ground passes it, so the rule is satisfiable.
    const [r, g, b] = parseHex(DAY["--background"]) as RGB;
    expect(Math.max(r, g, b) - Math.min(r, g, b)).toBeLessThanOrEqual(DAY_GROUND_MAX_CHROMA);
  });

  it("Night ground stays COOL near-black — its identity, not a dimmed Day", () => {
    const [r, g, b] = parseHex(NIGHT["--background"]) as RGB;
    expect(
      b,
      `Night --background ${NIGHT["--background"]} lost its blue cast — the owner rejected the warm/yellow near-black`,
    ).toBeGreaterThan(r);
    expect(b).toBeGreaterThan(g);
    // A "slight tint", not a navy: bound the cast so a future pass cannot
    // answer "more blue" by shipping a blue-grey surface.
    expect(b - r, "Night --background is tinted past a slight cast").toBeLessThanOrEqual(16);
    expect(luminance([r, g, b]), "Night --background is not near-black").toBeLessThan(0.02);
  });

  for (const [themeName, theme] of THEMES) {
    /* "unsaturated": the goal is EIGHT DISTINCT HUES, so that is what is
       asserted — the old 30-degree bucket count alone let duplicate slots
       through (eight identical hexes occupy one bucket per pair and could
       still reach the bucket floor). The rejected V2.1 ramp was eight
       lightness steps of one navy: one bucket, one hue. */
    it(`${themeName} chart ramp is eight DISTINCT hues, not eight shades of one`, () => {
      const hexes: string[] = [];
      const hues: number[] = [];
      for (let i = 1; i <= 8; i++) {
        const raw = theme[`--chart-${i}`];
        const rgb = parseHex(raw);
        expect(rgb, `--chart-${i} must be an opaque hex`).not.toBeNull();
        const h = hueOf(rgb as RGB);
        expect(h, `--chart-${i} is achromatic`).not.toBeNull();
        hexes.push(raw.toLowerCase());
        hues.push(h as number);
      }

      // 1. Eight distinct COLOURS — no slot may repeat another.
      expect(
        new Set(hexes).size,
        `chart ramp has duplicate slots (${hexes.join(", ")}) — two series would be indistinguishable`,
      ).toBe(8);

      // 2. Eight distinct HUES, separated enough to actually read apart. The
      //    shipped minimum gap is 10.58 degrees (Night --chart-1 228 vs
      //    --chart-5 239); duplicates score 0 and fail here first.
      const MIN_HUE_SEPARATION = 10;
      let closest = 360;
      let closestPair = "";
      for (let i = 0; i < hues.length; i++) {
        for (let j = i + 1; j < hues.length; j++) {
          const d = Math.abs(hues[i] - hues[j]);
          const gap = Math.min(d, 360 - d);
          if (gap < closest) {
            closest = gap;
            closestPair = `--chart-${i + 1} (${Math.round(hues[i])}) and --chart-${j + 1} (${Math.round(hues[j])})`;
          }
        }
      }
      expect(new Set(hues).size, `chart ramp reuses a hue exactly`).toBe(8);
      expect(
        closest,
        `${closestPair} are only ${closest.toFixed(1)} degrees apart — the ramp is collapsing back toward one hue`,
      ).toBeGreaterThanOrEqual(MIN_HUE_SEPARATION);

      // 3. …and the original spread bound, kept so this can only get stricter.
      const bucketCount = new Set(hues.map((h) => Math.floor(h / 30))).size;
      expect(
        bucketCount,
        `chart ramp occupies only ${bucketCount} distinct 30-degree hue buckets (${hues
          .map((h) => Math.round(h))
          .join(", ")}) — this is the monochrome dashboard the owner rejected`,
      ).toBeGreaterThanOrEqual(6);
    });

    /* Trend up/down must stay SEMANTIC — green and red — not decorative. */
    it(`${themeName} keeps --chart-positive green and --chart-negative red`, () => {
      const pos = hueOf(parseHex(theme["--chart-positive"]) as RGB) as number;
      const neg = hueOf(parseHex(theme["--chart-negative"]) as RGB) as number;
      expect(pos, `--chart-positive hue ${Math.round(pos)} is not green`).toBeGreaterThanOrEqual(90);
      expect(pos).toBeLessThanOrEqual(180);
      expect(neg < 30 || neg > 330, `--chart-negative hue ${Math.round(neg)} is not red`).toBe(true);
    });
  }

  /* The platform colours are BRAND, not palette: they are pinned by value on
     purpose, and a warming pass must not drift them. */
  it("leaves the platform brand colours exactly alone", () => {
    expect(DAY["--chart-instagram"].toLowerCase()).toBe("#e1306c");
    expect(DAY["--chart-tiktok"].toLowerCase()).toBe("#0ea5b7");
    expect(DAY["--chart-youtube"].toLowerCase()).toBe("#ef4444");
    expect(DAY["--chart-facebook"].toLowerCase()).toBe("#1877f2");
    expect(DAY["--color-instagram"].toLowerCase()).toBe("#e1306c");
  });

  /* #3791E3 is the perceived fill. Text/links use the darker sibling. */
  it("keeps #3791E3 as the perceived fill and a darker sibling as Day text", () => {
    expect(DAY["--accent-fill"].toLowerCase()).toBe("#3791e3");
    expect(DAY["--link"].toLowerCase()).toBe("#0b62c4");
    expect(DAY["--chart-1"].toLowerCase()).toBe("#3791e3");
    expect(NIGHT["--accent-fill"].toLowerCase()).toBe("#3791e3");
  });

  /* Every alpha tint must be keyed off a base that MATCHES ITS GROUND, or the
     ground goes muddy under it — the exact failure the cool rgba(27,42,74,a)
     base caused on the warm Day ground.

     The direction is therefore PER-THEME, not global. Day is tinted warm
     (rgba(47,41,31,a)). Night was too until V2.2.1, when the owner rejected
     the yellow cast; a warm tint over the new blue-leading ground is the same
     muddiness in the other direction, so Night's tints are asserted COOL. */
  const TINT_IS_WARM: Record<string, boolean> = { Day: true, Night: false };

  for (const [themeName, theme] of THEMES) {
    const wantWarm = TINT_IS_WARM[themeName];
    it(`${themeName} alpha tints use a ${wantWarm ? "warm" : "cool"} base`, () => {
      const tinted = [
        "--surface-secondary",
        "--surface-hover",
        "--glass-hover",
        "--glass-border",
        "--hairline",
        "--border-strong",
        "--gridline",
        "--chart-grid",
        "--input-border",
      ];
      for (const t of tinted) {
        const v = parseRgba(theme[t]);
        expect(v, `${themeName} ${t} should be an rgba() tint (got ${theme[t]})`).not.toBeNull();
        const [r, , b] = (v as { rgb: RGB }).rgb;
        if (wantWarm) {
          expect(r, `${themeName} ${t} is tinted with a COOL base (${theme[t]})`).toBeGreaterThan(b);
        } else {
          expect(b, `${themeName} ${t} is tinted with a WARM base (${theme[t]})`).toBeGreaterThan(r);
        }
      }
    });
  }
});

describe("V2.2 palette — the visual spec agrees with the CSS", () => {
  /* docs/design/ripple-v2-visual-spec.md restates the palette in tables. A
     spec that disagrees with the shipped tokens is how "the spec was not the
     problem, ADOPTION was" happens; this re-derives both sides.

     The data-viz table was already covered. The MAIN Day/Night palette tables
     and the surrounding prose were NOT, which is where most of the stale
     claims were hiding when the ground moved. They are covered now, and — as
     in globals.css — COMPLETENESS is asserted: every "N.NN:1" anywhere in the
     document must be accounted for, so a new claim cannot be added without a
     pairing. */
  const SPEC = readFileSync(
    join(__dirname, "..", "..", "docs", "design", "ripple-v2-visual-spec.md"),
    "utf8",
  );
  const SPEC_LINES = SPEC.split("\n");

  /* ── the data-viz table (unchanged contract) ───────────────────────────── */
  const ROW =
    /^\|\s*`(--chart-[a-z0-9-]+)`\s*\|\s*`(#[0-9A-Fa-f]{6})`[^|]*\|\s*([\d.]+):1\s*\|\s*`(#[0-9A-Fa-f]{6})`[^|]*\|\s*([\d.]+):1\s*\|/;
  const rows = SPEC_LINES.map((l) => ROW.exec(l)).filter(
    (m): m is RegExpExecArray => m !== null,
  );

  it("finds the data-viz table in the spec", () => {
    // If the table is renamed or removed this must fail loudly, not vacuously pass.
    expect(rows.length).toBeGreaterThanOrEqual(15);
  });

  for (const m of rows) {
    const [, token, dayHex, dayRatio, nightHex, nightRatio] = m;
    it(`${token} matches globals.css in both themes`, () => {
      expect(DAY[token]?.toLowerCase(), `spec says Day ${token} = ${dayHex}`).toBe(
        dayHex.toLowerCase(),
      );
      expect(NIGHT[token]?.toLowerCase(), `spec says Night ${token} = ${nightHex}`).toBe(
        nightHex.toLowerCase(),
      );
      const dayActual = contrast(
        resolve(DAY, token, "--background", `Day ${token}`),
        resolve(DAY, "--background", token, `Day ${token}`),
      );
      const nightActual = contrast(
        resolve(NIGHT, token, "--background", `Night ${token}`),
        resolve(NIGHT, "--background", token, `Night ${token}`),
      );
      expect(
        Math.abs(dayActual - parseFloat(dayRatio)),
        `spec claims Day ${token} ${dayRatio}:1, measures ${dayActual.toFixed(2)}:1`,
      ).toBeLessThanOrEqual(0.02);
      expect(
        Math.abs(nightActual - parseFloat(nightRatio)),
        `spec claims Night ${token} ${nightRatio}:1, measures ${nightActual.toFixed(2)}:1`,
      ).toBeLessThanOrEqual(0.02);
    });
  }

  /* ── the MAIN palette tables ────────────────────────────────────────────
     Rows are named symbolically (`text`, `faint`, `sel`…). The name→token map
     and the ordered pairing per ratio are the contract; every colour is still
     read out of globals.css. `null` = a mention that states a floor rather
     than measuring anything. The hex in each row is checked against the token
     too, so the table cannot name one colour and measure another. */
  type SpecRow = { token: string | null; claims: ReadonlyArray<Claim | null> };
  const DAY_ROWS: Record<string, SpecRow> = {
    bg: { token: "--background", claims: [] },
    raised: { token: "--surface", claims: [] },
    text: {
      token: "--foreground",
      claims: [
        { a: "--foreground", b: "--background" },
        { a: "--foreground", b: "--surface" },
      ],
    },
    muted: {
      token: "--glass-text-muted",
      claims: [
        { a: "--glass-text-muted", b: "--background" },
        { a: "--glass-text-muted", b: "--surface" },
      ],
    },
    faint: {
      token: "--glass-text-dim",
      claims: [{ a: "--glass-text-dim", b: "--background" }],
    },
    accent: {
      token: "--link",
      claims: [
        { a: "--link", b: "--background" },
        { a: "--accent-fill-label", b: "--accent-fill" },
      ],
    },
    "accent-hover": {
      token: "--color-primary-hover",
      claims: [{ a: "#FFFFFF", b: "--color-primary-hover" }],
    },
    hairline: { token: "--hairline", claims: [] },
    border: {
      token: "--border-strong",
      claims: [{ a: "--border-strong", b: "--background" }],
    },
    sel: {
      token: "--sel",
      claims: [{ a: "--foreground", b: "--sel", bOver: "--background" }],
    },
    loud: {
      token: "--loud",
      claims: [
        { a: "--loud-text", b: "--loud" },
        { a: "--loud-muted", b: "--loud" },
        { a: "--loud-link", b: "--loud" },
      ],
    },
    "loud-link": {
      token: "--loud-link",
      claims: [
        { a: "--link", aTheme: "Day", b: "--loud" },
        { a: "--loud-link", b: "--loud" },
      ],
    },
    "loud-border": {
      token: "--loud-border",
      claims: [{ a: "--loud-border", aOver: "--accent-fill", b: "--loud" }],
    },
    elevated: {
      token: "--elevated",
      claims: [{ a: "--foreground", aTheme: "Night", b: "--elevated" }],
    },
    gridline: { token: "--gridline", claims: [] },
    ok: {
      token: "--color-success",
      claims: [
        { a: "--color-success", b: "--background" },
        { a: "#FFFFFF", b: "--color-success" },
      ],
    },
    warn: {
      token: "--color-warning",
      claims: [
        { a: "--color-warning", b: "--background" },
        { a: "#FFFFFF", b: "--color-warning" },
      ],
    },
    danger: {
      token: "--color-danger",
      claims: [
        { a: "--color-danger", b: "--background" },
        { a: "#FFFFFF", b: "--danger-fill" },
      ],
    },
    scrim: { token: "--scrim", claims: [] },
  };
  const NIGHT_ROWS: Record<string, SpecRow> = {
    bg: { token: "--background", claims: [] },
    raised: { token: "--surface", claims: [{ a: "--foreground", b: "--surface" }] },
    elevated: {
      token: "--elevated",
      claims: [{ a: "--foreground", b: "--elevated" }],
    },
    text: { token: "--foreground", claims: [{ a: "--foreground", b: "--background" }] },
    muted: {
      token: "--glass-text-muted",
      claims: [
        { a: "--glass-text-muted", b: "--background" },
        { a: "--glass-text-muted", b: "--surface" },
      ],
    },
    faint: {
      token: "--glass-text-dim",
      claims: [
        { a: "--glass-text-dim", b: "--background" },
        { a: "--glass-text-dim", b: "--surface" },
      ],
    },
    "accent (fill)": {
      token: "--accent-fill",
      claims: [
        { a: "--accent-fill", b: "--background" },
        { a: "--accent-fill-label", b: "--accent-fill" },
      ],
    },
    "accent-hover": { token: null, claims: [] },
    "link / focus": {
      token: "--link",
      claims: [
        { a: "--link", b: "--background" },
        { a: "--link", b: "--elevated" },
      ],
    },
    hairline: { token: "--hairline", claims: [] },
    border: {
      token: "--border-strong",
      claims: [{ a: "--border-strong", b: "--background" }],
    },
    sel: {
      token: "--sel",
      claims: [{ a: "--foreground", b: "--sel", bOver: "--background" }],
    },
    loud: { token: "--loud", claims: [] },
    ok: { token: "--color-success", claims: [{ a: "--color-success", b: "--background" }] },
    warn: {
      token: "--color-warning",
      claims: [
        { a: "--color-warning", b: "--background" },
        { a: "--color-warning", b: "--elevated" },
      ],
    },
    danger: {
      token: "--color-danger",
      claims: [
        { a: "--color-danger", b: "--background" },
        { a: "--color-danger", b: "--elevated" },
      ],
    },
    "danger (fill)": {
      token: "--danger-fill",
      claims: [{ a: "#FFFFFF", b: "--danger-fill" }],
    },
  };

  /** Prose claims, keyed by a unique substring of the line they appear on. */
  const SPEC_PROSE: ReadonlyArray<{
    find: string;
    theme: string;
    claims: ReadonlyArray<Claim | null>;
  }> = [
    {
      find: "improves slightly (ink 13.04",
      theme: "Day",
      claims: [
        { a: "--foreground", b: "--background" },
        { a: "--glass-text-muted", b: "--background" },
        { a: "--glass-text-dim", b: "--background" },
        { a: "--link", b: "--background" },
      ],
    },
    {
      find: "It lands on the structural ratios",
      theme: "Day",
      claims: [
        { a: "--border-strong", b: "--background" },
        { a: "--border-strong", b: "--surface" },
      ],
    },
    /* V2.2's Night warming prose used to restate four Night ratios inline.
       V2.2.1 reversed that warming, so those numbers became history dressed
       as measurements — the paragraph now defers to the Night table and
       states none of its own. What remains registered here is the V2.2.1
       correction sentence, whose two numbers ARE current: they are the only
       Night ratios the hue rotation moved. */
    {
      find: "two, which moved because the ground beneath them did",
      theme: "Night",
      claims: [
        { a: "--border-strong", b: "--background" },
        // `sel` is a translucent tint: composite it over the ground, exactly
        // as the Night table's own `sel` row does, or this measures the raw
        // pigment against chalk (1.11:1) instead of the selected row.
        { a: "--foreground", b: "--sel", bOver: "--background" },
      ],
    },
    {
      find: "measures better:",
      theme: "Day",
      claims: [
        { a: "--accent-fill-label", b: "--accent-fill" },
        { a: "--link", b: "--background" },
      ],
    },
    {
      find: "text. In Night the eight are tuned to a common",
      theme: "Night",
      claims: [null], // the design target the eight are tuned to, not a measurement
    },
    {
      find: "**Semantic slots keep their meaning and are text-safe",
      theme: "Day",
      claims: [null], // states the AA floor
    },
    {
      find: "they sit at 2.84",
      theme: "Day",
      claims: [
        { a: "--chart-tiktok", b: "--background" },
        { a: "--chart-instagram", b: "--background" },
      ],
    },
    {
      find: "- Body text ≥ **4.5:1**",
      theme: "Day",
      claims: [null], // the accessibility floors themselves
    },
    {
      find: "border — sky fill is",
      theme: "Night",
      claims: [{ a: "--accent-fill", b: "--loud" }],
    },
  ];

  /* ── scan + completeness ────────────────────────────────────────────────
     Every ratio in the document must land in exactly one bucket: a palette
     row, a data-viz row, or a registered prose line. */
  /** A row's cells, backticks stripped — `| \`accent\` (fill) | …` → "accent (fill)". */
  function cells(line: string): string[] {
    return line
      .split("|")
      .slice(1, -1)
      .map((cell) => cell.replace(/`/g, " ").replace(/\s+/g, " ").trim());
  }
  const DAY_TABLE_AT = SPEC.indexOf("### Day (light)");
  const NIGHT_TABLE_AT = SPEC.indexOf("### Night (dark)");
  const CHART_TABLE_AT = SPEC.indexOf("| Slot | Day | Day ratio");

  type SpecSite = { line: string; themeName: string; claims: ReadonlyArray<Claim | null> };
  const specSites: SpecSite[] = [];
  const specUnregistered: string[] = [];
  let specTotal = 0;
  {
    let offset = 0;
    for (const line of SPEC_LINES) {
      const start = offset;
      offset += line.length + 1;
      const ratios = line.match(RATIO_RE);
      if (!ratios) continue;
      specTotal += ratios.length;

      // Data-viz rows: the two ratios the ROW contract already checks, plus
      // any "(<4.5:1)" graphic-only note, which states a floor.
      if (ROW.test(line)) {
        const extra = ratios.length - 2;
        if (extra < 0) {
          specUnregistered.push(line.trim());
          continue;
        }
        specSites.push({
          line,
          themeName: "Day",
          claims: [null, null, ...Array<null>(extra).fill(null)],
        });
        continue;
      }

      if (line.startsWith("|") && start > DAY_TABLE_AT && start < CHART_TABLE_AT) {
        const inNight = start > NIGHT_TABLE_AT;
        const themeName = inNight ? "Night" : "Day";
        const table = inNight ? NIGHT_ROWS : DAY_ROWS;
        const name = cells(line)[0];
        const row = name === undefined ? undefined : table[name];
        if (!row || row.claims.length !== ratios.length) {
          specUnregistered.push(line.trim());
          continue;
        }
        specSites.push({ line, themeName, claims: row.claims });
        continue;
      }

      const prose = SPEC_PROSE.find((p) => line.includes(p.find));
      if (!prose || prose.claims.length !== ratios.length) {
        specUnregistered.push(line.trim());
        continue;
      }
      specSites.push({ line, themeName: prose.theme, claims: prose.claims });
    }
  }

  it("every ratio written in the spec is REGISTERED — nothing is skipped", () => {
    expect(
      specUnregistered,
      `the spec states a contrast ratio this guard has no pairing for. Register it in DAY_ROWS/NIGHT_ROWS/SPEC_PROSE (or as null if it states a floor):\n  ${specUnregistered.join("\n  ")}`,
    ).toEqual([]);
    expect(specSites.reduce((n, s) => n + s.claims.length, 0)).toBe(specTotal);
    expect(specTotal, "the spec scan found almost nothing — check the regex").toBeGreaterThan(60);
  });

  it("the palette tables name the same colours globals.css declares", () => {
    /* A row may not name one hex and measure another; this is what makes the
       ratio checks below meaningful rather than self-consistent. */
    let checked = 0;
    for (const [table, theme, themeName, at, until] of [
      [DAY_ROWS, DAY, "Day", DAY_TABLE_AT, NIGHT_TABLE_AT],
      [NIGHT_ROWS, NIGHT, "Night", NIGHT_TABLE_AT, CHART_TABLE_AT],
    ] as const) {
      const segment = SPEC.slice(at, until);
      for (const line of segment.split("\n")) {
        if (!line.startsWith("|")) continue;
        const [name, value] = cells(line);
        const row = table[name];
        if (!row || !row.token || !value) continue;
        const declared = theme[row.token];
        expect(declared, `${themeName} ${row.token} missing from globals.css`).toBeDefined();
        expect(
          declared.replace(/\s+/g, "").toLowerCase(),
          `spec row \`${name}\` says ${value} but globals.css declares ${row.token}: ${declared}`,
        ).toBe(value.replace(/\s+/g, "").toLowerCase());
        checked += 1;
      }
    }
    expect(checked, "no palette rows matched — the tables have moved").toBeGreaterThanOrEqual(30);
  });

  for (const site of specSites) {
    const ratios = [...site.line.matchAll(RATIO_RE)].map((m) => parseFloat(m[1]));
    site.claims.forEach((claim, i) => {
      if (!claim) return;
      const label = `spec ${site.themeName} ${claim.a} vs ${claim.b}`;
      it(`${label} really is ${ratios[i].toFixed(2)}:1 (${site.line.trim().slice(0, 56)})`, () => {
        const actual = measure(site.themeName, claim, label);
        expect(
          Math.abs(actual - ratios[i]),
          `the spec claims ${ratios[i]}:1 for ${label} but it measures ${actual.toFixed(2)}:1 — RECOMPUTE, never hand-edit`,
        ).toBeLessThanOrEqual(0.02);
      });
    });
  }
});


describe("V2.2 palette — component docblocks do not quote a stale ratio", () => {
  /* ── WHY THIS EXISTS ──────────────────────────────────────────────────────
     Everything above guards app/globals.css and the visual spec. NEITHER
     covered the ~50 component files that also state a measured ratio in a
     comment, and when the ground moved to the neutral off-white those went
     stale in silence: eight of them were found by hand, and nine more by this
     scan the first time it ran. A comment claiming a ratio it does not have is
     worse than no comment — this repo has been bitten by exactly that four
     times — and a claim nothing re-derives is a claim that WILL rot.

     ── WHY IT IS ANCHORED ON A HEX, AND NOT ON EVERY "N.NN:1" ───────────────
     A component comment says all sorts of things with a colon-one in them:
     accessibility FLOORS ("must clear 4.5:1"), historical values, approximate
     measurements of a runtime-derived brand colour ("~4.8:1"), and ratios
     against a poster frame or a user-chosen brand primary — none of which this
     file can or should re-derive. A per-file pairing table for all of them was
     judged (correctly) too large to be trustworthy: a table nobody can check
     is a guard that agrees with whatever it is told.

     So the scan takes the subset that IS mechanically checkable and is exactly
     the subset that goes stale when the palette moves: a comment that quotes a
     PALETTE HEX and a ratio next to it. The hex says which colour, the nearest
     preceding theme word says which ground, and app/globals.css says what both
     of those are worth today. Nothing is restated here.

     The FILE SET is derived from the tree, not listed, so a new component with
     a claim is covered the day it lands. The PAIRINGS that are not
     "this colour on that theme's ground" are registered below, one entry each,
     and completeness is asserted: an unregistered site that does not satisfy
     the default rule FAILS. There is no skip path. */

  const SCAN_ROOTS = ["app", "components"];
  const CODE_ROOT = join(__dirname, "..", "..");
  const EXCLUDED_DIRS = new Set(["node_modules", "__tests__", ".next", ".claude"]);

  function listSourceFiles(dir: string): string[] {
    const out: string[] = [];
    for (const entry of readdirSync(dir)) {
      if (EXCLUDED_DIRS.has(entry)) continue;
      const full = join(dir, entry);
      if (statSync(full).isDirectory()) {
        out.push(...listSourceFiles(full));
        continue;
      }
      if (/\.(ts|tsx|css)$/.test(entry) && !/\.test\.(ts|tsx)$/.test(entry)) {
        out.push(full);
      }
    }
    return out;
  }

  /**
   * Comment PARAGRAPHS, not comments: a run of consecutive `//` lines is one
   * paragraph, because the theme word and the hex it qualifies routinely sit on
   * different lines ("… Day #077453 5.54:1 /" / "… Night #3FCFA4 10.12:1").
   * Splitting them would silently mis-attribute half of every such claim to the
   * wrong ground — and a wrongly-grounded claim that happens to pass is the
   * worst outcome available here.
   *
   * `.css` has no line comments; `//` inside a `url(https://…)` is excluded by
   * requiring the two slashes not to follow a colon.
   */
  function commentParagraphs(source: string, isCss: boolean): string[] {
    const out: string[] = [];
    for (const m of source.matchAll(/\/\*[\s\S]*?\*\//g)) out.push(m[0]);
    if (isCss) return out;
    const withoutBlocks = source.replace(/\/\*[\s\S]*?\*\//g, "\n");
    let run: string[] = [];
    for (const line of withoutBlocks.split("\n")) {
      const lineComment = /(?:^|[^:/])\/\/(.*)$/.exec(line);
      if (lineComment) {
        run.push(lineComment[1]);
      } else if (run.length) {
        out.push(run.join("\n"));
        run = [];
      }
    }
    if (run.length) out.push(run.join("\n"));
    return out;
  }

  /**
   * `#RRGGBB` … `N.NN:1`, with NO other hex in between — so "Day #002FA7 /
   * #FFFFFF = 10.69:1" attributes the ratio to the white label it is a ratio
   * of, never to the fill before it.
   */
  const CLAIM = /#([0-9a-f]{6})(?![0-9a-f])((?:(?!#[0-9a-f]{6})[\s\S]){0,70}?)(\d+\.\d+):1/gi;

  type Site = {
    file: string;
    hex: string;
    ratio: number;
    paragraph: string;
    /** Theme named nearest BEFORE the hex; Day when nothing says otherwise. */
    theme: string;
  };

  function themeBefore(paragraph: string, at: number): string {
    const before = paragraph.slice(0, at);
    const night = Math.max(before.lastIndexOf("Night"), before.lastIndexOf("night"),
                           before.lastIndexOf("Dark"), before.lastIndexOf("dark"));
    const day = Math.max(before.lastIndexOf("Day"), before.lastIndexOf("day"),
                         before.lastIndexOf("Light"), before.lastIndexOf("light"));
    return night > day ? "Night" : "Day";
  }

  const sites: Site[] = [];
  const scanned = SCAN_ROOTS.flatMap((root) => listSourceFiles(join(CODE_ROOT, root)));
  for (const full of scanned) {
    const rel = relative(CODE_ROOT, full).split(sep).join("/");
    if (rel === "app/globals.css") continue; // owned by the guards above
    const source = readFileSync(full, "utf8");
    for (const paragraph of commentParagraphs(source, rel.endsWith(".css"))) {
      for (const m of paragraph.matchAll(CLAIM)) {
        sites.push({
          file: rel,
          hex: `#${m[1].toUpperCase()}`,
          ratio: parseFloat(m[3]),
          paragraph,
          theme: themeBefore(paragraph, m.index ?? 0),
        });
      }
    }
  }

  /* ── THE REGISTERED PAIRINGS ───────────────────────────────────────────────
     Everything NOT listed here is measured by the default rule: the hex, on
     the named theme's `--background`. These are the sites that measure
     something else, plus the ones whose number is not a measurement at all.
     `claim: null` means "this is not a palette measurement", and every entry
     says which. Keyed by file + a unique substring of the comment, so an entry
     cannot silently detach from the sentence it is about. */
  const REGISTERED: ReadonlyArray<{
    file: string;
    find: string;
    hex: string;
    claim: Claim | null;
  }> = [
    {
      file: "app/brand/dashboard/LatestPostsSection.tsx",
      find: "the glyph's contrast over ANY thumbnail",
      hex: "#0C1428",
      // chalk on the display fill — the plate is the point, not the ground.
      claim: { a: "--loud-text", b: "--loud" },
    },
    {
      file: "components/ui/EmptyState.tsx",
      find: "room lights\"), and Day's `--link` (#0B62C4) measures",
      hex: "#0B62C4",
      // Day's link ON the display fill: the reason --loud-link had to exist.
      claim: { a: "--link", b: "--loud" },
    },
    {
      file: "app/onboarding/brand/page.tsx",
      find: "display fill). It cannot be --link, which is #0B62C4 in Day",
      hex: "#0B62C4",
      // Same pairing as EmptyState's — the progress rail is on the same fill.
      claim: { a: "--link", b: "--loud" },
    },
    {
      file: "app/brand/dashboard/BrandTopVideosSection.tsx",
      find: "colour and measures 3.76:1 on the light card",
      hex: "#F87171",
      /* The ratio belongs to the DAY youtube series colour on the raised card,
         not to the Night value the parenthesis happens to end on: the comment
         quotes the token's pair "(#ef4444 / #f87171)" and then measures the
         light one. The scan attributes a ratio to the nearest preceding hex,
         which is the right default and wrong here. */
      claim: { a: "--chart-youtube", b: "--surface" },
    },
    {
      file: "components/campaigns/wizard/JoinStepConnect.tsx",
      find: "4.34:1. That clears AA for large text but NOT the",
      hex: "#E1306C",
      // The white LABEL on the Instagram brand fill — a documented KNOWN GAP
      // (4.34 < 4.5), deliberately not on the ground.
      claim: { a: "#FFFFFF", b: "--color-instagram" },
    },
    {
      file: "components/auth/RippleField.tsx",
      find: "the wave train in `--loud-link`",
      hex: "#7C96FF",
      claim: { a: "--loud-link", b: "--loud" },
    },
    {
      file: "components/org/OrgResourcePicker.tsx",
      find: "themed token measures",
      hex: "#DC2626",
      // NOT a palette hex: the retired raw red, quoted approximately ("~4.7:1")
      // against a RUNTIME brand-themed surface. Nothing static can re-derive it.
      claim: null,
    },
    {
      file: "components/invites/InviteLandingCard.tsx",
      find: "cannot keep a white glyph",
      hex: "#3791E3",
      // White ON the sky fill — the reason accentFillLabel exists. Not the
      // fill against the Day ground (that pairing is 3.18:1).
      claim: { a: "#FFFFFF", b: "--accent-fill" },
    },
    {
      file: "components/editor/EditorQueueView.tsx",
      find: "with `--color-primary-foreground`",
      hex: "#FFFFFF",
      // The label ON the Day primary, not on the ground.
      claim: { a: "#FFFFFF", b: "--color-primary" },
    },
    {
      file: "components/editor/EditorQueueView.tsx",
      find: "with `--color-primary-foreground`",
      hex: "#0C1428",
      // "…far above the 4.5:1 floor" — a floor, not a measurement.
      claim: null,
    },
  ];

  function registrationFor(site: Site) {
    return REGISTERED.find(
      (r) => r.file === site.file && r.hex === site.hex && site.paragraph.includes(r.find),
    );
  }

  it("the scan is not silently empty (walker, regex and file set all alive)", () => {
    expect(scanned.length).toBeGreaterThan(500);
    expect(sites.length).toBeGreaterThanOrEqual(20);
    // …and the DEFAULT rule — the one that catches a moved palette — must be
    // carrying most of the load, not be a rump behind a wall of exceptions.
    const defaulted = sites.filter((s) => !registrationFor(s));
    expect(defaulted.length).toBeGreaterThanOrEqual(15);
  });

  it("every registered pairing still matches a real comment (the list only shrinks)", () => {
    const stale = REGISTERED.filter(
      (r) => !sites.some((s) => s.file === r.file && s.hex === r.hex && s.paragraph.includes(r.find)),
    ).map((r) => `${r.file} :: ${r.find} :: ${r.hex}`);
    expect(
      stale,
      "these registrations no longer match any comment — delete them, or the exception outlives the sentence it excused",
    ).toEqual([]);
  });

  for (const site of sites) {
    const reg = registrationFor(site);
    if (reg && reg.claim === null) continue;
    const claim: Claim = reg?.claim ?? { a: site.hex, b: "--background" };
    const label = `${site.file} ${site.hex} (${site.theme})`;
    it(`${label} really is ${site.ratio.toFixed(2)}:1`, () => {
      const actual = measure(site.theme, claim, label);
      expect(
        Math.abs(actual - site.ratio),
        `${site.file} claims ${site.ratio}:1 for ${site.hex} on the ${site.theme} ground but it measures ${actual.toFixed(2)}:1 — RECOMPUTE from app/globals.css, never hand-edit. If the comment measures a DIFFERENT pairing, register it above.`,
      ).toBeLessThanOrEqual(0.02);
    });
  }
});

/**
 * The accent (--color-primary) and its label.
 *
 * The block above was green for the whole time dark mode shipped
 * --color-primary: #3b82f6 with a #ffffff label at 3.68:1, because it only
 * ever tested the semantic trio and --link. Every filled button in dark mode
 * failed AA and nothing said so. These cases cover that pair.
 *
 * The accent is now ONE value used in both themes. The old 600/500 swap was
 * the mechanism of the failure: stepping up the scale to stay visible on the
 * dark canvas is exactly what dropped the label under 4.5:1.
 */
describe("the accent", () => {
  const TAILWIND_BLUE = [
    "#eff6ff", "#dbeafe", "#bfdbfe", "#93c5fd", "#60a5fa",
    "#3b82f6", "#2563eb", "#1d4ed8", "#1e40af", "#1e3a8a", "#172554",
  ];

  it("is the same value in both themes", () => {
    expect(DAY["--color-primary"]).toBe(NIGHT["--color-primary"]);
  });

  it("is a chosen value, not a framework default", () => {
    expect(TAILWIND_BLUE).not.toContain(DAY["--color-primary"].toLowerCase());
  });

  for (const [themeName, theme] of THEMES) {
    it(`${themeName} --color-primary-foreground on --color-primary clears ${AA_TEXT_FLOOR}:1`, () => {
      const fg = hex(theme, "--color-primary-foreground", `${themeName} fg`);
      const bg = hex(theme, "--color-primary", `${themeName} bg`);
      expect(contrast(fg, bg)).toBeGreaterThanOrEqual(AA_TEXT_FLOOR);
    });

    it(`${themeName} --color-primary-hover keeps its label at ${AA_TEXT_FLOOR}:1`, () => {
      const fg = hex(theme, "--color-primary-foreground", `${themeName} fg`);
      const bg = hex(theme, "--color-primary-hover", `${themeName} hover`);
      expect(contrast(fg, bg)).toBeGreaterThanOrEqual(AA_TEXT_FLOOR);
    });

    /* A filled accent is non-text UI, so its floor against the page is 3:1
       (WCAG 1.4.11), not 4.5. One value has to clear it on BOTH canvases. */
    it(`${themeName} --color-primary reads against --background at 3:1`, () => {
      const fg = hex(theme, "--color-primary", `${themeName} primary`);
      const bg = hex(theme, "--background", `${themeName} background`);
      expect(contrast(fg, bg)).toBeGreaterThanOrEqual(3);
    });
  }

  /* The chart set is the one place the spec allows a hue other than the
     accent (RIPPLE-LINEAR-SPEC.md, "Charts are the one exception"), because
     eight tints of one blue cannot be built: the old --chart-8 sat at
     1.75:1 against white and four pairs were under 1.35:1 from each other.

     The old guard here asserted >= 1.4:1 against WHITE for BOTH themes,
     which is the wrong measurement twice over: a dark-theme series is never
     shown on white, and 1.4:1 is far below the 3:1 non-text floor that made
     --chart-8 invisible in the first place. It is replaced by the two things
     the ruling actually requires:
       1. every series clears 3:1 against EVERY ground in its OWN theme, and
       2. every pair in the set is perceptually distinct (CIE76 dE >= 25),
          which is the check a pure luminance ratio cannot make — two hues
          can be 1.05:1 apart in luminance and still obviously different.
     Both are FLOORS, so moving a series further from the ground or further
     from its neighbours stays legal. */
  const CANVASES = ["--background", "--surface", "--surface-secondary"] as const;

  for (const [themeName, theme] of THEMES) {
    for (let n = 1; n <= 8; n++) {
      it(`${themeName} --chart-${n} clears 3:1 on every ground in its own theme`, () => {
        const c = hex(theme, `--chart-${n}`, `${themeName} --chart-${n}`);
        for (const canvas of CANVASES) {
          const bg = hex(theme, canvas, `${themeName} ${canvas}`);
          expect(
            contrast(c, bg),
            `${themeName} --chart-${n} on ${canvas}`
          ).toBeGreaterThanOrEqual(3);
        }
      });
    }

    it(`${themeName} chart series are all distinguishable from each other`, () => {
      const series = Array.from({ length: 8 }, (_, i) =>
        hex(theme, `--chart-${i + 1}`, `${themeName} --chart-${i + 1}`)
      );
      for (let i = 0; i < series.length; i++) {
        for (let j = i + 1; j < series.length; j++) {
          expect(
            deltaE(series[i], series[j]),
            `${themeName} --chart-${i + 1} vs --chart-${j + 1}`
          ).toBeGreaterThanOrEqual(25);
        }
      }
    });
  }

  /* A disabled field must RECEDE in BOTH themes. It used to reuse
     --surface-3 (the interaction tint), which darkens in light and lightens
     in dark: in dark that made the disabled plate ~3.8x brighter than the
     enabled one, so the dead field was the loudest in the row. */
  for (const [themeName, theme] of THEMES) {
    it(`${themeName} a disabled field is darker than an enabled one`, () => {
      const enabled = hex(theme, "--input-bg", `${themeName} --input-bg`);
      const disabled = hex(
        theme,
        "--field-disabled-bg",
        `${themeName} --field-disabled-bg`
      );
      expect(luminance(disabled)).toBeLessThan(luminance(enabled));
    });
  }
});

/** CIE76 dE*ab. Crude next to CIEDE2000, but monotonic enough for a floor. */
function deltaE(a: RGB, b: RGB): number {
  const [l1, a1, b1] = lab(a);
  const [l2, a2, b2] = lab(b);
  return Math.hypot(l1 - l2, a1 - a2, b1 - b2);
}

function lab([r, g, b]: RGB): [number, number, number] {
  const f = (c: number) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  };
  const [R, G, B] = [f(r), f(g), f(b)];
  const X = (0.4124 * R + 0.3576 * G + 0.1805 * B) / 0.95047;
  const Y = 0.2126 * R + 0.7152 * G + 0.0722 * B;
  const Z = (0.0193 * R + 0.1192 * G + 0.9505 * B) / 1.08883;
  const t = (v: number) => (v > 0.008856 ? Math.cbrt(v) : 7.787 * v + 16 / 116);
  return [116 * t(Y) - 16, 500 * (t(X) - t(Y)), 200 * (t(Y) - t(Z))];
}

/**
 * The categorical series read as DIFFERENT COLOURS, not different darknesses.
 *
 * This is the check that was missing while the light theme shipped
 * --chart-2 #03343c (L* 19.2), --chart-4 #5a3400 (L* 25.7) and --chart-5
 * #002357 (L* 14.9): three series that rendered as the same near-black
 * line in a 2px stroke. Everything above stayed green, because:
 *
 *   - the 3:1 rule measures a series against the BACKGROUND, and those three
 *     scored 12.02, 9.73 and 13.60 precisely BECAUSE they were nearly black.
 *     Background contrast says a line is visible; it says nothing at all
 *     about whether two lines are telling apart.
 *   - CIE76 dE counts lightness, so three colours parked at L* 15-26 can be
 *     26+ dE from each other and still all read as black.
 *
 * A categorical palette is separated by HUE at a shared lightness. These
 * three floors say that, on the axis it actually happens on, and they are
 * the ones that turn red on the shipped-and-broken values:
 *
 *   chroma floor   old light min C* 15.3  -> FAILS 25
 *   lightness band old light spread 31.7  -> FAILS 20
 *   chromatic dE   old light min 26.9     -> passed; kept anyway, it is the
 *                                            right axis and it is a floor.
 *
 * Scope is series 1-5, the set a real multi-series chart consumes
 * (/campaigns/[id] "Engagement over time" draws Views, Likes, Comments,
 * Shares and Saved). Both themes are held to it: the dark theme already
 * satisfies all three (C* 30.7, spread 18.1, chromatic dE 31.6) and is the
 * reference the light theme was rebuilt against.
 */
describe("the categorical series are separated by hue, not by darkness", () => {
  const SERIES = [1, 2, 3, 4, 5] as const;
  /** A series must be a COLOUR. Below this it is a grey with a tint. */
  const CHROMA_FLOOR = 25;
  /** Widest L* spread allowed across the set, in L* units. */
  const LIGHTNESS_BAND = 20;
  /** Pairwise distance in the a*b* plane ONLY, with lightness removed. */
  const CHROMATIC_DE_FLOOR = 25;

  const chroma = (c: RGB) => {
    const [, a, b] = lab(c);
    return Math.hypot(a, b);
  };
  /** CIE76 dE with the L* term dropped: what is left when a 2px stroke is
   *  too thin for a lightness difference to register as anything but "dark". */
  const chromaticDeltaE = (x: RGB, y: RGB) => {
    const [, a1, b1] = lab(x);
    const [, a2, b2] = lab(y);
    return Math.hypot(a1 - a2, b1 - b2);
  };

  for (const [themeName, theme] of THEMES) {
    const series = SERIES.map((n) =>
      hex(theme, `--chart-${n}`, `${themeName} --chart-${n}`)
    );

    for (const [i, n] of SERIES.entries()) {
      it(`${themeName} --chart-${n} carries real chroma (C* >= ${CHROMA_FLOOR})`, () => {
        expect(chroma(series[i])).toBeGreaterThanOrEqual(CHROMA_FLOOR);
      });
    }

    it(`${themeName} the series sit in one lightness band (L* spread <= ${LIGHTNESS_BAND})`, () => {
      const ls = series.map((c) => lab(c)[0]);
      expect(Math.max(...ls) - Math.min(...ls)).toBeLessThanOrEqual(LIGHTNESS_BAND);
    });

    it(`${themeName} every pair differs in HUE/CHROMA alone (>= ${CHROMATIC_DE_FLOOR})`, () => {
      for (let i = 0; i < series.length; i++) {
        for (let j = i + 1; j < series.length; j++) {
          expect(
            chromaticDeltaE(series[i], series[j]),
            `${themeName} --chart-${SERIES[i]} vs --chart-${SERIES[j]}`
          ).toBeGreaterThanOrEqual(CHROMATIC_DE_FLOOR);
        }
      }
    });
  }
});
