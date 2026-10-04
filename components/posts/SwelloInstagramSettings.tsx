"use client";

import { useEffect, useId } from "react";
import { Checkbox } from "@/components/shadcn/checkbox";
import { formatHandle } from "@/lib/platform-display";
import { boostedUnavailableCopy, type SwelloLinkState } from "@/lib/swello/unavailable-copy";

export function SwelloInstagramSettings({ accountId, username, value, onChange, available, facebookAvailable, disabled = false, linkState, defaultFacebook = false }: {
  accountId: string; username: string; value: boolean | null;
  onChange: (value: boolean | null) => void; available: boolean; facebookAvailable: boolean; disabled?: boolean; linkState?: SwelloLinkState | null;
  /** The account's saved Facebook default; applied only when it is still available. */
  defaultFacebook?: boolean;
}) {
  const id = useId();
  // Owner, 2026-10-04: "for boosted posting do they see an option to do
  // standard instagram reel ... that should be the default option and it
  // shouldnt even be a displayed option, boosted cant do trial reels". Boosted
  // posting is ALWAYS a standard Reel, so there is no box to tick: an
  // available account with no choice yet becomes a standard Reel, with Facebook
  // only when the account's saved default asks for it and it is available.
  useEffect(() => {
    if (available && !disabled && value === null) onChange(defaultFacebook && facebookAvailable);
  }, [available, disabled, value, onChange, defaultFacebook, facebookAvailable]);
  // Facebook lost its capability while ON: the box stays unlockable so the
  // creator can turn it OFF (callers refuse to save true), never back on.
  return <section className="rounded-xl border border-themed p-4 space-y-3" data-account-id={accountId} aria-labelledby={`${id}-account`}>
    <div><p id={`${id}-account`} className="text-sm font-medium text-themed break-words">{formatHandle(username)}</p><p className="text-xs text-themed-muted">Instagram · Boosted posting</p></div>
    {available && value !== null && <div className="flex items-start gap-3"><Checkbox id={`${id}-facebook`} checked={value} disabled={disabled || !available || (!facebookAvailable && !value)} onCheckedChange={checked => onChange(checked === true)} className="mt-0.5" /><label htmlFor={`${id}-facebook`} className="text-sm font-medium text-themed cursor-pointer">Also post to Facebook</label></div>}
    {!available ? <p role="alert" className="text-xs leading-relaxed text-themed-muted">{boostedUnavailableCopy(linkState)}</p> : !facebookAvailable && value !== null ? <p role={value ? "alert" : undefined} className="text-xs leading-relaxed text-themed-muted">Facebook crossposting is unavailable for this account. Your saved choice has not changed.</p> : null}
  </section>;
}
