/**
 * "Who can view this video" is refused while Public is visibly selected.
 *
 * ═══ THE BUG, WITH RUNTIME EVIDENCE ════════════════════════════════════════
 * The submit gate calls `isTikTokSettingsValid(s)`, which requires
 * `s.privacyLevelOptions` to be non-empty AND to contain `s.privacyLevel`.
 * That array is a MIRROR of the account's creator_info, and the only thing
 * that writes it is a `useEffect` inside TikTokPostSettings.
 *
 * The Advanced settings panel is collapsed by default (`useState(false)`), and
 * it used to be rendered as `{advancedOpen && <TikTokPostSettings …>}`.
 * Collapsed therefore meant UNMOUNTED — so the effect never ran, the mirror
 * stayed [], and Schedule was refused with "pick who can view this post under
 * Advanced settings". Opening the panel showed **Public** already selected,
 * because the <select> renders from the live creator_info rather than the
 * mirror. The message pointed at a control that was visibly already set.
 *
 * The data was never missing. Probed live against the seeded account:
 *   GET /api/accounts/<id>/tiktok-creator-info
 *   → {"privacyLevelOptions":["PUBLIC_TO_EVERYONE","SELF_ONLY", …]}
 * Post-for-Me accounts get a synthetic list from the route, so options exist.
 * The mount was the problem.
 *
 * This is a source guard because NewVideoComposer is an enormous client
 * component (uploads, drag-drop, per-platform settings, Stripe) whose full
 * render is neither cheap nor stable — the repo uses static-source guards for
 * exactly that class of file.
 */
import { readFileSync } from "node:fs";
import { describe, it, expect } from "vitest";

/**
 * ⚠️ THE SUBJECT MOVED, 2026-08-10. The platforms step — and with it the
 * `hidden` disclosure this whole file exists to protect — was extracted out of
 * `NewVideoComposer.tsx` into `ComposerPlatformsStep.tsx` so the new batch-post
 * flow could reuse it instead of growing a second copy (commit `b77e67e7`).
 *
 * This guard caught that move by going red, which is exactly its job: the
 * mechanism is load-bearing and a second copy of it is precisely how the
 * original bug would come back. Retarget rather than relax — the assertions
 * below are unchanged, they just read the file the code now lives in.
 *
 * Both files are read, and BOTH are asserted to be substantial, so a rename
 * that empties one cannot pass by matching an empty string.
 */
const platformsStep = readFileSync(
  new URL("../ComposerPlatformsStep.tsx", import.meta.url),
  "utf8",
);
const composer = readFileSync(
  new URL("../NewVideoComposer.tsx", import.meta.url),
  "utf8",
);
const settings = readFileSync(
  new URL("../../TikTokPostSettings.tsx", import.meta.url),
  "utf8",
);

describe("advanced settings stay mounted while collapsed", () => {
  it("read every source (guards the guard)", () => {
    expect(platformsStep.length).toBeGreaterThan(2000);
    expect(composer.length).toBeGreaterThan(5000);
    expect(settings.length).toBeGreaterThan(5000);
  });

  it("does NOT unmount the panel when collapsed", () => {
    // The exact regression: a conditional render around the per-platform
    // settings. If this comes back, the effect stops running and the gate
    // starts refusing valid posts again.
    expect(platformsStep).not.toMatch(/\{advancedOpen && \(\s*\n\s*<div/);
    // And it must not come back in the composer either, now that the step is
    // a shared component the composer renders rather than owns.
    expect(composer).not.toMatch(/\{advancedOpen && \(\s*\n\s*<div/);
  });

  it("hides it instead, which keeps children mounted", () => {
    expect(platformsStep).toContain("hidden={!advancedOpen}");
  });

  it("still renders TikTokPostSettings for every selected TikTok account", () => {
    expect(platformsStep).toContain("<TikTokPostSettings");
    expect(platformsStep).toContain("tiktokSelected.map");
  });

  it("there is exactly ONE disclosure, not a copy per flow", () => {
    // The extraction existed to stop batch-post growing a second copy. If one
    // reappears in the composer, the two can drift and only one gets fixed.
    expect(composer).not.toContain("hidden={!advancedOpen}");
    expect(composer).not.toContain("<TikTokPostSettings");
  });

  it("the gate still depends on the mirror this mount populates", () => {
    // If validation ever stops reading privacyLevelOptions, the mount
    // requirement above is obsolete and this file should be revisited rather
    // than left asserting something that no longer matters.
    expect(composer).toContain("isTikTokSettingsValid");
    expect(settings).toContain("privacyLevelOptions");
    expect(settings).toMatch(
      /patch\.privacyLevelOptions = opts|privacyLevelOptions: opts/,
    );
  });

  it("the panel is still collapsed by default — the fix must not open it", () => {
    // Mounting is not the same as expanding. Forcing the panel open would be a
    // different (and worse) change: it would push every creator through
    // per-platform settings they did not ask for.
    expect(composer).toMatch(/const \[advancedOpen, setAdvancedOpen\] = useState\(false\)/);
  });
});
