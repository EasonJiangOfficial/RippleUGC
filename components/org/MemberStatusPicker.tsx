"use client";

/**
 * MemberStatusPicker — the shared status pill + dropdown rendered on BOTH
 * member rosters (they are now ONE component, components/org/OrgCreatorsRoster).
 *
 * - Current status renders as a colored pill (dot + label, dot color from the
 *   org-defined "#RRGGBB").
 * - The dropdown lists the org's definitions plus "No status"; changing it
 *   delegates to `onChange` (the page owns the PATCH
 *   /api/org/members/[creatorId]/status call + optimistic update).
 * - readOnly (view-as): pill only — no dropdown (mutations are middleware-
 *   blocked under impersonation anyway).
 * - Empty state (org has no definitions yet): a single "Set up statuses…"
 *   link to the settings page instead of a dead dropdown.
 *
 * ONE VISIBLE LABEL (the "two chips" bug). The pill and a native <select>
 * once sat side by side, so a set status showed twice on the card (the second
 * copy sized to the longest option, hanging off the card edge). The fix was a
 * transparent native select laid over the pill, but its popup was still the
 * OS one. Owner 2026-10-29: "the ui need to match". So the pill IS now the
 * trigger of the app's standard dropdown (SelectField): each option's label is
 * its pill, Radix copies the picked one into the trigger, and there is exactly
 * one visible label and one chevron.
 */
import Link from "next/link";

import { SelectField } from "@/components/ui/SelectField";
import { statusDotColors } from "@/lib/org/member-statuses";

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

/**
 * The colored pill for the current status (dot + label).
 *
 * The dot is CLAMPED to a 3:1 contrast floor against the pill it sits on, per
 * theme, without touching the stored value — see `statusDotColors`. An 8px dot
 * on a near-white pick is otherwise present, valid, and invisible. Both theme
 * values are emitted as custom properties and `dark:` picks, so no theme has to
 * be read in JS.
 */
export function MemberStatusPill({ status }: { status: MemberStatusOption }) {
  const dot = statusDotColors(status.color);
  return (
    <span
      className="inline-flex min-w-0 max-w-[10rem] items-center gap-1.5 rounded-full surface-secondary px-2 py-0.5 text-xs text-themed"
      title={status.label}
      style={
        {
          "--status-dot": dot.light,
          "--status-dot-dark": dot.dark,
        } as Record<string, string>
      }
    >
      <span
        aria-hidden
        className="h-2 w-2 shrink-0 rounded-full bg-[var(--status-dot)] dark:bg-[var(--status-dot-dark)]"
      />
      <span className="min-w-0 truncate">{status.label}</span>
    </span>
  );
}

function NoStatusPill() {
  return (
    <span className="inline-flex min-w-0 max-w-[10rem] items-center rounded-full border border-themed px-2 py-0.5 text-xs text-themed-muted">
      <span className="min-w-0 truncate">No status</span>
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
        className="inline-flex w-fit items-center text-xs font-medium text-[var(--color-primary)] transition hover:underline"
      >
        Set up statuses…
      </Link>
    );
  }

  return (
    <SelectField
      aria-label={ariaLabel}
      value={status?.id ?? ""}
      // A status id missing from options (added in another tab) keeps its own
      // pill, never a blank one and never "No status".
      placeholder={status ? <MemberStatusPill status={status} /> : <NoStatusPill />}
      disabled={disabled}
      onValueChange={(v) => onChange(v === "" ? null : v)}
      stopPropagation
      options={[
        { value: "", label: <NoStatusPill />, textValue: "No status" },
        ...options.map((o) => ({
          value: o.id,
          label: <MemberStatusPill status={o} />,
          textValue: o.label,
        })),
      ]}
      // A pill, not a field: no box, no padding, a small chevron. The pill
      // inside carries the look; the trigger only adds the focus ring.
      className="h-auto w-fit min-w-0 max-w-full gap-1 rounded-full border-0 bg-transparent p-0 focus:ring-2 focus:ring-[var(--focus)] disabled:bg-transparent [&>span]:line-clamp-none [&>svg]:h-3 [&>svg]:w-3"
    />
  );
}
