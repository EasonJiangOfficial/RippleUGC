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
const videosStep = read("components/posts/composer/VideosStep.tsx");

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

  it("forwards the campaign approval fields used by the per-row lead-time policy", () => {
    const jsx = callSite(page, "NewVideoComposer");
    expect(jsx).toContain("requireApproval: c.requireApproval ?? false");
    expect(jsx).toContain('approvalMode: c.approvalMode ?? "NONE"');
    expect(jsx).toContain("brand: c.brand ? { orgType: c.brand.orgType ?? null } : null");
  });

  it("forwards every Swello account capability and stored Facebook choice", () => {
    const jsx = callSite(page, "NewVideoComposer");
    for (const field of [
      "swelloTikTokDefaultsAvailable",
      "swelloYouTubeDefaultsAvailable",
      "swelloInstagramAvailable",
      "swelloFacebookCrosspostAvailable",
      "boostedFacebookCrosspost",
    ]) expect(jsx).toContain(`${field}: a.${field}`);
  });
});

/**
 * ⛳ THE SAME HAZARD, ONE LEVEL DOWN.
 *
 * ⚠️ RETARGETED THREE TIMES, and each move followed the step that owns the
 * batch's list. `BatchPlanPanel` → `BatchSourceScreen` when the count screen's
 * third card was merged away; → `BatchFinishedScreen` when the material step
 * split in two; → `VideosStep` on 2026-08-23, when the owner asked for
 * *"adding videos should be a different step entirely"* and the finished-video
 * step was removed from Plan altogether.
 *
 * The hazard never changed. `NewVideoComposer` re-spells the screen's props
 * field by field the way the page re-spells its own, so a prop the screen
 * starts requiring stops at that mapping and the screen renders with it
 * undefined. Here `campaignFor` and `onRemove` are the ones that matter:
 * undefined would silently give every video no UGC deal, and would leave a
 * list that cannot shrink.
 */
describe("NewVideoComposer forwards every VideosStep prop", () => {
  it("declares the ones the step cannot work without", () => {
    const props = declaredProps(videosStep, "VideosStepProps");
    expect(props).toContain("videos");
    expect(props).toContain("campaigns");
    expect(props).toContain("campaignFor");
    expect(props).toContain("onCampaign");
    expect(props).toContain("onAdd");
    expect(props).toContain("onRemove");
  });

  it("names each declared prop at the call site", () => {
    const jsx = callSite(composer, "VideosStep");
    const missing = declaredProps(videosStep, "VideosStepProps").filter(
      (prop) => !jsx.includes(`${prop}=`),
    );
    expect(missing).toEqual([]);
  });
});
