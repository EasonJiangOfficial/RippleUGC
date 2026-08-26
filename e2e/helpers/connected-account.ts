/**
 * A live `ConnectedAccount` for the SHARED suite creator, scoped to the specs
 * that actually need it and removed again afterwards.
 *
 * WHY IT IS A FIXTURE AND NOT A LINE IN `global-setup.ts`.
 *
 * `NAV_RULES["/finances"] = "accounts"`
 * (lib/creator/onboarding-roadmap-shared.ts) makes `app/finances/layout.tsx`
 * server-side redirect any creator whose "Connect your accounts" step is
 * incomplete, and that step completes on
 * `connectedAccount.count({ userId, disconnectedAt: null }) > 0`. So
 * `/finances` is unreachable for the seeded creator and its specs never see
 * the page they assert about.
 *
 * The obvious fix — seed one account in global setup — is the wrong one. That
 * row completes an onboarding STEP, and the roadmap is not a private detail of
 * `/finances`: `focusMode`, the sidebar's locked/greyed items, the dashboard's
 * "complete your roadmap" header and five other NAV_RULES routes all read the
 * same steps. Seeding it globally silently changes what EVERY other spec
 * renders, and the specs that would then break are the ones asserting the
 * LOCKED state — a fixture that makes nine tests pass by making the suite
 * describe a different user.
 *
 * So it is created around the specs that need it and deleted after. The delete
 * is not tidiness: the last fixture in this suite that outlived its own run
 * (`create campaign with valid name`, minting a UGC deal per run against a
 * plan cap of 3) made a DIFFERENT spec fail two runs later with no trace back
 * to the cause.
 *
 * ⚠️ Safe ONLY because `playwright.config.ts` sets `workers: 1` and
 * `fullyParallel: false`. Under parallel workers this window would be visible
 * to unrelated specs and the fixture would have to be a distinct user instead.
 */

import { TEST_USER_EMAIL } from "../helpers";
import { withPrisma } from "./db";

/** Marks the rows this fixture owns, so cleanup can never delete a real one. */
const FIXTURE_PLATFORM_USER_ID = "e2e-fixture-connected-account";

/**
 * Give the shared test creator one live connected account, unlocking the
 * "accounts" onboarding step. Call from `test.beforeAll`.
 */
export async function connectAccountForTestUser(): Promise<void> {
  await withPrisma(async (prisma) => {
    const user = await prisma.user.findUnique({ where: { email: TEST_USER_EMAIL } });
    if (!user) throw new Error(`ConnectedAccount fixture: ${TEST_USER_EMAIL} is not seeded`);

    await prisma.connectedAccount.upsert({
      where: {
        userId_platform_platformUserId: {
          userId: user.id,
          platform: "INSTAGRAM",
          platformUserId: FIXTURE_PLATFORM_USER_ID,
        },
      },
      // `disconnectedAt: null` on update matters: a previous run that was
      // killed between create and cleanup can leave the row behind, and a
      // disconnected one does NOT satisfy the step.
      update: { disconnectedAt: null },
      create: {
        userId: user.id,
        platform: "INSTAGRAM",
        platformUserId: FIXTURE_PLATFORM_USER_ID,
        // Explicit, even though the schema default META_DIRECT happens to be
        // correct for INSTAGRAM. Leaning on that default is how a FACEBOOK or
        // TIKTOK fixture becomes a permanently-unusable row — META_DIRECT
        // serves INSTAGRAM only, so every publish and sync throws
        // PROVIDER_PLATFORM_MISMATCH. Guarded by
        // lib/accounts/__tests__/no-unusable-live-accounts-guard.test.ts.
        provider: "META_DIRECT",
        username: "e2e_fixture_account",
        // Never a real credential. Nothing in these specs calls a platform
        // API; the row exists only to be counted.
        accessToken: "e2e-fixture-not-a-real-token",
      },
    });
  });
}

/**
 * Remove the fixture account. Call from `test.afterAll`, so the next spec file
 * sees the same locked creator every other spec does.
 */
export async function disconnectAccountForTestUser(): Promise<void> {
  await withPrisma(async (prisma) => {
    // Deleting by the fixture's own marker, never "all accounts for this
    // user" — a broad delete here would be a fixture that cleans up rows it
    // did not create.
    await prisma.connectedAccount.deleteMany({
      where: { platformUserId: FIXTURE_PLATFORM_USER_ID },
    });
  });
}
