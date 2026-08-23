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
const sourceScreen = read("components/posts/composer/BatchSourceScreen.tsx");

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
 * ⛳ THE SAME HAZARD, ONE LEVEL DOWN.
 *
 * ⚠️ RETARGETED 2026-08-23 FROM `BatchPlanPanel` TO `BatchSourceScreen`, and
 * the move is the point rather than a rename. The composer used to route the
 * Plan count screen's third card ("Videos I already have") into
 * `BatchPlanPanel`. That card is gone: the batch answers were merged into one
 * and the panel's staging screen is now a step BODY inside the merged material
 * step (see `autoEditing` in the composer). So the call site this guard has to
 * watch moved with it.
 *
 * The hazard did not change. `NewVideoComposer` re-spells the screen's props
 * field by field the same way the page re-spells its own, so a prop the screen
 * starts requiring stops at that mapping and the screen renders with it
 * undefined. `blocked` is the one that matters here: undefined would read as
 * "nothing is wrong" and let a refused batch walk to the run.
 *
 * `onNext` is excluded on purpose and it is a real answer, not a forgotten
 * field: its ABSENCE is what tells the screen it is a step body, so it renders
 * neither its own header nor its own footer and the composer's single heading
 * and single Continue stand. Passing it here would print both twice. See
 * `BatchSourceScreenProps`.
 */
describe("NewVideoComposer forwards every BatchSourceScreen prop", () => {
  it("declares the ones the screen cannot work without", () => {
    const props = declaredProps(sourceScreen, "BatchSourceScreenProps");
    expect(props).toContain("items");
    expect(props).toContain("blocked");
    expect(props).toContain("onAddFiles");
    expect(props).toContain("onScan");
  });

  it("names each declared prop at the call site", () => {
    const jsx = callSite(composer, "BatchSourceScreen");
    const missing = declaredProps(sourceScreen, "BatchSourceScreenProps").filter(
      (p) => p !== "onNext" && !jsx.includes(`${p}=`),
    );
    expect(missing).toEqual([]);
  });
});
