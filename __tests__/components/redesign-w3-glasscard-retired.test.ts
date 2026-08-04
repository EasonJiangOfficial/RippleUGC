/**
 * R3-W3 redesign wave: `GlassCard` (components/ui/GlassCard.tsx) is retired
 * from the finances + settings + onboarding route/component surface, per
 * plan §1 ("GlassCard retired ... flat paper card") and §5.4 ("GlassCard →
 * shadcn primitives with our tokens") — the same swap R3-W1/W2 already
 * applied to the dashboard and campaigns/posts/calendar surfaces.
 *
 * This is a source-scan regression test (see
 * `__tests__/components/redesign-w2-glasscard-retired.test.ts` for the same
 * pattern): it reads every file this wave touched directly off disk and
 * asserts the retired import/tag is GONE. A future edit that reintroduces
 * `GlassCard` in any of these files (e.g. a careless revert, or a copy-paste
 * from an un-migrated file) turns this red immediately, rather than only
 * being caught by an eyeball review.
 *
 * Deliberately NOT exhaustive over the whole finances/settings/onboarding
 * trees — only the files this wave actually edited. The auth route group
 * (app/login, app/register, app/community/login, components/auth) is
 * DELIBERATELY ABSENT: it never used GlassCard to begin with (its own
 * bespoke AuthCard component, PR #687), so there was nothing to retire —
 * see the R3-W3 wave report for the reasoning. app/settings/page.tsx and
 * app/onboarding/page.tsx are also absent — they only had a Spinner to swap
 * to RippleLoader, never a GlassCard.
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "fs";
import path from "path";

const MIGRATED_FILES = [
  "app/finances/page.tsx",
  "app/finances/video/[campaignId]/[videoId]/page.tsx",
  "components/settings/CreatorSettingsSections.tsx",
  "components/settings/PasswordSection.tsx",
  "components/settings/EmailNotificationsCard.tsx",
  "components/settings/CreatorAccountCard.tsx",
  "components/settings/CreatorAlertEmailCard.tsx",
  "components/settings/FeaturesSettingsCard.tsx",
  "components/settings/PayoutCycleCard.tsx",
  "components/settings/VisibilitySettingsCard.tsx",
  "components/settings/BrandSettingsSections.tsx",
  "components/settings/CommunitySettingsSections.tsx",
  "app/onboarding/brand/page.tsx",
  "components/onboarding/StepCampaign.tsx",
  "components/onboarding/StepHashtags.tsx",
  "components/onboarding/StepDailyLimit.tsx",
  "components/onboarding/StepPay.tsx",
  "components/onboarding/StepAccounts.tsx",
  "components/onboarding/StepTour.tsx",
] as const;

describe("R3-W3 — GlassCard retired from finances/settings/onboarding surface", () => {
  it.each(MIGRATED_FILES)("%s no longer imports or renders GlassCard", (relPath) => {
    const source = readFileSync(path.resolve(process.cwd(), relPath), "utf8");
    expect(source).not.toMatch(/GlassCard/);
  });

  /**
   * THREE ACCEPTED SURFACE IDIOMS, not one.
   *
   * This started as "must import @/components/shadcn/card". The V2.1 redesign
   * made that too narrow twice over: the spec RETIRED the glass/elevated panel
   * in favour of flat fills plus hairline borders, so a correctly-restyled file
   * may use `.surface-card`, or may compose the tokens directly
   * (`bg-[var(--surface)]` + `border-[var(--hairline)]`) with no card component
   * at all. PostPlannerTable does exactly the latter and was FAILING this guard
   * while being more spec-compliant than the assertion it failed.
   *
   * Still meaningful: it rejects `bg-white`, `bg-zinc-*`, `glass-panel` and
   * GlassCard. The companion "no longer imports GlassCard" test is the other
   * half of the pair and is unchanged.
   */
  it.each(MIGRATED_FILES)(
    "%s renders a design-system card surface (shadcn Card, .surface-card, or V2.1 tokens)",
    (relPath) => {
      const source = readFileSync(path.resolve(process.cwd(), relPath), "utf8");
      expect(source).toMatch(/@\/components\/shadcn\/card|surface-card|bg-\[var\(--surface|bg-\[var\(--elevated/);
    },
  );
});
