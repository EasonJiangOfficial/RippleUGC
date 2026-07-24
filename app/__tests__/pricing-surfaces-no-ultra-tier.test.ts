/**
 * Pricing surfaces — Ultra tier user-facing purge (owner directive
 * 2026-07-23): "Every mention of Ultra tier should be deleted from the
 * frontend and the user side."
 *
 * Static-source guards (mirrors app/__tests__/landing-no-ultra-tier.test.ts)
 * for the two remaining public/in-app marketing surfaces that used to carry
 * Ultra copy: the in-app upgrade page (app/pricing/page.tsx, reached from
 * Settings) and the /fable landing variant's "Editor pipeline" bento tile
 * (components/fable/PoolsSection.tsx). app/pricing/decide/page.tsx — the
 * post-trial decision page, which carried the most Ultra content (the whole
 * "Ripple Ultra" apply band + comparison column) — is covered by
 * lib/__tests__/plan-staff-parity.test.ts.
 */
import { readFileSync } from "node:fs";
import { describe, it, expect } from "vitest";

describe("app/pricing/page.tsx has no Ultra tier content", () => {
  const source = readFileSync(new URL("../pricing/page.tsx", import.meta.url), "utf8");

  it("no mention of 'Ultra' survives anywhere in the source", () => {
    expect(source).not.toMatch(/ultra/i);
  });

  it("no import of the removed MAX_ULTRA_WAITLIST_PRIORITY constant", () => {
    expect(source).not.toContain("MAX_ULTRA_WAITLIST_PRIORITY");
  });
});

describe("components/fable/PoolsSection.tsx has no Ultra tier content", () => {
  const source = readFileSync(
    new URL("../../components/fable/PoolsSection.tsx", import.meta.url),
    "utf8",
  );

  it("no mention of 'Ultra' survives in the Editor-pipeline tile copy", () => {
    expect(source).not.toMatch(/ultra/i);
  });

  it("the Editor pipeline tile copy is otherwise intact (not gutted, just de-Ultra'd)", () => {
    expect(source).toContain("Editor pipeline");
    expect(source).toContain(
      "Editors drop finished cuts in Drive. RippleUGC imports what is",
    );
  });
});
