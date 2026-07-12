/**
 * Tests for worker/popular-creator-enrich.ts's poll WHERE clause — PR-A
 * items 3 + 4.
 *
 * Mirrors popular-creator-enrich-filters.test.ts's established pattern
 * (source-text assertions, not a live-Postgres run — see CONCERNS in the
 * PR: the raw $queryRaw SQL text is asserted for shape, not executed
 * against a real database in this suite): the worker registers a BullMQ
 * Worker + repeatable scheduler at module load, which is too noisy for a
 * unit test, and the actual selection logic lives inside a raw SQL
 * template that isn't separately exported.
 *
 * Item 3 — creator scope widened from `pc."isPopular" = true` alone to
 * `(pc."isPopular" = true OR EXISTS (campaign-linked check))`, the SQL
 * mirror of CAMPAIGN_LINKED_INSPIRATION_WHERE
 * (lib/popular-creator-sync.ts). The once-per-video guarantee
 * (`enrichedAt IS NULL AND unEnrichable = false`) must be untouched, and
 * strays (neither popular nor linked) must remain excluded from the
 * DEFAULT poll's creator scope.
 *
 * Item 4 — the previously-decorative `unEnrichableCheckedAt` claim
 * sentinel now actually appears in the WHERE clause of BOTH branches
 * (explicit-videoIds backfill AND the default creator-scope poll).
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const SRC = readFileSync(
  resolve(__dirname, "..", "popular-creator-enrich.ts"),
  "utf8",
);

describe("popular-creator-enrich worker — creator scope widening (PR-A item 3)", () => {
  it("retains isPopular = true as one arm of the OR", () => {
    expect(SRC).toMatch(/pc\."isPopular"\s*=\s*true/);
  });

  it("adds an EXISTS clause over RefreshTarget/CampaignRefreshLink/Campaign", () => {
    expect(SRC).toMatch(/EXISTS\s*\(/);
    expect(SRC).toContain('"RefreshTarget" rt');
    expect(SRC).toContain('"CampaignRefreshLink" crl');
    expect(SRC).toContain('"Campaign" c');
    expect(SRC).toMatch(/rt\."publicCreatorId"\s*=\s*pc\.id/);
  });

  it("the campaign-link EXISTS clause requires archivedAt IS NULL AND isMaster = false — mirrors ELIGIBLE_CAMPAIGN_LINK_WHERE", () => {
    expect(SRC).toMatch(/c\."archivedAt"\s+IS\s+NULL/);
    expect(SRC).toMatch(/c\."isMaster"\s*=\s*false/);
  });

  it("ties the SQL to the Prisma predicate name by comment, so the two can't silently drift", () => {
    expect(SRC).toContain("CAMPAIGN_LINKED_INSPIRATION_WHERE");
  });

  it("MUTATION SMOKE: isPopular alone (no OR/EXISTS) would fail this — the widened shape must be present, not the old narrow one", () => {
    // The OLD shape was exactly `AND pc."isPopular" = true` with nothing
    // else following inside that WHERE clause's creator-scope condition.
    // The NEW shape wraps it in a parenthesized OR with an EXISTS arm.
    expect(SRC).toMatch(/AND\s*\(\s*pc\."isPopular"\s*=\s*true\s*\n\s*OR EXISTS/);
  });

  it("keeps the once-per-video guarantee: enrichedAt IS NULL AND unEnrichable = false, unchanged by the scope widening", () => {
    const matches = SRC.match(/pcv\."enrichedAt"\s+IS\s+NULL/g) ?? [];
    expect(matches.length).toBeGreaterThanOrEqual(2); // both WHERE branches
    const unenrichableMatches = SRC.match(/pcv\."unEnrichable"\s*=\s*false/g) ?? [];
    expect(unenrichableMatches.length).toBeGreaterThanOrEqual(2);
  });

  it("does NOT widen to stray creators — no unconditional TRUE / removed isPopular check", () => {
    // A stray is neither isPopular nor campaign-linked; the widened clause
    // must still be an AND-gated OR/EXISTS check, not e.g. `AND true` or a
    // bare `INNER JOIN "PublicCreator" pc ...` with no creator-scope
    // condition at all.
    expect(SRC).not.toMatch(/AND\s+true\s*$/m);
    // The default branch must still JOIN PublicCreator to evaluate scope.
    expect(SRC).toContain('INNER JOIN "PublicCreator" pc');
  });
});

describe("popular-creator-enrich worker — claim sentinel enforced (PR-A item 4)", () => {
  it("the WHERE clause now filters on unEnrichableCheckedAt (previously write-only)", () => {
    expect(SRC).toMatch(/pcv\."unEnrichableCheckedAt"\s+IS\s+NULL/);
  });

  it("the sentinel condition is a staleness window, not a permanent exclusion (OR < cutoff)", () => {
    expect(SRC).toMatch(
      /unEnrichableCheckedAt"\s+IS\s+NULL\s*\n?\s*OR pcv\."unEnrichableCheckedAt"\s*</,
    );
  });

  it("defines CLAIM_STALE_MS strictly shorter than the tick interval (transient-retry contract)", () => {
    expect(SRC).toContain("CLAIM_STALE_MS");
    // Explicit doc comment stating the ordering constraint, so a future
    // edit that widens the window past the tick interval is flagged in
    // review even if it doesn't trip a runtime assertion.
    expect(SRC).toMatch(/SHORTER than ENRICH_INTERVAL_MS/);
  });

  it("applies the sentinel to BOTH WHERE branches (videoIds backfill AND default poll)", () => {
    const occurrences = (SRC.match(/claimSentinelFragment/g) ?? []).length;
    // Defined once + used at least twice (embedded via template literal in
    // both filterFragment branches).
    expect(occurrences).toBeGreaterThanOrEqual(3);
  });

  it("MUTATION SMOKE: removing the sentinel filter (reverting to write-only) would fail the two tests above", () => {
    // Direct structural check the sentinel constant is actually threaded
    // into the query text, not just declared and unused.
    const claimStaleCutoffUsage = SRC.match(/claimStaleCutoff/g) ?? [];
    expect(claimStaleCutoffUsage.length).toBeGreaterThanOrEqual(2); // declared + interpolated
  });
});
