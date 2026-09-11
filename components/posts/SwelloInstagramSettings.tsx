"use client";

import { useId } from "react";
import { Checkbox } from "@/components/shadcn/checkbox";
import { formatHandle } from "@/lib/platform-display";

export function SwelloInstagramSettings({ accountId, username, value, onChange, available, facebookAvailable, disabled = false }: {
  accountId: string; username: string; value: boolean | null;
  onChange: (value: boolean | null) => void; available: boolean; facebookAvailable: boolean; disabled?: boolean;
}) {
  const id = useId();
  return <section className="rounded-xl border border-themed p-4 space-y-3" data-account-id={accountId} aria-labelledby={`${id}-account`}>
    <div><p id={`${id}-account`} className="text-sm font-medium text-themed break-words">{formatHandle(username)}</p><p className="text-xs text-themed-muted">Instagram · Swello</p></div>
    <div className="flex items-start gap-3"><Checkbox id={id} checked={value !== null} disabled={disabled || !available} onCheckedChange={checked => onChange(checked === true ? false : null)} aria-describedby={`${id}-description`} className="mt-0.5" /><div className="min-w-0 space-y-1"><label htmlFor={id} className="block text-sm font-medium text-themed cursor-pointer">Use Swello for a standard Instagram Reel</label><p id={`${id}-description`} className="text-xs leading-relaxed text-themed-muted">Swello does not support Trial Reels. Your native Trial Reel preferences are kept.</p></div></div>
    {value !== null && <div className="flex items-start gap-3"><Checkbox id={`${id}-facebook`} checked={value} disabled={disabled || !available || !facebookAvailable} onCheckedChange={checked => onChange(checked === true)} className="mt-0.5" /><label htmlFor={`${id}-facebook`} className="text-sm font-medium text-themed cursor-pointer">Also post to Facebook</label></div>}
    {!available ? <p role="alert" className="text-xs leading-relaxed text-themed-muted">Swello Instagram settings are unavailable for this account. Refresh or choose an eligible account.</p> : !facebookAvailable && value !== null ? <p role={value ? "alert" : undefined} className="text-xs leading-relaxed text-themed-muted">Facebook crossposting is unavailable for this account. Your saved choice has not changed.</p> : null}
  </section>;
}
