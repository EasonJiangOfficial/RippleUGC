"use client";

/**
 * The account-list sentences every compose surface shares.
 *
 * ⛔ BOOSTED POSTING HAS ENDED (owner 2026-10-21: "turn off boosted posting
 * across the board for everyone"). The Boosted / Normal rail control, its
 * warm-up note and the paused-deal notice lived here and are gone; every UGC
 * deal posts the normal way, so only the normal-rail sentences remain.
 */
import type { PostRail } from "@/lib/credits/premium-post-cost";

/** What happened to the picks when the account list was re-pointed. */
export function railSwitchNotice(): string {
  return "Normal posting uses your own connected accounts, so your picks moved to those.";
}

/** The deal holds none of the creator's own accounts. Connecting one is the fix. */
export function emptyRailNotice(): string {
  return "No accounts of your own on this UGC deal yet. Non-phone posting needs your connected account, so connect one.";
}

/**
 * ⛳ NOTHING IS SELECTED AND SCHEDULE WAS PRESSED. Owner, 2026-08-31, verbatim:
 * *"if the user is posting with Boosted, don't allow them to schedule a post
 * unless they select the social media accounts. If they hit the schedule button
 * without selecting any social media accounts, it should tell them to select
 * some"*.
 *
 * ⚠️ THE REFUSAL ALREADY EXISTED AND IS ALREADY SERVER-SIDE — `createSchema`
 * in app/api/posts/route.ts declares
 * `accountIds: z.array(z.string()).min(1, "Select at least one account")`, so a
 * zero-target post has been a 400 on BOTH rails since long before this. What
 * was missing was not the rule, it was the ADVICE: "select at least one
 * account" is impossible instruction on a boosted deal that holds no partner
 * handles, because there is nothing on screen to select and only the Ripple
 * team can add one. This is the sentence, chosen by which of those two
 * situations the person is actually in.
 *
 * It reuses {@link emptyRailNotice} verbatim for the empty case rather than
 * writing a second explanation of the same fact, so the toast and the empty
 * list under it cannot end up telling the person two different things.
 */
export function noAccountsSelectedNotice({
  rail,
  railEmpty,
}: {
  /** The rail on screen, or null where the deal offers no choice. */
  readonly rail: PostRail | null;
  /** Are there zero accounts to pick from on that rail? */
  readonly railEmpty: boolean;
}): string {
  if (railEmpty && rail) return emptyRailNotice();
  return "Select at least one account to schedule this post.";
}
