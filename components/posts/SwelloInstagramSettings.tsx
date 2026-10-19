"use client";

import { useId } from "react";
import { Switch } from "@/components/shadcn/switch";
import { formatHandle } from "@/lib/platform-display";
import { boostedUnavailableCopy, type SwelloLinkState } from "@/lib/swello/unavailable-copy";

export const TRIAL_REEL_LABEL = "Post as a trial reel";
/** Never "Post as a Trial Reel": that name belongs to the native control, which
 * must never show on Boosted posting (tests assert it is absent). */
export const TRIAL_REEL_ARIA_LABEL = "Boosted trial reel";
export const TRIAL_REEL_HELP = "Shown to non-followers first and kept off your profile grid. Up to 10 a day per account.";
export const TRIAL_REEL_FACEBOOK_HELP = "Also shared to your linked Facebook page.";

export function SwelloInstagramSettings({ accountId, username, value, onChange, available, facebookAvailable, disabled = false, linkState, defaultFacebook = false, trialReelAvailable = false, trialReel = false, onTrialReelChange, readOnly = false }: {
  accountId: string; username: string; value: boolean | null;
  onChange: (value: boolean | null) => void; available: boolean; facebookAvailable: boolean; disabled?: boolean; linkState?: SwelloLinkState | null;
  /** The UGC deal's Facebook setting. null (no choice of its own) follows it while the Page is linked. */
  defaultFacebook?: boolean;
  /** Swello says this account may post a trial reel (trial_reel_eligible). */
  trialReelAvailable?: boolean;
  trialReel?: boolean;
  onTrialReelChange?: (value: boolean) => void;
  /** The post is with Boosted posting: its settings are frozen (D10, 409
   *  POST_TRANSPORT_OWNED). Every switch shows the saved state only. */
  readOnly?: boolean;
}) {
  const id = useId();
  // A standard Reel by default; a trial reel only where Swello offers it.
  // null means "follow the UGC deal". An OFF the creator chooses is ALWAYS
  // stored as false, so a later relink or deal-ON can never re-enable it. An
  // ON goes back to null only when the deal itself is ON. No self-seed: an
  // untouched control must never write an explicit false.
  const checked = typeof value === "boolean" ? value : defaultFacebook && facebookAvailable;
  // Trial reel lost its eligibility while ON: still shown, so it can be turned
  // OFF (callers refuse to save true), never back on. Same rule as Facebook.
  const showTrialReel = available && (trialReelAvailable || trialReel);
  // Facebook lost its capability while ON: the switch stays unlockable so the
  // creator can turn it OFF (callers refuse to save true), never back on.
  return <section className="rounded-xl border border-themed p-4 space-y-3" data-account-id={accountId} aria-labelledby={`${id}-account`}>
    <div><p id={`${id}-account`} className="text-sm font-medium text-themed break-words">{formatHandle(username)}</p><p className="text-xs text-themed-muted">Instagram · Boosted posting</p></div>
    {available && <div className="flex items-center justify-between gap-3"><label htmlFor={`${id}-facebook`} className="text-sm font-medium text-themed cursor-pointer">Also post to Facebook</label><Switch id={`${id}-facebook`} checked={checked} disabled={disabled || readOnly || !available || (!facebookAvailable && !checked)} onCheckedChange={next => onChange(next ? (defaultFacebook ? null : true) : false)} className="shrink-0" /></div>}
    {!available ? <p role="alert" className="text-xs leading-relaxed text-themed-muted">{boostedUnavailableCopy(linkState)}</p> : !facebookAvailable ? <p role={value ? "alert" : undefined} className="text-xs leading-relaxed text-themed-muted">Facebook crossposting is unavailable for this account.{value !== null && " Your saved choice has not changed."}</p> : <p data-testid="swello-instagram-facebook-source" className="text-xs leading-relaxed text-themed-muted">{value === null ? "Uses the UGC deal setting." : "This post only."}</p>}
    {showTrialReel && <div className="space-y-1 border-t border-themed pt-3" data-testid="swello-trial-reel">
      <div className="flex items-center justify-between gap-3">
        <label htmlFor={`${id}-trial`} className="text-sm font-medium text-themed cursor-pointer">{TRIAL_REEL_LABEL}</label>
        <Switch id={`${id}-trial`} aria-label={TRIAL_REEL_ARIA_LABEL} checked={trialReel} disabled={disabled || readOnly || (!trialReelAvailable && !trialReel)} onCheckedChange={next => onTrialReelChange?.(next)} className="shrink-0" />
      </div>
      <p className="text-xs leading-relaxed text-themed-muted">{TRIAL_REEL_HELP}{trialReel && checked ? ` ${TRIAL_REEL_FACEBOOK_HELP}` : ""}</p>
      {!readOnly && trialReel && !trialReelAvailable && <p role="alert" className="text-xs leading-relaxed text-themed-muted">Instagram hasn&apos;t turned on trial reels for this account. Turn this off to post a standard Reel.</p>}
    </div>}
    {readOnly && available && <p data-testid="swello-instagram-read-only" className="text-xs leading-relaxed text-themed-muted">Sent to Boosted posting, so these settings can&apos;t change now.</p>}
  </section>;
}
