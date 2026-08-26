/**
 * Guard: no product surface may render the browser's NATIVE date or time
 * picker.
 *
 * ═══ WHAT KEEPS BREAKING ═══════════════════════════════════════════════════
 * `<input type="date">`, `<input type="datetime-local">` and
 * `<input type="time">` hand the field to the operating system's own picker.
 * It ignores every theme token we own, so on the dark shell it opens as a
 * bright white OS panel, and its trigger glyph is a browser-drawn calendar or
 * clock icon that no amount of CSS reliably restyles.
 *
 * The owner has reported this as a bug THREE separate times — the batch
 * composer's schedule rows, the dashboard's custom range, and again on the
 * remaining eight fields this guard was written alongside. Each report was
 * fixed one call site at a time, and each time a fresh native input was added
 * somewhere else before the next report landed. Fixing the instances without
 * a tripwire has now demonstrably failed three times, which is why this file
 * exists rather than a fourth round of edits.
 *
 * ═══ WHY `time` IS IN HERE TOO ═════════════════════════════════════════════
 * It was not, at first, and five native `<input type="time">` survived the
 * sweep that retired the eight date inputs — a VA shift start and end, an
 * auto-post interval start, its custom slots, and a weekly meeting time. The
 * guard advertised a protection it only half provided, so those five read as
 * approved rather than as missed. A time input is the SAME defect one control
 * over: its value, its trigger glyph and its drop-down are all browser-painted
 * and answer to no theme token of ours — including the `--:-- --` it shows
 * when empty. (The dead CSS rule that used to fight the calendar version of
 * that glyph is gone from app/globals.css; nothing rendered it any more.) All
 * five are now TimeField, so this pattern needs no allowlist.
 *
 * ═══ WHAT TO USE INSTEAD ═══════════════════════════════════════════════════
 *   date + time  → `components/ui/DateTimePicker.tsx`
 *   date only    → `components/ui/DateField.tsx` (the same picker in
 *                  `dateOnly` mode, speaking plain `YYYY-MM-DD` so it is a
 *                  drop-in for a native date input's value contract)
 *   time only    → `components/ui/TimeField.tsx` (the same picker in
 *                  `timeOnly` mode, speaking plain `HH:MM`)
 *
 * ═══ WHY IT SCANS THE WHOLE FILE, NOT LINE BY LINE ═════════════════════════
 * A line-based scan is the obvious implementation and it is the wrong one.
 * Prettier is free to break a JSX attribute across lines, and the attribute
 * value can be an expression container:
 *
 *     <Input
 *       type={
 *         "date"
 *       }
 *     />
 *
 * A `grep 'type="date"'` sees nothing there. The UGC-deal guard learnt this
 * the expensive way: strengthening it from a line scan to a normalised scan
 * turned up four more real occurrences that had been invisible for months.
 * So this guard flattens each file to a single whitespace-normalised string
 * before matching, and accepts single quotes, double quotes and braces.
 *
 * Comments are stripped FIRST, because several files legitimately mention
 * `<input type="date">` in prose explaining why they no longer use one — this
 * very docblock included. Stripping is deliberately crude (it will happily
 * mangle a `//` inside a string literal); that cannot produce a false PASS,
 * because mangling a URL never manufactures a date-typed attribute, and any
 * real occurrence sitting after a `//` on its own line is commented out.
 *
 * Paths are resolved from `import.meta.url`, never `process.cwd()`, so a
 * cross-worktree `vitest --root` run audits THIS tree instead of fabricating
 * results from another one.
 */
import { readFileSync, readdirSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join, relative } from "node:path";
import { describe, it, expect } from "vitest";

const REPO_ROOT = fileURLToPath(new URL("..", import.meta.url));

/** Every root that can render a form control to a human. */
const SCAN_ROOTS = ["app", "components", "lib"];

const SOURCE_EXT = /\.(ts|tsx)$/;

/**
 * The ONE file allowed to know what a native date input is: the replacement
 * picker itself. Kept as an exact-path allowlist rather than a glob so a new
 * file cannot quietly opt itself out by living in the same folder.
 */
const ALLOWED = new Set(["components/ui/DateTimePicker.tsx"]);

function isProductSource(path: string): boolean {
  if (!SOURCE_EXT.test(path)) return false;
  if (path.includes("/__tests__/")) return false;
  if (/\.(test|spec)\.tsx?$/.test(path)) return false;
  if (path.includes("/node_modules/")) return false;
  return true;
}

function walk(dir: string, out: string[] = []): string[] {
  if (!existsSync(dir)) return out;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === "node_modules" || entry.name === ".next") continue;
      walk(full, out);
    } else if (isProductSource(full)) {
      out.push(full);
    }
  }
  return out;
}

const sourceFiles: readonly string[] = SCAN_ROOTS.flatMap((r) =>
  walk(join(REPO_ROOT, r)),
);

/** Drop block and line comments so prose about native inputs is not a hit. */
function stripComments(src: string): string {
  return src.replace(/\/\*[\s\S]*?\*\//g, " ").replace(/\/\/[^\n]*/g, " ");
}

/**
 * `type` = `date` | `datetime-local` | `time`, in any JSX spelling Prettier can
 * produce: `type="date"`, `type='date'`, `type={"date"}`, and any of those with
 * the whitespace already collapsed out by the caller.
 *
 * `datetime-local` is listed FIRST on purpose. Alternation is ordered, so with
 * `date` leading, `type="datetime-local"` would try `date`, fail on the closing
 * quote, and only match on backtracking — correct here, but one regex edit away
 * from not being. Longest-first removes the dependency on that.
 */
const NATIVE_DATE_ATTR =
  /\btype=\{?\s*["']\s*(datetime-local|date|time)\s*["']/g;

function nativeDateTypesIn(src: string): string[] {
  const flat = stripComments(src).replace(/\s+/g, " ");
  return [...flat.matchAll(NATIVE_DATE_ATTR)].map((m) => m[1]);
}

describe("no native date inputs", () => {
  it("scans a plausible number of source files", () => {
    // Without this, a broken walker makes every assertion below pass vacuously.
    expect(sourceFiles.length).toBeGreaterThan(200);
  });

  it("matches every spelling a formatter can produce", () => {
    // The guard's own teeth, pinned so a later 'simplification' back to a
    // line-based grep fails here instead of silently going blind.
    expect(nativeDateTypesIn(`<input type="date" />`)).toEqual(["date"]);
    expect(nativeDateTypesIn(`<input type='date' />`)).toEqual(["date"]);
    expect(nativeDateTypesIn(`<Input type={"date"} />`)).toEqual(["date"]);
    expect(nativeDateTypesIn(`<Input\n  type={\n  "date"\n  }\n/>`)).toEqual([
      "date",
    ]);
    expect(nativeDateTypesIn(`<input type="datetime-local" />`)).toEqual([
      "datetime-local",
    ]);
    // `time` — the shape five inputs slipped through on. Pinned in every
    // spelling, and pinned NOT to be swallowed by the `date` alternative.
    expect(nativeDateTypesIn(`<input type="time" />`)).toEqual(["time"]);
    expect(nativeDateTypesIn(`<input type='time' />`)).toEqual(["time"]);
    expect(nativeDateTypesIn(`<Input type={"time"} />`)).toEqual(["time"]);
    // Prose and commented-out code are not occurrences.
    expect(nativeDateTypesIn(`/** was <input type="date"> once */`)).toEqual([]);
    expect(nativeDateTypesIn(`// <input type="date" />`)).toEqual([]);
    // Near-misses must not trip it.
    expect(nativeDateTypesIn(`<XAxis dataKey="date" />`)).toEqual([]);
    expect(nativeDateTypesIn(`const sortBy: SortBy = "date";`)).toEqual([]);
    expect(nativeDateTypesIn(`<XAxis dataKey="time" />`)).toEqual([]);
    expect(nativeDateTypesIn(`const range = { type: "time" };`)).toEqual([]);
    // Types that merely START with a banned word are not banned.
    expect(nativeDateTypesIn(`<input type="timezone" />`)).toEqual([]);
    expect(nativeDateTypesIn(`<input type="datetime" />`)).toEqual([]);
  });

  it("renders no native date, datetime-local or time input", () => {
    const offenders = sourceFiles
      .map((file) => ({
        file: relative(REPO_ROOT, file),
        hits: nativeDateTypesIn(readFileSync(file, "utf8")),
      }))
      .filter(({ file, hits }) => hits.length > 0 && !ALLOWED.has(file))
      .map(({ file, hits }) => `${file} (${hits.join(", ")})`);

    expect(
      offenders,
      `Native OS date and time pickers ignore our theme tokens and open as a ` +
        `white panel on the dark shell. Use <DateField> for a date, ` +
        `<TimeField> for a time, or <DateTimePicker> for a date + time.\n` +
        `Offenders:\n${offenders.join("\n")}`,
    ).toEqual([]);
  });
});
