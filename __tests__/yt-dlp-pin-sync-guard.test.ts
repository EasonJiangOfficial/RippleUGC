/**
 * Guard: the two yt-dlp pins must declare the SAME version.
 *
 * ═══ WHY THIS EXISTS ═══════════════════════════════════════════════════════
 * `YT_DLP_VERSION` is declared TWICE — worker/scrape.ts and
 * worker/example-video.ts — and example-video.ts's own comment says the two
 * are "kept in sync manually". Manually is exactly as reliable as it sounds:
 * by 2026-08-21 the two lines still agreed on the version but their trailing
 * comments had already drifted apart ("as of 2026-07-21" vs "as of
 * 2026-07-11"), which is the same drift one edit earlier.
 *
 * The pin is not cosmetic. Both files download that exact release and both
 * feed the same binary to the same extraction paths, so a half-applied bump
 * means whichever Railway service booted the other file installs a DIFFERENT
 * yt-dlp than the one that was tested. Worse, worker/scrape.ts's staleness
 * alert (`warnIfYtDlpPinStale`, ALERT_CODES.YT_DLP_PIN_STALE) only ever reads
 * ITS OWN constant — so a stale example-video.ts pin would age indefinitely
 * with nothing watching it at all.
 *
 * ═══ WHAT IS DELIBERATELY NOT ASSERTED ═════════════════════════════════════
 * Which version it is, and whether it is current. "Is the pin stale" is
 * already owned by lib/scrape/yt-dlp-pin-staleness.ts and its own tests, and
 * pinning a literal here would mean a version bump had to touch three files
 * instead of two — making the drift MORE likely, not less. The invariant is
 * only "these two agree".
 *
 * Reads the source text rather than importing the modules: importing
 * worker/scrape.ts boots BullMQ workers and shells out to curl (see
 * lib/scrape/yt-dlp-pin-staleness.ts's doc comment for the same reasoning),
 * and worker/example-video.ts installs yt-dlp as a top-level side effect.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const PIN_FILES = [
  "worker/scrape.ts",
  "worker/example-video.ts",
] as const;

/** Extract the `const YT_DLP_VERSION = "..."` literal from a source file. */
function pinIn(relativePath: string): string | null {
  const source = readFileSync(join(process.cwd(), relativePath), "utf8");
  const match = source.match(
    /^\s*const\s+YT_DLP_VERSION\s*=\s*"([^"]+)"/m,
  );
  return match ? match[1] : null;
}

describe("yt-dlp pins stay in sync across both workers", () => {
  it.each(PIN_FILES)("%s declares a YT_DLP_VERSION", (file) => {
    expect(
      pinIn(file),
      `${file} must declare \`const YT_DLP_VERSION = "..."\` — the sync guard ` +
        "cannot see a pin that has been renamed or computed",
    ).toBeTruthy();
  });

  it("both files pin the SAME release", () => {
    const [scrapePin, examplePin] = PIN_FILES.map(pinIn);
    expect(
      examplePin,
      "worker/example-video.ts and worker/scrape.ts pin different yt-dlp " +
        `releases (${examplePin} vs ${scrapePin}). Bump BOTH: they install the ` +
        "same binary for the same extraction paths, and only scrape.ts's pin " +
        "is watched by the YT_DLP_PIN_STALE staleness alert.",
    ).toBe(scrapePin);
  });

  it("the pin parses as a yt-dlp release tag, so the staleness alert can date it", () => {
    // An unparseable pin is not silently ignored — assessYtDlpPinStaleness
    // fails toward visibility and flags it — but it also means the age is
    // unknowable, which is a worse signal than a number.
    for (const file of PIN_FILES) {
      expect(pinIn(file) ?? "", `${file}`).toMatch(/^\d{4}\.\d{2}\.\d{2}(\.\d+)?$/);
    }
  });
});
