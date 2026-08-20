/**
 * Two source-level guards over the creators hub. Both pin CALL SITES, which
 * unit tests structurally cannot: the helpers they protect stay green while
 * the bug is reintroduced one layer up.
 *
 * ── 1. The "TT badge on a YouTube creator" regression (2026-07-24) ──
 * The admin "Public Creators (N)" list derived its platform badge with a
 * BINARY ternary:
 *
 *     {c.platform === "INSTAGRAM" ? "IG" : "TT"}
 *
 * A fallback that LIES about the stored platform: every non-Instagram row
 * rendered "TT". Production held 127 YOUTUBE and 20 FACEBOOK PublicCreator
 * rows, and the list's query applied NO platform filter — a read-only probe on
 * 2026-07-24 found 31 of the 50 rendered rows were non-IG/non-TT and therefore
 * badged "TT" incorrectly. Clicking refresh on one returned the
 * YouTube-not-implemented 501, which is what the bug report described as
 * "TikTok creators fail with can't refresh YouTube creators". The stored
 * `platform` was CORRECT for every row — no data repair was needed; the fix is
 * `platformShortLabel` (lib/platform-display.ts, unit-tested in
 * lib/__tests__/platform-display.test.ts).
 *
 * That list has since been ABSORBED into AllCreatorsSection, so the guard
 * moved with the code it guards — and still asserts the old call site can't
 * come back on either surface.
 *
 * ── 2. The consolidation itself, and then a placement correction ──
 * The owner's original complaint (2026-07-24) was that the same creator list
 * lived on two pages (admin Stats tab + /inspiration). That first landed the
 * hub on the public /inspiration page. A follow-up owner report (2026-07-25,
 * screenshot of the panel rendered for a Pro user) flagged that an ADMIN
 * management tool — refresh/delete included — did not belong in front of
 * paying users at all: "this should be on admin side not the actual inspo
 * library for users." So the hub moved a second time, off /inspiration
 * entirely and onto the admin page's Inspiration tab
 * (`AdminInspirationTab`, "All Creators" sub-view). These assertions guard
 * both moves: the hub must exist exactly once, and it must be on /admin, not
 * on any page a non-admin can load.
 *
 * Same readFileSync idiom as
 * lib/__tests__/public-creator-lower-username-idx-migration.test.ts, chosen
 * because AdminStatsTab is a ~1000-line recharts-heavy component whose full
 * mount would test everything except the lines that matter.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "fs";
import { join } from "path";

const hub = readFileSync(
  join(process.cwd(), "components", "inspiration", "AllCreatorsSection.tsx"),
  "utf-8",
);

const statsTab = readFileSync(
  join(process.cwd(), "app", "admin", "components", "AdminStatsTab.tsx"),
  "utf-8",
);

const manageTab = readFileSync(
  join(process.cwd(), "app", "admin", "components", "AdminManageTab.tsx"),
  "utf-8",
);

const inspirationTab = readFileSync(
  join(process.cwd(), "app", "admin", "components", "AdminInspirationTab.tsx"),
  "utf-8",
);

const inspirationPage = readFileSync(
  join(
    process.cwd(),
    "components",
    "inspiration",
    "InspirationCreatorsPage.tsx",
  ),
  "utf-8",
);

describe("creators hub — platform badge", () => {
  it("derives the badge via platformShortLabel, not a hand-rolled ternary", () => {
    expect(hub).toContain("platformShortLabel(creator.platform)");
  });

  it("imports the shared helper from lib/platform-display", () => {
    // Named-import list, not the exact one-symbol line: the hub also pulls
    // `formatHandle` from the same module, and this guard is about WHERE
    // platformShortLabel comes from, not about it being imported alone.
    expect(hub).toMatch(
      /import \{[^}]*\bplatformShortLabel\b[^}]*\} from "@\/lib\/platform-display"/,
    );
  });

  it("no longer contains the binary IG-or-TT fallback that mislabelled YouTube", () => {
    // The exact shape of the bug — any revival of it, on either surface,
    // fails here.
    const bug = /===\s*"INSTAGRAM"\s*\?\s*"IG"\s*:\s*"TT"/;
    expect(hub).not.toMatch(bug);
    expect(statsTab).not.toMatch(bug);
  });

  it("gates the per-creator refresh button on scraper availability", () => {
    // A YouTube/Facebook row has no worker scraper: PATCH
    // /api/admin/inspiration returns 501 for YOUTUBE and the refresh path
    // falls into `unsupported-platform:` for FACEBOOK. The button must not
    // promise an action that always fails.
    expect(hub).toContain("canRefreshCreator(creator)");
    expect(hub).toContain("disabled={busy || !refreshable}");
  });
});

describe("creators hub — one place, not two", () => {
  it("removed the duplicated per-creator list from the admin Stats tab", () => {
    // The old list's two unmistakable fingerprints: its heading and the
    // per-row map over inspirationStats.creators.
    expect(statsTab).not.toContain(
      "Public Creators ({inspirationStats.creators.length})",
    );
    expect(statsTab).not.toContain("inspirationStats.creators.map");
  });

  it("does not render the hub (or a pointer to it) on the public /inspiration page", () => {
    // 2026-07-25 correction: an admin management tool must not render for
    // Pro users at all — not even behind a client-side probe. No import, no
    // <AllCreatorsSection />, no leftover pointer component.
    expect(inspirationPage).not.toContain("AllCreatorsSection");
    expect(inspirationPage).not.toContain("AllCreatorsAdminPointer");
  });

  it("the pointer component is gone — it only ever pointed the wrong way", () => {
    // The hub's own comments are allowed to name the removed component in
    // prose (recording why the `id="all-creators"` anchor has no in-app
    // caller anymore); what must be gone is the export/JSX itself.
    expect(hub).not.toContain("export function AllCreatorsAdminPointer");
    expect(hub).not.toContain("<AllCreatorsAdminPointer");
    expect(statsTab).not.toContain("AllCreatorsAdminPointer");
  });

  it("the admin Stats tab has no reference to the hub at all", () => {
    // The stat cards + add-creator form stay on the Stats tab; the hub itself
    // (and any pointer to it) lives only on the Inspiration tab now.
    expect(statsTab).not.toContain("AllCreatorsSection");
  });

  it("renders on the admin page's Inspiration tab", () => {
    expect(inspirationTab).toContain(
      'import { AllCreatorsSection } from "@/components/inspiration/AllCreatorsSection"',
    );
    expect(inspirationTab).toContain("<AllCreatorsSection />");
  });

  it("renders both groups on the hub", () => {
    expect(hub).toContain('group="connected"');
    expect(hub).toContain('group="external"');
  });

  it("reuses the shared AffiliationTag chip rather than building a second one", () => {
    // Owner: "reuse that component, do not build a second tag chip."
    expect(hub).toContain(
      'import { AffiliationTag } from "@/components/ui/AffiliationTag"',
    );
    expect(manageTab).toContain(
      'import { AffiliationTag } from "@/components/ui/AffiliationTag"',
    );
    // The inline pill markup the chip was extracted from must be gone from
    // the Manage tab, or there would be two chips again.
    expect(manageTab).not.toContain(
      "rounded-full text-[10px] font-medium uppercase tracking-wide bg-blue-700/15",
    );
  });
});
