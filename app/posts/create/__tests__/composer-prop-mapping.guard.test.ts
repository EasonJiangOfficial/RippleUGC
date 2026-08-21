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

/** The prop names the component declares. */
function declaredProps(): readonly string[] {
  const start = composer.indexOf("export interface NewVideoComposerProps {");
  expect(start).toBeGreaterThan(-1);
  const end = composer.indexOf("\n}", start);
  expect(end).toBeGreaterThan(start);
  const block = composer.slice(start, end);
  return [...block.matchAll(/^\s*readonly (\w+)[?]?:/gm)].map((m) => m[1]);
}

/** The JSX the page hands it. */
function callSite(): string {
  const start = page.indexOf("<NewVideoComposer");
  expect(start).toBeGreaterThan(-1);
  const end = page.indexOf("/>", start);
  expect(end).toBeGreaterThan(start);
  return page.slice(start, end);
}

describe("app/posts/create/page.tsx forwards every composer prop", () => {
  it("declares at least the three the composer has always taken", () => {
    const props = declaredProps();
    expect(props).toContain("campaigns");
    expect(props).toContain("onCreated");
    expect(props).toContain("onConnectAccounts");
  });

  it("names each declared prop at the call site", () => {
    const jsx = callSite();
    const missing = declaredProps().filter((p) => !jsx.includes(`${p}=`));
    expect(missing).toEqual([]);
  });
});
