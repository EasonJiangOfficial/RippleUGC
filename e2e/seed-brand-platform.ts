/**
 * Seeds the brand-platform users that `e2e/helpers/auth.ts` has always assumed
 * exist.
 *
 * WHY THIS FILE HAD TO BE WRITTEN. `e2e/helpers/auth.ts` says these accounts
 * "are created by the brand-platform seed script". `git log -S
 * testbrand@rippleugc.com --all` returns only the two commits that added the
 * specs themselves: **that script has never existed in this repository**. So
 * every spec under `e2e/brand/**` and `e2e/creator/**` had been signing in as
 * a user that was in no database, timing out on `expectURL`, and reporting a
 * navigation timeout — a failure shape indistinguishable from a broken
 * selector. They had been red since April and were read as test rot.
 *
 * ⚠️ SCOPE, AND WHY IT IS DELIBERATELY NARROW.
 *
 * This seeds IDENTITIES and the membership graph between them — nothing else.
 * It does NOT invent pay cycles, payments, view snapshots, invite codes or
 * inspiration rows to satisfy individual assertions. The specs that need those
 * were measured against the live app and deleted rather than propped up; see
 * `e2e/brand/README.md`. Adding fixture rows here to turn a red assertion green
 * is how a seed script becomes a second, worse copy of the product.
 *
 * ⚠️ IT TOUCHES ONLY ITS OWN USERS. The suite's shared creator
 * (`e2e-test@example.com`, seeded by `global-setup.ts`) is not read or written
 * here. That isolation is the whole reason this can live in global setup at
 * all: `testbrand@rippleugc.com` and `*@testcreator.com` are disjoint rows, so
 * seeding them cannot change what any other spec sees. Anything that mutates
 * the SHARED user must be a scoped fixture instead — see
 * `e2e/helpers/connected-account.ts`.
 *
 * Idempotent: every write is an upsert keyed on a natural unique, so a repeat
 * run is a no-op rather than a slow accumulation of duplicates.
 */

import type { PrismaClient } from "@prisma/client";
import bcrypt from "bcryptjs";
import {
  BRAND_EMAIL,
  BRAND_PASSWORD,
  CREATOR_EMAILS,
  CREATOR_PASSWORD,
} from "./helpers/auth";

/** Name of the seeded brand campaign each creator is a member of. */
const BRAND_CAMPAIGN_NAME = "E2E Brand Program";

/** The brand's own campaign — the program row that carries the invite code. */
const PROGRAM_CAMPAIGN_NAME = "E2E Program (brand-owned)";

/**
 * `app/login/brand/page.tsx` signs in, re-reads the session and refuses
 * anything whose `role` is not `BRAND`; `app/login/page.tsx` mirrors it for
 * creators. So the role split below is not decoration — it is exactly what
 * `e2e/brand/login.spec.ts` exercises, and getting it wrong turns a real
 * security assertion into a false pass.
 */
export async function seedBrandPlatform(prisma: PrismaClient): Promise<void> {
  const brandHash = await bcrypt.hash(BRAND_PASSWORD, 12);
  const creatorHash = await bcrypt.hash(CREATOR_PASSWORD, 12);

  // `emailVerified: true` with the verification fields cleared is required, not
  // cosmetic: `verifyCredentials` rejects an unverified user outright
  // (lib/auth/credentials.ts), and a stale `verificationCode` sends the login
  // to the 6-digit step instead of the dashboard.
  const brand = await prisma.user.upsert({
    where: { email: BRAND_EMAIL },
    update: {
      passwordHash: brandHash,
      role: "BRAND",
      // The creator-side cards title themselves "Payment Info for <brandName>"
      // and "Set by <brandName>", so an unnamed brand renders those headers
      // half-empty and the specs that match on them fail for a cosmetic
      // reason.
      brandName: "Acme Corp",
      // Server-side half of dismissing the first-run tour; the localStorage
      // half lives in e2e/auth-brand.setup.ts, which explains why an
      // undismissed tour breaks every brand spec.
      onboardingCompleted: true,
      emailVerified: true,
      verificationCode: null,
      verificationExpiry: null,
    },
    create: {
      email: BRAND_EMAIL,
      name: "E2E Test Brand",
      brandName: "Acme Corp",
      onboardingCompleted: true,
      passwordHash: brandHash,
      role: "BRAND",
      plan: "PRO",
      emailVerified: true,
    },
  });

  // The brand's OWN campaign — the "program campaign". `/api/brand/campaigns`
  // derives `isProgramCampaign` as `campaign.userId === brandId`, and
  // `/brand/creators` reads its `inviteCode` to render the Invite Creators
  // card. Without it the brand signs in fine, the roster renders, and the
  // invite code shows a literal "—" with Copy and Regenerate both disabled.
  // That is a seeding gap, not a UI bug: a brand that has never created a
  // program genuinely has no code to share.
  const program = await prisma.campaign.findFirst({
    where: { userId: brand.id, brandId: brand.id },
    select: { id: true, inviteCode: true },
  });
  if (!program) {
    await prisma.campaign.create({
      data: {
        userId: brand.id,
        brandId: brand.id,
        name: PROGRAM_CAMPAIGN_NAME,
        color: "#0ea5e9",
        dailyVideos: 1,
        paymentPerVideo: 25,
        defaultHashtags: "#rippleugc #e2e",
        // `inviteCode` is `@unique`, so this fixed value also means a second
        // seeded brand would collide loudly instead of silently sharing one.
        inviteCode: "E2ESEED1",
      },
    });
  } else if (!program.inviteCode) {
    await prisma.campaign.update({
      where: { id: program.id },
      data: { inviteCode: "E2ESEED1" },
    });
  }

  for (const email of CREATOR_EMAILS) {
    const creator = await prisma.user.upsert({
      where: { email },
      update: {
        passwordHash: creatorHash,
        role: "CREATOR",
        emailVerified: true,
        verificationCode: null,
        verificationExpiry: null,
      },
      create: {
        email,
        name: email.split("@")[0],
        passwordHash: creatorHash,
        role: "CREATOR",
        // PRO for the same reason global-setup gives the shared creator PRO:
        // plan caps are not what these specs are testing, and a FREE creator
        // fails them for a reason unrelated to the assertion.
        plan: "PRO",
        emailVerified: true,
      },
    });

    // The roster is what makes the brand's creator pages non-empty. Without
    // it the brand signs in successfully and every page renders its empty
    // state, which is a pass-shaped failure.
    await prisma.brandMembership.upsert({
      where: { brandId_creatorId: { brandId: brand.id, creatorId: creator.id } },
      update: {},
      // No `status` — on this model `status` is a RELATION to a
      // MemberStatusDefinition the org configures, not a string enum. Leaving
      // it null is the "no status assigned yet" state, which is what a freshly
      // joined member has.
      create: { brandId: brand.id, creatorId: creator.id },
    });

    // One brand campaign per creator. Membership alone is NOT enough: every
    // creator-side spec reaches its subject through `/campaigns` and calls
    // `test.skip("No brand campaign visible ...")` when the list is empty, so
    // without this row those specs go green-by-skipping and assert nothing.
    // `brandId` is what makes it a BRAND campaign rather than a creator's own
    // (prisma/schema.prisma: "null for creator-only campaigns"), and it is the
    // brand-set `paymentPerVideo` / `defaultHashtags` that the read-only
    // specs assert are non-zero and present.
    // ⚠️ Keyed on (userId, brandId) and NOT on the name. The app renames a
    // brand campaign to the brand's own label ("Acme Corp"), so a name-keyed
    // lookup matched nothing on the second run and this seed minted a
    // duplicate campaign for every creator, every run — the exact leak
    // `e2e/helpers/campaign-fixture.ts` was written to stop.
    const existing = await prisma.campaign.findFirst({
      where: { userId: creator.id, brandId: brand.id },
      select: { id: true },
    });
    if (!existing) {
      await prisma.campaign.create({
        data: {
          userId: creator.id,
          brandId: brand.id,
          name: BRAND_CAMPAIGN_NAME,
          color: "#7c3aed",
          dailyVideos: 1,
          paymentPerVideo: 25,
          defaultHashtags: "#rippleugc #e2e",
        },
      });
    }
  }
}
