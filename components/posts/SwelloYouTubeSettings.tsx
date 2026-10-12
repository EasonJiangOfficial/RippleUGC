"use client";

import { useId } from "react";
import { Checkbox } from "@/components/shadcn/checkbox";
import { Input } from "@/components/shadcn/input";
import { formatHandle } from "@/lib/platform-display";

export function SwelloYouTubeSettings({ accountId, username, title, checked, onTitleChange, onChange, disabled = false }: {
  accountId: string; username: string; title: string; checked: boolean;
  onTitleChange: (title: string) => void; onChange: (checked: boolean) => void; disabled?: boolean;
}) {
  const id = useId();
  return <section className="rounded-xl border border-themed p-4 space-y-3" data-account-id={accountId} aria-labelledby={`${id}-account`}>
    <div><p id={`${id}-account`} className="text-sm font-medium text-themed break-words">{formatHandle(username)}</p><p className="text-xs text-themed-muted">YouTube · Boosted posting</p></div>
    <div className="space-y-1"><label htmlFor={`${id}-title`} className="block text-sm font-medium text-themed">Title</label><Input id={`${id}-title`} value={title} onChange={event => onTitleChange(event.target.value)} disabled={disabled} maxLength={100} aria-invalid={title.trim().length > 100} aria-describedby={`${id}-title-help`} /><p id={`${id}-title-help`} className="text-xs leading-relaxed text-themed-muted">Uses your caption. Type to change it.</p></div>
    <div className="flex items-start gap-3"><Checkbox id={id} checked={checked} disabled={disabled} onCheckedChange={value => onChange(value === true)} aria-describedby={`${id}-description`} className="mt-0.5" /><div className="min-w-0 space-y-1"><label htmlFor={id} className="block text-sm font-medium text-themed cursor-pointer">Not made for kids</label><p id={`${id}-description`} className="text-xs leading-relaxed text-themed-muted">The video will be public. Category uses the account default.</p></div></div>
  </section>;
}
