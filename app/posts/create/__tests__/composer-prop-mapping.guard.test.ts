/**
 * EVERY composer prop is named at the call site, not just the ones somebody
 * remembered.
 *
 * `app/posts/create/page.tsx` re-spells `NewVideoComposerProps` field by field.
 * A prop the component starts requiring therefore stops at that mapping unless
 * it is written there, and the component happily renders with it undefined —
 * which is how the dead-account fix shipped inert (see
 * `__tests__/composer-staleness-wiring-guard.test.ts`, which pins that ONE
 * field). This pins the SHAPE: whatever the props interface says, the call site
 * has to say too.
 *
 * A source guard, not a render test, because the defect IS the mapping's shape.
 * A render test with a fetch stub would still pass if someone re-broke it by
 * rewriting the mapping a different way.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const read = (p: string) => readFileSync(join(process.cwd(), p), "utf8");

const composer = read("components/posts/composer/NewVideoComposer.tsx");
const page = read("app/posts/create/page.tsx");
const planPanel = read("components/posts/composer/BatchPlanPanel.tsx");

/** The prop names an interface declares, in whichever file holds it. */
function declaredProps(
  source: string,
  interfaceName: string,
): readonly string[] {
  const start = source.indexOf(`export interface ${interfaceName} {`);
  expect(start).toBeGreaterThan(-1);
  const end = source.indexOf("\n}", start);
  expect(end).toBeGreaterThan(start);
  const block = source.slice(start, end);
  return [...block.matchAll(/^\s*readonly (\w+)[?]?:/gm)].map((m) => m[1]);
}

/** The JSX one file hands a component. */
function callSite(source: string, tag: string): string {
  const start = source.indexOf(`<${tag}`);
  expect(start).toBeGreaterThan(-1);
  const end = source.indexOf("/>", start);
  expect(end).toBeGreaterThan(start);
  return source.slice(start, end);
}

describe("app/posts/create/page.tsx forwards every composer prop", () => {
  it("declares at least the three the composer has always taken", () => {
    const props = declaredProps(composer, "NewVideoComposerProps");
    expect(props).toContain("campaigns");
    expect(props).toContain("onCreated");
    expect(props).toContain("onConnectAccounts");
  });

  it("names each declared prop at the call site", () => {
    const jsx = callSite(page, "NewVideoComposer");
    const missing = declaredProps(composer, "NewVideoComposerProps").filter(
      (p) => !jsx.includes(`${p}=`),
    );
    expect(missing).toEqual([]);
  });
});

/**
 * ⛳ THE SAME HAZARD, ONE LEVEL DOWN. `NewVideoComposer` re-spells
 * `BatchPlanPanelProps` field by field the same way the page re-spells its own,
 * so a prop the panel starts requiring stops at that mapping and the panel
 * renders with it undefined. `gate` is the one that matters: undefined would
 * read as "not offered" forever, or — worse, if the check is ever loosened —
 * as an uncapped plan.
 */
describe("NewVideoComposer forwards every BatchPlanPanel prop", () => {
  it("declares the ones the panel cannot work without", () => {
    const props = declaredProps(planPanel, "BatchPlanPanelProps");
    expect(props).toContain("campaigns");
    expect(props).toContain("gate");
    expect(props).toContain("onBack");
    expect(props).toContain("onPlanned");
  });

  it("names each declared prop at the call site", () => {
    const jsx = callSite(composer, "BatchPlanPanel");
    const missing = declaredProps(planPanel, "BatchPlanPanelProps").filter(
      // `runDeps` is a TEST/HARNESS seam and production deliberately omits it,
      // which is a real answer rather than a forgotten field.
      (p) => p !== "runDeps" && !jsx.includes(`${p}=`),
    );
    expect(missing).toEqual([]);
  });
});
