"use client";

import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/shadcn/select";

/**
 * MemberStatusPicker — the shared status pill + dropdown rendered on BOTH
 * member rosters (community creator cards + the brand creators leaderboard).
 *
 * - Current status renders as a colored pill (dot + label, dot color from the
 *   org-defined "#RRGGBB").
 * - The dropdown (house <select> style) lists the org's definitions plus
 *   "No status"; changing it delegates to `onChange` (the page owns the PATCH
 *   /api/org/members/[creatorId]/status call + optimistic update).
 * - readOnly (view-as): pill only — no dropdown (mutations are middleware-
 *   blocked under impersonation anyway).
 * - Empty state (org has no definitions yet): a single "Set up statuses…"
 *   link to the settings page instead of a dead dropdown.
 */
import Link from "next/link";

export interface MemberStatusOption {
  id: string;
  label: string;
  color: string;
}

interface MemberStatusPickerProps {
  /** The member's current status, or null. */
  status: MemberStatusOption | null;
  /** The org's status definitions (sortOrder asc). */
  options: MemberStatusOption[];
  /** Fired with the new statusId (or null for "No status"). */
  onChange: (statusId: string | null) => void;
  /** Pill-only (no dropdown). Used under read-only "View as". */
  readOnly?: boolean;
  /** Disable the dropdown while a change is in flight. */
  disabled?: boolean;
  /** Where "Set up statuses…" points (the unified settings page). */
  settingsHref?: string;
  /** Accessible name for the dropdown, e.g. `Set status for Alice`. */
  ariaLabel: string;
}

/** The colored pill for the current status (dot + label). */
export function MemberStatusPill({ status }: { status: MemberStatusOption }) {
  return (
    <span
      className="inline-flex max-w-[10rem] items-center gap-1.5 rounded-full surface-secondary px-2 py-0.5 text-xs text-themed"
      title={status.label}
    >
      <span
        aria-hidden
        className="h-2 w-2 shrink-0 rounded-full"
        style={{ backgroundColor: status.color }}
      />
      <span className="truncate">{status.label}</span>
    </span>
  );
}

export function MemberStatusPicker({
  status,
  options,
  onChange,
  readOnly = false,
  disabled = false,
  settingsHref = "/settings",
  ariaLabel,
}: MemberStatusPickerProps) {
  if (readOnly) {
    // View-as: show what's set, never a control. Nothing set → nothing shown.
    return status ? <MemberStatusPill status={status} /> : null;
  }

  if (options.length === 0) {
    // No definitions yet — point the leader/manager at settings instead of
    // rendering an empty dropdown. (A stale assignment with zero definitions
    // can't exist: deleting a definition SetNulls its assignments.)
    return (
      <Link
        href={settingsHref}
        onClick={(e) => e.stopPropagation()}
        className="inline-flex w-fit items-center text-xs font-medium text-[var(--link)] transition hover:underline"
      >
        Set up statuses…
      </Link>
    );
  }

  return (
    <span className="inline-flex items-center gap-1.5">
      {status && <MemberStatusPill status={status} />}
      <Select value={(status?.id ) || "__empty__"} onValueChange={(v) => onChange(v === "__empty__" ? null : v)} disabled={disabled}>
        <SelectTrigger className="glass-input rounded-lg py-1 pl-2 pr-6 text-xs text-themed" aria-label={ariaLabel} onClick={(e) => e.stopPropagation()}>
          <SelectValue />
        </SelectTrigger>
        <SelectContent>

        <SelectItem value="__empty__">No status</SelectItem>
        {options.map((o) => (
          <SelectItem key={o.id} value={o.id}>
            {o.label}
          </SelectItem>
        ))}
              </SelectContent>
      </Select>
    </span>
  );
}
