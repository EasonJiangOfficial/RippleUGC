/**
 * Ripple V2 design-language page — the two contracts nothing else holds.
 *
 * 1. THE MONO FONT CROSSES A FILE BOUNDARY. `page.tsx` loads Geist Mono via
 *    next/font and names the CSS variable it exposes; the stylesheet inside
 *    `DesignLanguageClient.tsx` reads that name back with `var(...)`. The two
 *    strings are hand-typed in different files and nothing links them, so a
 *    rename on either side degrades every mono voice (.dl-mono, .dl-micro,
 *    .dl-num — the whole "everything counted is mono" rule) to the system
 *    fallback, silently and in every screenshot. The component test
 *    deliberately EXEMPTS `--dl-font-mono` from its token sweep ("declared on
 *    the wrapper in page.tsx"), and the route test mocks next/font and throws
 *    the options away — so this seam is checked in neither.
 *
 * 2. THE TYPE SCALE PRINTS ITS OWN SPEC. Each row of the type-scale specimen
 *    renders a sample in a class and, beside it, a hand-typed spec string
 *    ("32 / 1.1 / -2.5%"). That is the same drift hazard the palette had with
 *    its printed contrast ratios: the number a reviewer reads and the number
 *    the browser applies are two independent literals. Re-derive the spec from
 *    the cascade rather than trusting it.
 *
 * 3. THE LOADER READS A PRODUCT TOKEN. `RippleLoader` is a real product
 *    component dropped inside `.dl-root`; it paints from `--color-primary`,
 *    which this page re-points at Klein per theme. If the dark theme ever
 *    stops overriding it, the loader keeps the Day value (#002FA7) on the
 *    near-black night ground — about 1.5:1, i.e. an invisible spinner.
 *
 * All three are asserted against the REAL source files.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const DIR = join(__dirname, "..", "..", "app", "review", "harness", "design-language");
const CLIENT = readFileSync(join(DIR, "DesignLanguageClient.tsx"), "utf8");
const PAGE = readFileSync(join(DIR, "page.tsx"), "utf8");

const stripComments = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, "");

/**
 * Every rule in the scoped stylesheet, in source order, with its declarations.
 * Brace-matched: the type rules are single-line blocks, so a "next \n}" scan
 * would swallow the rest of the sheet.
 */
function rules(): Array<{ selector: string; decls: Record<string, string> }> {
  const css = stripComments(CLIENT);
  const out: Array<{ selector: string; decls: Record<string, string> }> = [];
  for (const m of css.matchAll(/(^|\n)([.@:][^{}\n]*?)\s*\{([^{}]*)\}/g)) {
    const decls: Record<string, string> = {};
    for (const d of m[3].matchAll(/([a-z-]+)\s*:\s*([^;]+)/g)) decls[d[1]] = d[2].trim();
    out.push({ selector: m[2].trim(), decls });
  }
  if (out.length === 0) throw new Error("DesignLanguageClient: parsed zero CSS rules");
  return out;
}

const RULES = rules();

/** Resolve a class list the way the cascade does: same specificity, later wins. */
function resolve(classList: string): Record<string, string> {
  const wanted = new Set(classList.split(/\s+/).filter(Boolean));
  const out: Record<string, string> = {};
  for (const r of RULES) {
    if (!r.selector.startsWith(".") || r.selector.slice(1) === "" ) continue;
    if (!wanted.has(r.selector.slice(1))) continue;
    Object.assign(out, r.decls);
  }
  return out;
}

/* ------------------------------------------------------------------ */
/* 1 — the mono font variable crosses page.tsx → the stylesheet        */
/* ------------------------------------------------------------------ */

describe("design-language — the mono font variable is one name in two files", () => {
  const declared = /variable:\s*"(--[a-z0-9-]+)"/i.exec(PAGE)?.[1];

  it("page.tsx names a CSS variable for the mono font", () => {
    expect(declared).toMatch(/^--[a-z0-9-]+$/);
  });

  it("the stylesheet reads back exactly the variable page.tsx declares", () => {
    expect(CLIENT).toContain(`var(${declared})`);
  });

  it.each([".dl-mono", ".dl-micro", ".dl-num"])(
    "%s is driven by that variable, not a bare system fallback",
    (selector) => {
      const decls = resolve(selector.slice(1));
      expect(decls["font-family"]).toContain(`var(${declared})`);
    },
  );

  it("names no OTHER --dl-font- variable the page never loads", () => {
    const read = new Set(
      Array.from(stripComments(CLIENT).matchAll(/var\((--dl-font-[a-z0-9-]+)/g)).map((m) => m[1]),
    );
    expect([...read]).toEqual([declared]);
  });
});

/* ------------------------------------------------------------------ */
/* 2 — the printed type spec is the spec the browser applies           */
/* ------------------------------------------------------------------ */

type Row = { label: string; cls: string; spec: string };

function typeScale(): Row[] {
  const i = CLIENT.indexOf("const TYPE_SCALE:");
  if (i < 0) throw new Error("DesignLanguageClient: cannot find TYPE_SCALE");
  const end = CLIENT.indexOf("\n];", i);
  if (end < 0) throw new Error("DesignLanguageClient: unterminated TYPE_SCALE");
  const out: Row[] = [];
  for (const line of CLIENT.slice(i, end).split("\n")) {
    const label = /label:\s*"([^"]*)"/.exec(line);
    const cls = /cls:\s*"([^"]*)"/.exec(line);
    const spec = /spec:\s*"([^"]*)"/.exec(line);
    if (label && cls && spec) out.push({ label: label[1], cls: cls[1], spec: spec[1] });
  }
  if (out.length === 0) throw new Error("DesignLanguageClient: TYPE_SCALE parsed to zero rows");
  return out;
}

const SCALE = typeScale();

/** "clamp 56–104 / 0.94 / -3.5%" → { min: 56, max: 104, lh: 0.94, lsPct: -3.5 } */
function parseSpec(spec: string) {
  const [size, lh, ls] = spec.replace(/^clamp\s+/, "").split("/").map((s) => s.trim());
  const range = /^(\d+(?:\.\d+)?)[–-](\d+(?:\.\d+)?)$/.exec(size);
  return {
    min: Number(range ? range[1] : size),
    max: Number(range ? range[2] : size),
    lh: Number(lh),
    lsPct: Number(ls.replace("%", "")),
  };
}

/** font-size, as the [min, max] px pair it renders between. */
function sizeRange(value: string): [number, number] {
  const clamp = /clamp\(\s*([\d.]+)px[^,]*,[^,]*,\s*([\d.]+)px/.exec(value);
  if (clamp) return [Number(clamp[1]), Number(clamp[2])];
  const px = /^([\d.]+)px$/.exec(value.trim());
  if (!px) throw new Error(`font-size is neither px nor a px clamp: ${value}`);
  return [Number(px[1]), Number(px[1])];
}

describe("design-language type scale — the printed spec is the applied spec", () => {
  it("parsed the scale at all — an empty sweep would pass vacuously", () => {
    expect(SCALE.length).toBeGreaterThanOrEqual(7);
  });

  for (const row of SCALE) {
    const decls = resolve(row.cls);
    const want = parseSpec(row.spec);

    it(`${row.label}: font-size matches the printed figure`, () => {
      expect(decls["font-size"], `${row.cls} declares no font-size`).toBeDefined();
      expect(sizeRange(decls["font-size"])).toEqual([want.min, want.max]);
    });

    it(`${row.label}: line-height matches the printed figure`, () => {
      expect(Number(decls["line-height"])).toBeCloseTo(want.lh, 3);
    });

    it(`${row.label}: letter-spacing matches the printed figure`, () => {
      // A printed 0 means the class must not tighten at all — inheriting a
      // display tightening onto body copy is exactly the drift being caught.
      const em = decls["letter-spacing"] ? Number(decls["letter-spacing"].replace("em", "")) : 0;
      expect(em * 100).toBeCloseTo(want.lsPct, 3);
    });
  }
});

/* ------------------------------------------------------------------ */
/* 3 — the loader's product token is re-pointed in BOTH themes         */
/* ------------------------------------------------------------------ */

const themeTokens = (selector: string) =>
  RULES.filter((r) => r.selector === selector).reduce<Record<string, string>>(
    (acc, r) => Object.assign(acc, r.decls),
    {},
  );

const DAY = themeTokens(".dl-root");
// `.dl-root.dark` only overrides; unlisted tokens still cascade from .dl-root.
const NIGHT = { ...DAY, ...themeTokens(".dl-root.dark") };

function luminance(hex: string): number {
  const m = /^#([a-f\d]{2})([a-f\d]{2})([a-f\d]{2})$/i.exec(hex.trim());
  if (!m) throw new Error(`not a hex: ${hex}`);
  const [r, g, b] = [1, 2, 3].map((i) => parseInt(m[i], 16));
  const lin = (c: number) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

function contrast(a: string, b: string): number {
  const la = luminance(a);
  const lb = luminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

describe("design-language — RippleLoader inherits a legible Klein per theme", () => {
  it("the page really mounts the product loader inside .dl-root", () => {
    expect(CLIENT).toContain("<RippleLoader");
  });

  it("Day points --color-primary at the accent", () => {
    expect(DAY["--color-primary"]).toBe(DAY["--dl-accent"]);
  });

  it("Night re-points --color-primary at the lifted Klein, not the Day fill", () => {
    // Without the override the loader inherits #002FA7 onto #07090F.
    expect(NIGHT["--color-primary"]).toBe(NIGHT["--dl-link"]);
    expect(NIGHT["--color-primary"]).not.toBe(DAY["--color-primary"]);
  });

  it.each([
    ["Day", () => DAY],
    ["Night", () => NIGHT],
  ])("%s: the loader colour clears the 3:1 non-text floor on its own ground", (_label, get) => {
    const t = get();
    expect(contrast(t["--color-primary"], t["--dl-bg"])).toBeGreaterThanOrEqual(3);
  });
});

/* ------------------------------------------------------------------ */
/* 4 — the mono WEIGHTS cross the same file boundary as the name       */
/* ------------------------------------------------------------------ */

/**
 * next/font self-hosts only the weights `page.tsx` asks for. The stylesheet
 * in DesignLanguageClient.tsx then applies weights to the mono classes with
 * no link back to that list.
 *
 * Ask for a weight that was never loaded and nothing errors: the browser
 * synthesises it, faux-bolding every counted figure on the page — the
 * planner numbers, the FIG. readouts, the swatch hexes — at a stroke weight
 * Geist Mono does not have. It survives type-check, review and a green
 * suite, and it is invisible in code because the two halves live in two
 * files. Test 1 above binds the variable NAME across that boundary; this
 * binds the weights across the same boundary.
 */
describe("design-language — every mono weight applied is a mono weight loaded", () => {
  const monoVar = /variable:\s*"(--[a-z0-9-]+)"/i.exec(PAGE)?.[1];
  const weightList = /weight:\s*\[([^\]]*)\]/.exec(PAGE)?.[1] ?? "";
  const loaded = new Set(Array.from(weightList.matchAll(/"(\d+)"/g)).map((m) => m[1]));

  /** Rules whose font-family really is the mono face. */
  const monoRules = RULES.filter(
    (r) => monoVar && (r.decls["font-family"] ?? "").includes(`var(${monoVar})`),
  );

  it("page.tsx loads an explicit weight list", () => {
    // A missing list means next/font picks a default, and the assertions
    // below would compare against an empty set and pass vacuously.
    expect(loaded.size).toBeGreaterThan(0);
  });

  it("found the mono rules at all", () => {
    expect(monoRules.length).toBeGreaterThan(0);
  });

  it("loads 400 — mono text that declares no weight renders at the normal weight", () => {
    // .dl-mono and .dl-num declare no font-weight, so they inherit and land
    // on normal. Dropping 400 from the list faux-synthesises all of them.
    expect(loaded.has("400")).toBe(true);
  });

  for (const r of monoRules) {
    const w = r.decls["font-weight"];
    if (!w) continue;
    it(`${r.selector} asks for a weight page.tsx actually loads (${w})`, () => {
      expect(loaded.has(w.trim())).toBe(true);
    });
  }
});
