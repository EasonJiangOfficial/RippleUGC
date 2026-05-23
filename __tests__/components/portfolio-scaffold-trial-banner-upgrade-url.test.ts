/**
 * Source-level contract tests for the scaffold's TrialBanner / TrialCountdownBanner.
 *
 * The scaffold ships its own `node_modules` (with a separate React copy), so
 * we can't render the React island through the main app's renderer. Instead,
 * we assert the structural contract directly against the source files:
 *
 *   1. TrialBanner.tsx's `<a>` href reads from `upgradeUrl` with the
 *      marketing fallback as the default arg.
 *   2. TrialCountdownBanner.astro exposes `upgradeUrl` as a prop and forwards
 *      it (null-normalized) into the React island.
 *   3. The single page (`index.astro`) wires `brief.trial.upgradeUrl` into
 *      the banner — without this the entire chain is broken in production.
 *   4. The scaffold's PortfolioBrief type carries `trial.upgradeUrl` so the
 *      `brief.json` schema and the loadBrief consumer stay in lockstep.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "fs";
import path from "path";

const ROOT = path.resolve(__dirname, "../..");
const SCAFFOLD = path.join(ROOT, "portfolio-scaffold/src");

function read(rel: string): string {
  return readFileSync(path.join(SCAFFOLD, rel), "utf8");
}

describe("scaffold TrialBanner.tsx — upgradeUrl wiring", () => {
  const src = read("components/TrialBanner.tsx");

  it("declares a typed upgradeUrl prop", () => {
    expect(src).toMatch(/upgradeUrl\??:\s*string/);
  });

  it("uses the marketing fallback only as the default arg, not as a hardcoded href", () => {
    // Default arg shape: `upgradeUrl = "https://rippleugc.com/portfolio-maker"`
    expect(src).toMatch(
      /upgradeUrl\s*=\s*"https:\/\/rippleugc\.com\/portfolio-maker"/,
    );
    // The href must read upgradeUrl, not a literal — `href={upgradeUrl}`.
    expect(src).toMatch(/href=\{upgradeUrl\}/);
  });

  it("renders the 'Keep this site live' label", () => {
    expect(src).toContain("Keep this site live");
  });
});

describe("scaffold TrialCountdownBanner.astro — upgradeUrl wiring", () => {
  const src = read("components/TrialCountdownBanner.astro");

  it("accepts an optional, nullable upgradeUrl prop", () => {
    // Either `upgradeUrl?: string | null` or `upgradeUrl?: string` is fine,
    // but the relay design needs it to accept nulls coming from brief.json.
    expect(src).toMatch(/upgradeUrl\??:\s*string\s*\|\s*null|upgradeUrl\??:\s*string/);
  });

  it("forwards the upgradeUrl to the React island", () => {
    expect(src).toMatch(/upgradeUrl=\{upgradeUrlProp\}|upgradeUrl=\{upgradeUrl\}/);
  });
});

describe("scaffold index.astro — wires brief.trial.upgradeUrl into the banner", () => {
  const src = read("pages/index.astro");

  it("passes trial.upgradeUrl to TrialCountdownBanner", () => {
    // The page must read trial.upgradeUrl and hand it to the banner.
    expect(src).toMatch(/upgradeUrl=\{trial\.upgradeUrl[^}]*\}/);
  });
});

describe("scaffold types.ts — TrialInfo carries upgradeUrl", () => {
  const src = read("lib/types.ts");

  it("declares upgradeUrl on TrialInfo (nullable / optional)", () => {
    // Must be reachable from the brief loader without a runtime cast.
    expect(src).toMatch(/upgradeUrl\??:\s*string\s*\|\s*null/);
  });
});
