import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync, statSync } from "fs";
import { join } from "path";
import tailwindConfig from "../../tailwind.config";
import defaultTheme from "tailwindcss/defaultTheme";
import { cn, FONT_SIZE_UTILITIES } from "@/lib/utils";
import { stripComments } from "./strip-comments";

/**
 * TYPOGRAPHIC HIERARCHY GUARD (Ripple V2.2 — visual spec § Type).
 *
 * The rule this locks, in the owner's words: "I don't like the all caps and
 * this weird sizing, it doesn't fit the design hierarchy."
 *
 *   1. MICRO-CAPS ARE FOR QUIET, NON-INTERACTIVE LABELS ONLY — eyebrows,
 *      section labels, table column heads, stat-tile captions, status tags.
 *      `font-mono text-micro uppercase text-themed-muted` at 11px. That usage
 *      is correct and the V2 language depends on it. It is NOT policed here.
 *
 *   2. A CONTROL IS NEVER SET IN CAPS. Buttons, links, tabs, segmented
 *      filters, menu items and selects carry sentence case in the UI voice.
 *      An all-caps control reads as a heading and competes with the content it
 *      acts on ("ALL | UNREAD" out-ranking the page title).
 *
 *   3. CAPS NEVER APPEAR AT BODY SIZE OR LARGER (>= 14px). Caps buy emphasis
 *      from SMALLNESS; at body size they just shout. A caps label belongs at
 *      `text-micro` (11px).
 *
 * The scale that carries this: heading-3 18 > body 14 > body-sm 13 >
 * control 12 > micro 11. `text-control` exists so a control can sit BELOW the
 * content it operates on instead of level with it.
 *
 * The file set is DERIVED FROM THE TREE, never hardcoded, so a new offending
 * file cannot slip in unlisted. The allowlists are exceptions that must
 * SHRINK; each carries the reason it is still there.
 */

const ROOT = process.cwd();
const SCAN_ROOTS = ["app", "components"];

/**
 * Caps on a control here is owned by another live branch, not by this guard.
 *
 * OrgCreatorsRoster came off 2026-08-26: the version that shipped sets its one
 * caps run (`font-mono text-micro uppercase`) on a quiet non-interactive
 * column label, which is the CORRECT V2 idiom and not a control at all. The
 * stale-entry case below is what forced the removal.
 *
 * CreatorsViewToggle came off 2026-08-26 too, and the list is now EMPTY. Its
 * `font-mono text-micro uppercase` was the V2.1 draft segmented look that the
 * catch-up merge put back over production's tray; restoring production's
 * `capitalize` cells took the caps with it. Again the stale-entry case forced
 * the removal. Do not re-add: an entry here may never be added to make a red
 * test green.
 */
const CONTROL_CAPS_ALLOWLIST = new Set<string>([]);

/**
 * `uppercase` on the hex INPUT normalises the user's typed value (#aabbcc ->
 * #AABBCC). It transforms data, not a label, so the caps rule does not apply.
 */
const VALUE_FORMATTING_ALLOWLIST = new Set<string>([
  "components/ui/HexColorInput.tsx",
]);

/**
 * Tailwind size tokens that are body size (14px) or larger.
 *
 * The trailing `(?![\w-])` matters: without it `text-body` also matches
 * `text-body-sm`, and body-sm is 13px — BELOW body. Longer alternatives are
 * listed first so `text-heading-3` matches `heading-3`, not `heading`.
 */
const BODY_OR_LARGER =
  /\btext-(display-1|display-2|heading-1|heading-2|heading-3|body|sm|base|lg|xl|2xl|3xl|4xl|5xl|6xl)(?![\w-])/;

function walk(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) {
      if (entry === "node_modules" || entry === "__tests__") continue;
      walk(full, out);
    } else if (/\.tsx?$/.test(entry) && !/\.test\.tsx?$/.test(entry)) {
      out.push(full);
    }
  }
  return out;
}

/**
 * A class string can also reach a control WITHOUT sitting in a JSX tag — the
 * shared `tabClass()` in components/ui/Tabs.tsx is exactly that, and it styles
 * every segmented filter in the app. A JSX-only detector cannot see it, so the
 * declaration NAME is used as the signal for those. (Verified: none of the
 * repo's correct micro-caps label helpers — LABEL_CLASS, MICRO, SECTION_LABEL,
 * FIELD_LABEL, TH_CLASS, labelCls — match this.)
 */
const CONTROL_DECL =
  /\b(?:const|let|function)\s+([A-Za-z_$][\w$]*)/g;
const CONTROL_DECL_NAME =
  /tab|button|btn|control|toggle|chip|menu|pager|pagination|segmented/i;

/** Name of the nearest declaration at or before `pos`. */
export function enclosingDeclName(src: string, pos: number): string | null {
  let name: string | null = null;
  CONTROL_DECL.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = CONTROL_DECL.exec(src)) && m.index < pos) name = m[1];
  return name;
}

const CONTROL_TAGS = new Set([
  "button",
  "a",
  "Link",
  "select",
  "summary",
  "option",
]);
const INTERACTIVE_ATTR =
  /\bonClick[= ]|\bhref=|role="(tab|button|menuitem|link)"|\baria-pressed\b/;

/**
 * Walk backwards from `pos` to the JSX open tag whose attribute list contains
 * it, and return that tag plus its attribute text. `=>` inside an `onClick`
 * handler is NOT a tag close, which is the trap that makes the naive version
 * of this silently find nothing.
 */
export function owningTag(
  src: string,
  pos: number,
): { tag: string | null; attrs: string } {
  let depth = 0;
  let i = pos;
  while (i > 0) {
    i -= 1;
    const c = src[i];
    if (c === ">") {
      if (src[i - 1] === "=") continue; // arrow function
      depth += 1;
    } else if (c === "<") {
      if (src[i + 1] === " " || src[i + 1] === "=") continue; // comparison
      const m = /^<\/?([A-Za-z][\w.]*)/.exec(src.slice(i, i + 40));
      if (!m) continue;
      if (depth === 0) {
        let j = i;
        let braces = 0;
        let quote: string | null = null;
        while (j < src.length) {
          const ch = src[j];
          if (quote) {
            if (ch === "\\") {
              j += 2;
              continue;
            }
            if (ch === quote) quote = null;
          } else if (ch === '"' || ch === "'" || ch === "`") quote = ch;
          else if (ch === "{") braces += 1;
          else if (ch === "}") braces -= 1;
          else if (ch === ">" && braces === 0) break;
          j += 1;
        }
        return { tag: m[1], attrs: src.slice(i, j + 1) };
      }
      depth -= 1;
    }
  }
  return { tag: null, attrs: "" };
}

/** The class-literal (string) that contains `pos`. */
function enclosingString(src: string, pos: number): string {
  let start = pos;
  while (start > 0 && !"\"'`".includes(src[start - 1])) start -= 1;
  if (start === 0) return "";
  const q = src[start - 1];
  const end = src.indexOf(q, pos);
  return end === -1 ? "" : src.slice(start, end);
}

export interface CapsHit {
  file: string;
  line: number;
  tag: string | null;
  classes: string;
}

export function findCapsHits(files: string[]): {
  onControls: CapsHit[];
  atBodyOrLarger: CapsHit[];
} {
  const onControls: CapsHit[] = [];
  const atBodyOrLarger: CapsHit[] = [];
  for (const full of files) {
    const rel = full.slice(ROOT.length + 1);
    const clean = stripComments(readFileSync(full, "utf8"));
    const re = /\buppercase\b|textTransform:\s*"uppercase"/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(clean))) {
      const line = clean.slice(0, m.index).split("\n").length;
      const classes = enclosingString(clean, m.index);
      const { tag, attrs } = owningTag(clean, m.index);
      const declName = tag === null ? enclosingDeclName(clean, m.index) : null;
      const interactive =
        (tag !== null && CONTROL_TAGS.has(tag)) ||
        INTERACTIVE_ATTR.test(attrs) ||
        (declName !== null && CONTROL_DECL_NAME.test(declName));
      const hit: CapsHit = { file: rel, line, tag, classes };
      if (interactive && !VALUE_FORMATTING_ALLOWLIST.has(rel)) {
        onControls.push(hit);
      }
      if (BODY_OR_LARGER.test(classes) && !VALUE_FORMATTING_ALLOWLIST.has(rel)) {
        atBodyOrLarger.push(hit);
      }
    }
  }
  return { onControls, atBodyOrLarger };
}

const FILES = SCAN_ROOTS.flatMap((r) => walk(join(ROOT, r)));
const { onControls, atBodyOrLarger } = findCapsHits(FILES);

const fmt = (hits: CapsHit[]) =>
  hits.map((h) => `${h.file}:${h.line} <${h.tag}> ${h.classes}`).join("\n");

describe("typographic hierarchy — caps and the type scale", () => {
  it("scans a real, non-trivial slice of the tree", () => {
    // A guard that scans nothing cannot fail. Pin the floor.
    expect(FILES.length).toBeGreaterThan(500);
  });

  it("never sets an interactive control in caps", () => {
    const offenders = onControls.filter(
      (h) => !CONTROL_CAPS_ALLOWLIST.has(h.file),
    );
    expect(fmt(offenders)).toBe("");
  });

  it("never uses caps at body size (14px) or larger", () => {
    expect(fmt(atBodyOrLarger)).toBe("");
  });

  it("keeps the control-caps allowlist shrinking, never growing", () => {
    // Every allowlisted file must STILL have the defect. When the owning
    // branch lands its fix this test fails and the entry gets deleted.
    const offending = new Set(onControls.map((h) => h.file));
    for (const f of CONTROL_CAPS_ALLOWLIST) {
      expect(
        offending.has(f),
        `${f} no longer sets a control in caps — delete its allowlist entry`,
      ).toBe(true);
    }
  });
});

describe("the detector can actually fail", () => {
  // A guard that cannot fail is worse than no guard.
  it("flags an all-caps button", () => {
    const src = `<button onClick={() => go()} className="text-micro uppercase">Go</button>`;
    const { tag, attrs } = owningTag(src, src.indexOf("uppercase"));
    expect(tag).toBe("button");
    expect(INTERACTIVE_ATTR.test(attrs)).toBe(true);
  });

  it("is not fooled by the `=>` in an onClick handler", () => {
    // The naive backward scan counts `=>` as a tag close and returns the
    // wrong element — this is exactly how the first cut of this guard found
    // 10 hits instead of 31.
    const src = `<button type="button" onClick={() => onMarkRead(id)} className="uppercase">x</button>`;
    expect(owningTag(src, src.indexOf("uppercase")).tag).toBe("button");
  });

  it("flags a shared CLASS HELPER for a control, not just inline JSX", () => {
    // `tabClass` styles every segmented filter in the app but never appears
    // inside a JSX tag, so a JSX-only detector misses the single highest-value
    // chokepoint in the repo. This mutation escaped the first version.
    const src = `export function tabClass(v, active) { return cn("text-micro uppercase"); }`;
    const name = enclosingDeclName(src, src.indexOf("uppercase"));
    expect(name).toBe("tabClass");
    expect(CONTROL_DECL_NAME.test(name as string)).toBe(true);
  });

  it("does NOT treat the correct micro-caps LABEL helpers as controls", () => {
    for (const n of [
      "LABEL_CLASS",
      "MICRO",
      "SECTION_LABEL",
      "FIELD_LABEL",
      "TH_CLASS",
      "labelCls",
      "MICRO_LABEL",
      "PLAN_LABEL",
    ]) {
      expect(CONTROL_DECL_NAME.test(n), `${n} must not read as a control`).toBe(
        false,
      );
    }
  });

  it("does NOT flag a quiet non-interactive micro-caps label", () => {
    const src = `<span className="font-mono text-micro uppercase text-themed-muted">Overview</span>`;
    const { tag, attrs } = owningTag(src, src.indexOf("uppercase"));
    expect(CONTROL_TAGS.has(tag as string)).toBe(false);
    expect(INTERACTIVE_ATTR.test(attrs)).toBe(false);
    expect(BODY_OR_LARGER.test(src)).toBe(false);
  });

  it("flags caps at body size even on a non-control", () => {
    expect(BODY_OR_LARGER.test("text-sm font-semibold uppercase")).toBe(true);
    expect(BODY_OR_LARGER.test("text-body font-medium uppercase")).toBe(true);
    expect(BODY_OR_LARGER.test("text-heading-3 uppercase")).toBe(true);
    expect(BODY_OR_LARGER.test("font-mono text-micro uppercase")).toBe(false);
  });

  it("does NOT mistake body-sm (13px) or control (12px) for body size", () => {
    // `text-body` without the lookahead swallows `text-body-sm`, which would
    // condemn every correct 13px label in the app.
    expect(BODY_OR_LARGER.test("text-body-sm uppercase")).toBe(false);
    expect(BODY_OR_LARGER.test("text-control")).toBe(false);
    expect(BODY_OR_LARGER.test("text-mono-data uppercase")).toBe(false);
  });

  it("blanks comments so prose cannot satisfy or trip the guard", () => {
    const src = `// a comment naming uppercase\nconst a = 1;`;
    expect(stripComments(src)).not.toContain("uppercase");
    expect(stripComments(src)).toContain("const a = 1;");
  });
});


describe("the type scale carries the hierarchy", () => {
  // heading-3 18 > body 14 > body-sm 13 > control 12 > micro 11.
  // The complaint was that hierarchy was ABSENT, so the levels must stay
  // DISTINCT — collapsing any two of these back together is the regression.
  const sizes = tailwindConfig.theme?.extend?.fontSize as Record<
    string,
    [string, Record<string, string>]
  >;

  const px = (k: string) => parseFloat(sizes[k][0]);

  it("defines a `control` step for interactive labels", () => {
    expect(sizes.control).toBeDefined();
  });

  it("seats controls BELOW the content they act on, and above micro labels", () => {
    expect(px("control")).toBeLessThan(px("body-sm"));
    expect(px("body-sm")).toBeLessThan(px("body"));
    expect(px("body")).toBeLessThan(px("heading-3"));
    expect(px("micro")).toBeLessThan(px("control"));
  });

  it("gives `control` no letter-spacing — tracking belongs to caps labels", () => {
    expect(sizes.control[1].letterSpacing).toBe("0");
    expect(sizes.micro[1].letterSpacing).toBe("0.08em");
  });

  it("keeps every step of the scale a distinct size", () => {
    const steps = ["heading-3", "body", "body-sm", "control", "micro"].map(px);
    expect(new Set(steps).size).toBe(steps.length);
  });
});


describe("cn() must not silently delete a font-size token", () => {
  /**
   * An unconfigured tailwind-merge treats every unknown `text-*` as a COLOUR,
   * so `cn("text-micro", "text-themed-muted")` used to emit only the colour and
   * the element rendered at the inherited size. That is what made the alerts
   * filter row render `uppercase` at root size instead of 11px.
   */
  const configured = Object.keys(
    tailwindConfig.theme?.extend?.fontSize as Record<string, unknown>,
  ).sort();

  /**
   * ⚠️ NOT "EQUALS THE CONFIG" ANY MORE, AND NOT A WEAKER TEST.
   *
   * This used to assert set equality with `tailwind.config.ts § fontSize`.
   * Two things make that the wrong expression of the rule now:
   *
   *   · the config ALSO carries Tailwind's own default scale names
   *     (xs … 9xl). tailwind-merge already knows those — registering them
   *     would be noise, and demanding them makes the list grow for no reason;
   *   · five of the sizes that DO need registering are not in the config at
   *     all. `.text-display`, `.text-hero`, `.text-body-lg`, `.text-caption`
   *     and `.text-label` are named classes in app/globals.css, and they are
   *     exactly the shape tailwind-merge cannot recognise on its own.
   *
   * The rule the list exists for is: EVERY `text-*` size utility this repo
   * defines that tailwind-merge does not already know must be registered, and
   * nothing else may be. So the expectation is derived from BOTH sources —
   * the config minus Tailwind's defaults, plus globals.css's named size
   * classes — and it is still exact equality, so a stray entry fails too.
   */
  it("registers every size utility tailwind-merge cannot know, and only those", () => {
    const builtIn = new Set(Object.keys(defaultTheme.fontSize ?? {}));
    const fromConfig = configured.filter((k) => !builtIn.has(k));

    const css = readFileSync(join(ROOT, "app", "globals.css"), "utf8");
    const fromCss = [
      ...css.matchAll(/\.text-([a-z0-9-]+)\s*\{([^}]*)\}/g),
    ]
      .filter(([, , body]) => /font-size\s*:/.test(body))
      .map(([, name]) => name);

    const expected = [...new Set([...fromConfig, ...fromCss])].sort();

    // Guard the guard: both halves must actually have found something, or the
    // union degrades to "whatever the other half said" without failing.
    expect(fromConfig.length).toBeGreaterThan(5);
    expect(fromCss.length).toBeGreaterThan(5);

    expect([...FONT_SIZE_UTILITIES].sort()).toEqual(expected);
  });

  it("keeps the size when a colour class follows it", () => {
    for (const size of FONT_SIZE_UTILITIES) {
      expect(cn(`text-${size}`, "text-themed-muted")).toContain(`text-${size}`);
      expect(cn(`text-${size}`, "text-[var(--link)]")).toContain(`text-${size}`);
    }
  });

  it("still lets a later SIZE override an earlier one", () => {
    expect(cn("text-body", "text-micro")).toBe("text-micro");
    expect(cn("text-micro", "text-control")).toBe("text-control");
  });

  it("still collapses two colours to the last one", () => {
    expect(cn("text-themed-muted", "text-[var(--link)]")).toBe(
      "text-[var(--link)]",
    );
  });
});


/* ────────────────────────────────────────────────────────────────────────────
 * A CONTROL PRIMITIVE IS NEVER SET ABOVE `text-control`
 *
 * THE GAP THIS CLOSES. Everything above policies CAPS. Nothing policed SIZE —
 * and the largest typography defect in the tree was a size, not a case:
 *
 *     // components/ui/Button.tsx, before this lane
 *     const sizes = {
 *       sm: "h-9 px-4 text-sm",     // 14px — BODY size, on 260 call sites
 *       md: "h-11 px-6 text-base",  // 16px — above body
 *       lg: "h-14 px-8 text-lg",    // 18px — HEADING-3 size, on a control
 *     };
 *
 * The shared button primitive bypassed the semantic scale entirely, so every
 * button in the app rendered its label at or above the size of the content it
 * acts on. The owner read that as "I dont like the sizing on desktop compared
 * to the title and subtitle" (2026-08-08) — the button was competing with the
 * heading because typographically it WAS one.
 *
 * Two things made it invisible to a guard:
 *   1. it is a SIZE, and the caps detector only looks for `uppercase`;
 *   2. it lives in a SIZE MAP — a bare object literal that never appears
 *      inside a JSX tag — so the tag-based detector above cannot see it
 *      either. `enclosingDeclName` returns `sizes`, which reads as no kind of
 *      control. A size/variant map is the single highest-leverage class string
 *      a primitive owns, and it was the one shape nothing could see.
 *
 * SCOPE. The PRIMITIVE LAYER (`components/ui` + `components/shadcn`), walked
 * from the tree, never listed. Tree-wide the same detector reports 392 hits in
 * 177 app files — real, but page-level debt that no single lane can land. The
 * primitives are the chokepoint: fix `Button` and 330 call sites move.
 *
 * The token set is DERIVED, not typed out: every step of this project's scale
 * whose px exceeds `control`, plus every step of Tailwind's own default scale
 * that does (imported from `tailwindcss/defaultTheme`, so a Tailwind upgrade
 * cannot silently widen the hole). `text-xs` is 12px — the same size as
 * `control` — so it is not "oversized" and is not flagged here.
 */

const PRIMITIVE_ROOTS = ["components/ui", "components/shadcn"];

/**
 * Files that still set a control above `control` size, each with the reason it
 * is still here. THIS LIST MUST ONLY EVER SHRINK — the ratchet test below
 * fails when an entry stops offending, which forces the entry to be deleted.
 */
const OVERSIZED_CONTROL_ALLOWLIST = new Map<string, string>([
  [
    "components/ui/DateTimePicker.tsx",
    "Never migrated to the V2 language at all — still on rounded-lg/text-xs " +
      "raw Tailwind throughout. Its AM/PM toggles and Done button are 14px " +
      "controls; its h-12 trigger renders a VALUE (the chosen date), which is " +
      "field content, not a control label. Restyling it is its own lane.",
  ],
  // components/shadcn/button.tsx and components/shadcn/toggle.tsx both came off
  // 2026-08-26 — the vendored copies that shipped carry no `text-sm` (or any
  // other oversized token) at all, so the entries had nothing left to excuse.
]);

/** px of a fontSize value, including the `clamp(56px, 9vw, 104px)` shape. */
function pxOfSize(value: string): number {
  return parseFloat(value.replace(/^[^0-9.]*/, ""));
}

const PROJECT_SCALE = tailwindConfig.theme?.extend?.fontSize as Record<
  string,
  [string, Record<string, string>]
>;
const CONTROL_PX = pxOfSize(PROJECT_SCALE.control[0]);

const OVERSIZED_TOKENS = [
  ...Object.entries(PROJECT_SCALE)
    .filter(([, v]) => pxOfSize(v[0]) > CONTROL_PX)
    .map(([k]) => k),
  ...Object.entries(defaultTheme.fontSize as Record<string, [string, unknown]>)
    .filter(([, v]) => pxOfSize(Array.isArray(v) ? v[0] : (v as string)) * 16 > CONTROL_PX)
    .map(([k]) => k),
]
  // Longest first, so `text-body-sm` can never be matched as `text-body`.
  .sort((a, b) => b.length - a.length);

const OVERSIZED = new RegExp(
  `\\btext-(${OVERSIZED_TOKENS.join("|")})(?![\\w-])`,
  "g",
);

/**
 * A size/variant MAP in a file that renders a control. `sizes`/`variants`/
 * `buttonVariants` never sit inside a JSX tag, so `owningTag` returns null for
 * them and the caps machinery skips them entirely.
 */
const SIZE_MAP_DECL_NAME = /size|variant/i;
const RENDERS_A_BUTTON = /<button[\s>]|<Comp\b/;

export interface SizeHit {
  file: string;
  line: number;
  /** How the string was identified as a control's. */
  via: "tag" | "size-map";
  token: string;
  classes: string;
}

/** Scan ONE source. Exported so the mutation tests can feed it a literal. */
export function findOversizedInSource(rel: string, src: string): SizeHit[] {
  const clean = stripComments(src);
  const rendersControl = RENDERS_A_BUTTON.test(clean);
  const hits: SizeHit[] = [];
  for (const m of clean.matchAll(OVERSIZED)) {
    const at = m.index!;
    const classes = enclosingString(clean, at);
    const { tag, attrs } = owningTag(clean, at);
    const decl = enclosingDeclName(clean, at);
    const viaTag =
      (tag !== null && CONTROL_TAGS.has(tag)) ||
      INTERACTIVE_ATTR.test(attrs) ||
      (tag === null && decl !== null && CONTROL_DECL_NAME.test(decl));
    const viaMap =
      rendersControl &&
      tag === null &&
      decl !== null &&
      SIZE_MAP_DECL_NAME.test(decl);
    if (!viaTag && !viaMap) continue;
    hits.push({
      file: rel,
      line: clean.slice(0, at).split("\n").length,
      via: viaTag ? "tag" : "size-map",
      token: m[0],
      classes,
    });
  }
  return hits;
}

export function findOversizedControlHits(files: string[]): SizeHit[] {
  return files.flatMap((full) =>
    findOversizedInSource(full.slice(ROOT.length + 1), readFileSync(full, "utf8")),
  );
}

const PRIMITIVE_FILES = PRIMITIVE_ROOTS.flatMap((r) => walk(join(ROOT, r)));
const oversized = findOversizedControlHits(PRIMITIVE_FILES);
const fmtSize = (hits: SizeHit[]) =>
  hits
    .map((h) => `${h.file}:${h.line} [${h.via}] ${h.token} — "${h.classes}"`)
    .join("\n");

describe("a control primitive never declares a font size above `text-control`", () => {
  it("scans the whole primitive layer, derived from the tree", () => {
    // A guard that scans nothing cannot fail.
    expect(PRIMITIVE_FILES.length).toBeGreaterThan(40);
    expect(
      PRIMITIVE_FILES.some((f) => f.endsWith("components/ui/Button.tsx")),
    ).toBe(true);
  });

  it("derives the oversized token set from BOTH scales, never a hand list", () => {
    // This project's steps above 12px…
    for (const t of ["heading-1", "heading-3", "body", "body-sm", "mono-data"]) {
      expect(OVERSIZED_TOKENS, `${t} is above control`).toContain(t);
    }
    // …Tailwind's own, which is what `text-sm`/`text-base`/`text-lg` were…
    for (const t of ["sm", "base", "lg", "2xl"]) {
      expect(OVERSIZED_TOKENS, `${t} is above control`).toContain(t);
    }
    // …and nothing at or below the control step.
    for (const t of ["control", "micro", "xs"]) {
      expect(OVERSIZED_TOKENS, `${t} is NOT above control`).not.toContain(t);
    }
  });

  it("has no offender outside the allowlist", () => {
    const offenders = oversized.filter(
      (h) => !OVERSIZED_CONTROL_ALLOWLIST.has(h.file),
    );
    expect(fmtSize(offenders)).toBe("");
  });

  it("keeps the shared Button on the control step at EVERY size", () => {
    // The specific regression this lane fixed, pinned by file.
    expect(
      fmtSize(oversized.filter((h) => h.file === "components/ui/Button.tsx")),
    ).toBe("");
  });

  it("keeps the oversized allowlist shrinking, never growing", () => {
    const offending = new Set(oversized.map((h) => h.file));
    for (const [f, why] of OVERSIZED_CONTROL_ALLOWLIST) {
      expect(
        offending.has(f),
        `${f} no longer sets a control above text-control — delete its allowlist entry (${why})`,
      ).toBe(true);
    }
  });
});

describe("the SIZE detector can actually fail", () => {
  // Proven by mutation: each source below is the real defect, verbatim.
  it("flags the shared Button's SIZE MAP — the exact miss that shipped 14px controls", () => {
    const src = `
      export const Button = React.forwardRef((props, ref) => {
        const sizes = {
          sm: "h-9 px-4 text-sm",
          md: "h-11 px-6 text-base",
          lg: "h-14 px-8 text-lg",
          icon: "h-11 w-11",
        };
        return <button className={cn(sizes[size])} />;
      });`;
    const hits = findOversizedInSource("components/ui/Button.tsx", src);
    expect(hits.map((h) => h.token)).toEqual(["text-sm", "text-base", "text-lg"]);
    expect(hits.every((h) => h.via === "size-map")).toBe(true);
  });

  it("still flags a control styled inline in JSX", () => {
    const hits = findOversizedInSource(
      "components/ui/X.tsx",
      `<button onClick={() => go()} className="h-9 px-4 text-sm">Go</button>`,
    );
    expect(hits).toHaveLength(1);
    expect(hits[0].via).toBe("tag");
  });

  it("flags a shared class HELPER for a control", () => {
    const hits = findOversizedInSource(
      "components/ui/Tabs.tsx",
      `export function tabClass(v) { return cn("px-4 py-2.5 text-body-sm"); }`,
    );
    expect(hits.map((h) => h.token)).toEqual(["text-body-sm"]);
  });

  it("passes the fixed Button — the guard is not simply always-red", () => {
    const src = `
      export const Button = () => {
        const sizes = {
          sm: "h-8 px-3 text-control",
          md: "h-9 px-4 text-control",
          lg: "h-11 px-6 text-control",
          icon: "h-9 w-9 text-control",
        };
        return <button className={cn(sizes[size])} />;
      };`;
    expect(findOversizedInSource("components/ui/Button.tsx", src)).toEqual([]);
  });

  it("does NOT flag a size map in a file that renders no control", () => {
    // `variants` on a card/panel is a legitimate place for heading type.
    const src = `const variants = { hero: "text-heading-1" }; export const Panel = () => <section className={variants.hero} />;`;
    expect(findOversizedInSource("components/ui/GlassCard.tsx", src)).toEqual([]);
  });

  it("does NOT flag non-interactive copy inside a control primitive", () => {
    const src = `export const Toggle = () => (<div><p className="text-sm">Label copy</p><button className="text-control">on</button></div>);`;
    expect(findOversizedInSource("components/ui/Toggle.tsx", src)).toEqual([]);
  });

  it("does NOT flag `text-xs` — 12px is the control step's own size", () => {
    const src = `const sizes = { sm: "h-8 px-3 text-xs" }; const X = () => <button className={sizes.sm} />;`;
    expect(findOversizedInSource("components/ui/X.tsx", src)).toEqual([]);
  });

  it("blanks comments, so a size named in PROSE cannot trip or satisfy it", () => {
    const src = `
      // these were "h-9 px-4 text-sm" before the control-scale lane
      const sizes = { sm: "h-8 px-3 text-control" };
      const X = () => <button className={sizes.sm} />;`;
    expect(findOversizedInSource("components/ui/X.tsx", src)).toEqual([]);
  });
});
