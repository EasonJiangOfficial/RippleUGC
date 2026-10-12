"use client";

import { useId } from "react";
import { Switch } from "@/components/shadcn/switch";
import { formatHandle } from "@/lib/platform-display";
import { boostedUnavailableCopy, type SwelloLinkState } from "@/lib/swello/unavailable-copy";

export function SwelloInstagramSettings({ accountId, username, value, onChange, available, facebookAvailable, disabled = false, linkState, defaultFacebook = false }: {
  accountId: string; username: string; value: boolean | null;
  onChange: (value: boolean | null) => void; available: boolean; facebookAvailable: boolean; disabled?: boolean; linkState?: SwelloLinkState | null;
  /** The UGC deal's Facebook setting. null (no choice of its own) follows it while the Page is linked. */
  defaultFacebook?: boolean;
}) {
  const id = useId();
  // Boosted posting is ALWAYS a standard Reel, so Facebook is the only control.
  // null means "follow the UGC deal". An OFF the creator chooses is ALWAYS
  // stored as false, so a later relink or deal-ON can never re-enable it. An
  // ON goes back to null only when the deal itself is ON. No self-seed: an
  // untouched control must never write an explicit false.
  const checked = typeof value === "boolean" ? value : defaultFacebook && facebookAvailable;
  // Facebook lost its capability while ON: the switch stays unlockable so the
  // creator can turn it OFF (callers refuse to save true), never back on.
  return <section className="rounded-xl border border-themed p-4 space-y-3" data-account-id={accountId} aria-labelledby={`${id}-account`}>
    <div><p id={`${id}-account`} className="text-sm font-medium text-themed break-words">{formatHandle(username)}</p><p className="text-xs text-themed-muted">Instagram · Boosted posting</p></div>
    {available && <div className="flex items-center justify-between gap-3"><label htmlFor={`${id}-facebook`} className="text-sm font-medium text-themed cursor-pointer">Also post to Facebook</label><Switch id={`${id}-facebook`} checked={checked} disabled={disabled || !available || (!facebookAvailable && !checked)} onCheckedChange={next => onChange(next ? (defaultFacebook ? null : true) : false)} className="shrink-0" /></div>}
    {!available ? <p role="alert" className="text-xs leading-relaxed text-themed-muted">{boostedUnavailableCopy(linkState)}</p> : !facebookAvailable ? <p role={value ? "alert" : undefined} className="text-xs leading-relaxed text-themed-muted">Facebook crossposting is unavailable for this account.{value !== null && " Your saved choice has not changed."}</p> : <p data-testid="swello-instagram-facebook-source" className="text-xs leading-relaxed text-themed-muted">{value === null ? "Uses the UGC deal setting." : "This post only."}</p>}
  </section>;
}
