"use client";

import { useId } from "react";
import { Checkbox } from "@/components/shadcn/checkbox";
import { Input } from "@/components/shadcn/input";
import { tikTokSoundUrlSchema } from "@/lib/swello/tiktok-sound-settings";
import { formatHandle } from "@/lib/platform-display";

export interface SwelloTikTokSettingsProps {
  accountId: string;
  username: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
  disabled?: boolean;
  /** Optional sound input shared by manual and Drive posting settings. */
  soundUrl?: string;
  onSoundUrlChange?: (value: string) => void;
}

export function SwelloTikTokSettings({ accountId, username, checked, onChange, disabled = false, soundUrl = "", onSoundUrlChange }: SwelloTikTokSettingsProps) {
  const id = useId();
  const invalidSound = soundUrl !== "" && !tikTokSoundUrlSchema.safeParse(soundUrl).success;
  return (
    <section className="rounded-xl border border-themed p-4 space-y-3" data-account-id={accountId} aria-labelledby={`${id}-account`}>
      <div>
        <p id={`${id}-account`} className="text-sm font-medium text-themed break-words">{formatHandle(username)}</p>
        <p className="text-xs text-themed-muted">TikTok · Swello</p>
      </div>
      <div className="flex items-start gap-3">
        <Checkbox id={id} checked={checked} disabled={disabled} onCheckedChange={value => onChange(value === true)} aria-describedby={`${id}-description`} className="mt-0.5" />
        <div className="min-w-0 space-y-1">
          <label htmlFor={id} className="block text-sm font-medium text-themed cursor-pointer">Use this account’s posting defaults</label>
          <p id={`${id}-description`} className="text-xs leading-relaxed text-themed-muted">Posts are public. Swello uses the account’s comment, duet and stitch settings.</p>
        </div>
      </div>
      {onSoundUrlChange && <div className="space-y-1">
        <label htmlFor={`${id}-sound`} className="block text-sm font-medium text-themed">TikTok music link (optional)</label>
        <Input id={`${id}-sound`} value={soundUrl} onChange={event => onSoundUrlChange(event.target.value)} disabled={disabled || !checked} maxLength={2048} aria-invalid={invalidSound} aria-describedby={`${id}-sound-help${invalidSound ? ` ${id}-sound-error` : ""}`} />
        <p id={`${id}-sound-help`} className="text-xs leading-relaxed text-themed-muted">Swello uses this sound where its device can apply it, starting at 0:00. Sound application isn’t guaranteed.</p>
        {invalidSound && <p id={`${id}-sound-error`} role="alert" className="text-xs text-[var(--color-danger)]">Use a canonical HTTPS TikTok music link, or leave this empty.</p>}
      </div>}
    </section>
  );
}
