import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync, statSync } from "fs";
import { join } from "path";
import tailwindConfig from "../../tailwind.config";
import { cn, FONT_SIZE_UTILITIES } from "@/lib/utils";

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

/** Caps on a control here is owned by another live branch, not by this guard. */
const CONTROL_CAPS_ALLOWLIST = new Set<string>([
  "components/org/CreatorsViewToggle.tsx",
  "components/org/OrgCreatorsRoster.tsx",
]);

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
 * Blank out `//`, block comments and JSX comment bodies while preserving
 * offsets and line count. Comments have outranked real code in this repo
 * before; a class name mentioned in prose must never satisfy or trip a guard.
 */
export function stripComments(src: string): string {
  let out = "";
  let i = 0;
  let quote: string | null = null;
  while (i < src.length) {
    const c = src[i];
    if (quote) {
      if (c === "\\") {
        out += "  ";
        i += 2;
        continue;
      }
      if (c === quote) quote = null;
      out += c;
      i += 1;
      continue;
    }
    if (c === '"' || c === "'" || c === "`") {
      quote = c;
      out += c;
      i += 1;
      continue;
    }
    if (c === "/" && src[i + 1] === "*") {
      let j = src.indexOf("*/", i + 2);
      j = j === -1 ? src.length : j + 2;
      out += src.slice(i, j).replace(/[^\n]/g, " ");
      i = j;
      continue;
    }
    if (c === "/" && src[i + 1] === "/") {
      let j = src.indexOf("\n", i);
      j = j === -1 ? src.length : j;
      out += " ".repeat(j - i);
      i = j;
      continue;
    }
    out += c;
    i += 1;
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

  it("registers EVERY configured font size with tailwind-merge", () => {
    expect([...FONT_SIZE_UTILITIES].sort()).toEqual(configured);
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
