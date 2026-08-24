/**
 * A throwaway campaign for the shared test creator, created in the database
 * and deleted again.
 *
 * ⚠️ THIS REPLACES DRIVING THE CREATE FLOW THROUGH THE UI, AND THAT IS THE
 * POINT — TWICE OVER.
 *
 * 1. The flow it replaced no longer exists. `campaign-settings.spec.ts` used to
 *    open the "New UGC Deal" modal and fill `getByPlaceholder('Campaign name')`.
 *    That modal now opens on a "Join a UGC deal" tab, and its "Create your own"
 *    tab is a blurb with a "Start setup" button that routes to the
 *    `/campaigns/new` multi-screen wizard
 *    (components/campaigns/CampaignsPageContent.tsx). There is no name field in
 *    the modal any more, so the helper timed out on a placeholder that is gone
 *    — and the six specs downstream never reached the settings page they exist
 *    to test.
 *
 * 2. Creating one through the UI leaked. The old `beforeEach` minted a NEW UGC
 *    deal on every test and never removed it, against a plan cap of 3. Two runs
 *    later an unrelated spec failed on the cap with nothing pointing back here.
 *    A fixture that cannot clean up after itself is a time bomb with a delay
 *    long enough to hide the fuse.
 *
 * Creating the row directly is not a shortcut around test coverage: these specs
 * assert about the campaign SETTINGS page, and campaign creation has its own
 * spec (`e2e/campaigns.spec.ts`). Going through a five-screen wizard to reach
 * an unrelated page is coupling, not coverage.
 */

import { withPrisma } from "./db";
import { TEST_USER_EMAIL } from "../helpers";

/**
 * Name prefix marking rows this fixture owns. Cleanup keys on it, so a crashed
 * run's leftovers are swept by the next one instead of accumulating against
 * the plan cap.
 */
const FIXTURE_NAME_PREFIX = "E2E Fixture Campaign";

/**
 * Create a campaign for the shared test creator and return its id. Call from
 * `test.beforeAll` and pair with {@link deleteFixtureCampaigns}.
 */
export async function createFixtureCampaign(): Promise<string> {
  return withPrisma(async (prisma) => {
    const user = await prisma.user.findUnique({ where: { email: TEST_USER_EMAIL } });
    if (!user) throw new Error(`Campaign fixture: ${TEST_USER_EMAIL} is not seeded`);

    // Sweep first. A run killed between create and cleanup leaves a row that
    // still counts toward the plan cap; without this the cap is reached after
    // a couple of interrupted runs and the failure surfaces somewhere else.
    await prisma.campaign.deleteMany({
      where: { userId: user.id, name: { startsWith: FIXTURE_NAME_PREFIX } },
    });

    const campaign = await prisma.campaign.create({
      data: {
        userId: user.id,
        name: `${FIXTURE_NAME_PREFIX} ${Date.now()}`,
        color: "#2563eb",
        // `dailyVideos: 1` is load-bearing, not filler: the specs assert the
        // page reads "1 video per day" before editing, and then that it reads
        // "5 videos per day" after. Seeding a different number makes the first
        // assertion fail for a reason that has nothing to do with the feature.
        dailyVideos: 1,
        paymentPerVideo: 25,
      },
    });
    return campaign.id;
  });
}

/** Remove every campaign this fixture owns. Call from `test.afterAll`. */
export async function deleteFixtureCampaigns(): Promise<void> {
  await withPrisma(async (prisma) => {
    // Scoped to the fixture's own name prefix, never "all campaigns for this
    // user" — global-setup seeds "E2E Test Campaign" and the suite depends on
    // it surviving.
    await prisma.campaign.deleteMany({
      where: { name: { startsWith: FIXTURE_NAME_PREFIX } },
    });
  });
}
