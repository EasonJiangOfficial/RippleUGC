/**
 * REGRESSION (QA editing-assignment-06) — a SERVER component under
 * `app/editor/**` must not hand a FUNCTION to a client component.
 *
 * `/editor/roadmap` rendered "Something went wrong" — the global error
 * boundary — for EVERY editor who opened it, for one line:
 *
 *   <MemberRoadmapView
 *     communityId={orgId}
 *     lessonHref={(lessonId) => `/editor/course?lesson=${lessonId}`}   ⛔
 *   />
 *
 * `app/editor/roadmap/page.tsx` is a server component and
 * `components/community/MemberRoadmapView.tsx` is `"use client"`. React cannot
 * serialise a function across that boundary, so the render threw with
 * "Functions cannot be passed directly to Client Components …
 * lessonHref={function lessonHref}". The prop is a plain string now
 * (`lessonPath="/editor/course"`).
 *
 * ⚠️ WHY A SOURCE SCAN AND NOT A RENDER TEST. The failure is produced by the
 * Next.js server→client serialisation boundary, which does not exist in a
 * vitest render — the component tree mounts happily under jsdom, which is
 * exactly why this shipped and stayed shipped through a page nobody had linked
 * since the 2026-08-27 nav cut. Only the SOURCE can be asked the question, so
 * the source is what is asked. Same discipline as
 * `lib/scheduling/__tests__/charge-call-sites.test.ts`: a regex over real files
 * with self-checks below so it cannot pass vacuously.
 *
 * ⚠️ AND IT IS THE CLASS, NOT THE INSTANCE. Fixing only the line the bug named
 * leaves the next server page in this tree free to do the same thing.
 */
import { describe, it, expect } from "vitest";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

const EDITOR_ROOT = join(process.cwd(), "app/editor");

function serverEntrypoints(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) {
      if (name === "__tests__") continue;
      serverEntrypoints(full, out);
    } else if (name === "page.tsx" || name === "layout.tsx") {
      const src = readFileSync(full, "utf8");
      // A "use client" file is not a boundary crossing — it and its children
      // are one client tree, and a function prop inside it is ordinary React.
      if (!/^\s*["']use client["']/m.test(src)) out.push(full);
    }
  }
  return out;
}

/** Strip comments so a docblock quoting the bad line cannot trip the rule. */
const stripComments = (src: string) =>
  src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");

/**
 * A JSX prop whose value opens a function literal:
 *   `prop={(a) => …}`   `prop={() => …}`   `prop={async (a) => …}`
 *   `prop={function …}`
 * `prop={x}` / `prop={obj.fn}` / `prop="str"` are NOT matched — an identifier
 * reference can be a server action, which IS serialisable, and this rule is
 * about literals written at the call site.
 */
const FUNCTION_PROP =
  /\b([a-zA-Z_$][\w$]*)=\{\s*(?:async\s+)?(?:\([^)]*\)\s*=>|[a-zA-Z_$][\w$]*\s*=>|function\b)/g;

const FILES = serverEntrypoints(EDITOR_ROOT);
const rel = (f: string) => f.replace(process.cwd() + "/", "");

describe("app/editor server components pass serialisable props", () => {
  it("scanned a plausible number of server entrypoints (guards the guard)", () => {
    // If the walker or the "use client" test broke, the rule below would pass
    // by looking at nothing.
    expect(FILES.length).toBeGreaterThan(3);
  });

  it("the matcher recognises the exact line that broke /editor/roadmap (guards the guard)", () => {
    const bad = 'lessonHref={(lessonId) => `/editor/course?lesson=${lessonId}`}';
    expect(new RegExp(FUNCTION_PROP.source).test(bad)).toBe(true);
    // …and leaves the fix alone.
    expect(new RegExp(FUNCTION_PROP.source).test('lessonPath="/editor/course"')).toBe(
      false,
    );
    expect(new RegExp(FUNCTION_PROP.source).test("communityId={orgId}")).toBe(false);
  });

  it("no server page or layout passes a function literal as a prop", () => {
    const offenders: string[] = [];
    for (const file of FILES) {
      const src = stripComments(readFileSync(file, "utf8"));
      const re = new RegExp(FUNCTION_PROP.source, "g");
      let m: RegExpExecArray | null;
      while ((m = re.exec(src))) {
        offenders.push(`${rel(file)} — ${m[1]}={…}`);
      }
    }
    expect(offenders).toEqual([]);
  });
});
