/**
 * lib/plan/boosted-slot-picker.ts — THE ONE-TIME "YOU HAVE FREE BOOSTED SLOTS"
 * OFFER.
 *
 * ═══ THE OWNER'S REQUEST ════════════════════════════════════════════════════
 * Owner, verbatim: "for legacy users if they have multiple campaigns set them
 * to normal by defualt and then after they upgrade they should see a screen
 * telling them how many included boosted cmapaigns they have access to then a
 * campaign selector of which ones to make boosted, same with the legacy users
 * who get access to 1 for free when they get put on trial and also new people
 * on trial."
 *
 * Three trigger cases, one predicate: `boostedCampaignEntitlement(plan, 0,
 * creditMetered)` (lib/plan/boosted-campaigns.ts) already answers "how many
 * INCLUDED boosted slots does this account have right now", correctly capped
 * to {@link import("./boosted-campaigns").TRIAL_BOOSTED_CAMPAIGN_CAP} for a
 * trial. A legacy upgrade, a legacy trial grant, and a brand-new trial signup
 * are three different EVENTS that all resolve to the SAME fact afterward: this
 * account now has N > 0 included slots it did not have before (or has always
 * had 0). There is no need to hook three separate code paths (the Stripe
 * webhook, the trial-start route, a future migration script) individually —
 * this is offered lazily, the next time {@link offerBoostedSlotPickerIfNewlyEntitled}
 * runs, which `getPlanStatus` (lib/plan.ts) calls on every `/api/user/plan`
 * read, i.e. within one page load of whichever trigger fired.
 *
 * ═══ "NORMAL BY DEFAULT" NEEDS NO CODE HERE ════════════════════════════════
 * The owner's "set them to normal by default" is already true with ZERO
 * migration: `Campaign.fulfilment` defaults to `NORMAL` and its migration
 * (`20260809120000_campaign_fulfilment_type`) writes NO rows — every existing
 * campaign reads NORMAL the moment the column is applied, with no backfill and
 * no downgrade-the-extras pass. There is nothing to write here; this module
 * only offers the PICKER, never flips a campaign on its own.
 *
 * ═══ NO SCHEMA CHANGE FOR THE ONE-TIME MARKER ══════════════════════════════
 * "Answered" needs a durable, per-(user, entitlement-level) marker so the
 * offer does not repeat every session. `Notification.dedupeKey` (already
 * `String? @unique` — see `lib/plan/boosted-campaign-billing.ts`'s
 * `boostedCampaignChargeKey` for the identical idiom) is reused rather than a
 * new column or table: {@link boostedSlotPickerDedupeKey} keys on
 * `(userId, entitledCount)`, so
 *   · the SAME entitlement level is offered AT MOST ONCE, ever — a second call
 *     hits the ledger-style unique-constraint dedupe in
 *     `createInAppNotification` and no-ops, exactly like a replayed credit
 *     charge;
 *   · a LATER entitlement increase (PRO's 1 → MAX's 3) is a DIFFERENT key, so
 *     it is offered again — the marker tracks "have they been told about THIS
 *     count", not "have they ever seen any picker".
 *
 * The marker is written the moment the OFFER is made, not when the creator
 * ANSWERS it. That is deliberate: the picker PAGE
 * (app/campaigns/boosted-picker/page.tsx) stays reachable at any time by
 * direct navigation regardless of this marker — "answered" is not a gate on
 * the page, only on whether the ONE-TIME NUDGE (this notification) repeats.
 * Skipping is therefore truly free: nothing is written, nothing is blocked,
 * and the creator can return to the page whenever they like; what this module
 * guarantees is only that they are not nagged with a second notification for
 * a count they were already told about.
 *
 * PURE-ish: the offer function does one Prisma-backed write
 * (`createNotification`) and NEVER throws — a notification hiccup must not
 * break `getPlanStatus`, which every page load depends on.
 */
import type { Plan as PrismaPlan } from "@prisma/client";

import { createNotification } from "@/lib/notification-service";
import {
  boostedCampaignEntitlement,
  isUnlimitedIncluded,
} from "@/lib/plan/boosted-campaigns";

/** `Notification.type` for the one-time offer. A plain string, matching every
 *  other ad-hoc notification type in this repo (the column is a String). */
export const BOOSTED_SLOT_PICKER_NOTIFICATION_TYPE = "BOOSTED_SLOT_PICKER_AVAILABLE";

/** Where the notification's `linkUrl` sends the creator. */
export const BOOSTED_SLOT_PICKER_PATH = "/campaigns/boosted-picker";

/**
 * The one-time-per-entitlement-level marker. Exported so the offer function
 * and its tests read the SAME key rather than two independently-typed
 * template strings drifting apart.
 */
export function boostedSlotPickerDedupeKey(userId: string, entitledCount: number): string {
  return `boosted-slot-picker:${userId}:${entitledCount}`;
}

function pluralCampaigns(n: number): string {
  return n === 1 ? "campaign" : "campaigns";
}

/**
 * ⛳ OFFER THE PICKER IF THIS ACCOUNT HAS A BOOSTED-SLOT ENTITLEMENT IT HAS
 * NOT BEEN TOLD ABOUT YET.
 *
 * Called from `getPlanStatus` on every plan-status read (see that module).
 * `plan` MUST be the caller's already-resolved EFFECTIVE plan (never
 * `user.plan` directly) and `creditMetered` MUST be
 * `isCreditMeteredUser(user)` — the same two inputs `boostedCampaignEntitlement`
 * already requires, so a lapsed trial or a raw stored MAX can never manufacture
 * an offer for slots the account is not actually entitled to.
 *
 * Never throws. A failure here is logged and swallowed — the same contract
 * `healMisarchivedJoinedCampaigns` (lib/campaign-archive.ts) uses for its own
 * best-effort self-heal inside the identical hot path.
 */
export async function offerBoostedSlotPickerIfNewlyEntitled(
  userId: string,
  plan: PrismaPlan,
  creditMetered: boolean,
): Promise<void> {
  try {
    const entitledCount = boostedCampaignEntitlement(plan, 0, creditMetered);
    // Zero-entitlement accounts (LITE, FREE, ADMIN, or a plan that cannot
    // reach the premium rail at all) are never offered anything — there is
    // nothing free to choose.
    if (entitledCount <= 0) return;
    const unlimited = isUnlimitedIncluded(entitledCount);

    await createNotification({
      userId,
      type: BOOSTED_SLOT_PICKER_NOTIFICATION_TYPE,
      // ⛔ NEVER `${Infinity}` in copy. MAX's INCLUSION became a plain 3 on
      // 2026-08-31, so the `unlimited` branch is ADMIN-shaped only now — but
      // the record still allows an unlimited inclusion and a template literal
      // would print the word "Infinity" in a notification title.
      title: unlimited
        ? "Unlimited free boosted campaigns included"
        : `${entitledCount} free boosted ${pluralCampaigns(entitledCount)} included`,
      body:
        (unlimited
          ? "Your plan includes unlimited boosted campaigns at no extra cost. "
          : `Your plan includes ${entitledCount} boosted ${pluralCampaigns(entitledCount)} at no ` +
            `extra cost. `) +
        `Choose which of your campaigns get them — you can skip this and ` +
        `decide later from any campaign's page.`,
      linkUrl: BOOSTED_SLOT_PICKER_PATH,
      // `Infinity` stringifies to a stable "Infinity" here, which is a fine
      // dedupe token (one offer per entitlement LEVEL) — but spell it, so a
      // future reader does not think a number is guaranteed.
      dedupeKey: boostedSlotPickerDedupeKey(userId, entitledCount),
      // A real, actionable email for this would be a second design decision
      // (frequency, unsubscribe) the owner did not ask for — the in-app
      // notification (and the picker page itself) are the whole feature.
      skipEmail: true,
    });
  } catch (err) {
    console.error("[boosted-slot-picker] offer failed (non-fatal):", err);
  }
}
