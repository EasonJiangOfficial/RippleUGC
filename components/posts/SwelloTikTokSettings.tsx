"use client";

import { useId } from "react";
import { Checkbox } from "@/components/shadcn/checkbox";
import { formatHandle } from "@/lib/platform-display";

export interface SwelloTikTokSettingsProps {
  accountId: string;
  username: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
  disabled?: boolean;
}

export function SwelloTikTokSettings({ accountId, username, checked, onChange, disabled = false }: SwelloTikTokSettingsProps) {
  const id = useId();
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
    </section>
  );
}
