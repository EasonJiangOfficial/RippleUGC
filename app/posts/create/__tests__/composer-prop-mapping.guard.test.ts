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
const finishedScreen = read(
  "components/posts/composer/BatchFinishedScreen.tsx",
);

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
 * ⚠️ RETARGETED TWICE, and each move is the point rather than a rename.
 * `BatchPlanPanel` → `BatchSourceScreen` (2026-08-23 morning) when the Plan
 * count screen's third card was merged away and the panel's staging screen
 * became a step body. Then `BatchSourceScreen` → `BatchFinishedScreen`
 * (2026-08-23) when the merged material step SPLIT into two — `clips` for the
 * footage an editor cuts, `finished` for the cuts that are already done.
 * `BatchSourceScreen` makes its videos out of the files it is given, which
 * cannot express "this video has clips, that one is already cut, this one is
 * empty"; `BatchFinishedScreen` attaches a cut to a video the count screen
 * already planned. The composer's call site moved with it.
 *
 * The hazard did not change. `NewVideoComposer` re-spells the screen's props
 * field by field the same way the page re-spells its own, so a prop the screen
 * starts requiring stops at that mapping and the screen renders with it
 * undefined. `blocked` is the one that matters here: undefined would read as
 * "nothing is wrong" and let a refused batch walk to the run.
 */
describe("NewVideoComposer forwards every BatchFinishedScreen prop", () => {
  it("declares the ones the screen cannot work without", () => {
    const props = declaredProps(finishedScreen, "BatchFinishedScreenProps");
    expect(props).toContain("videos");
    expect(props).toContain("finished");
    expect(props).toContain("blocked");
    expect(props).toContain("onAddFiles");
    expect(props).toContain("onScan");
  });

  it("names each declared prop at the call site", () => {
    const jsx = callSite(composer, "BatchFinishedScreen");
    const missing = declaredProps(
      finishedScreen,
      "BatchFinishedScreenProps",
    ).filter((p) => !jsx.includes(`${p}=`));
    expect(missing).toEqual([]);
  });
});
