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
 * ONE VISIBLE LABEL (the "two chips" bug). The pill and the <select> used to
 * sit SIDE BY SIDE. A native select paints its OWN selected-option text, so a
 * member whose status was "Posting for deals" got that phrase twice on the
 * card: once as the filled pill, once as an outlined box — and the second copy
 * is intrinsically sized to the LONGEST option in the list, which is why it
 * was the thing hanging off the card edge. It was never a duplicate render of
 * a deal chip and never a "+N more" that lost its label.
 *
 * The control is therefore OVERLAID rather than dropped: the real <select>
 * keeps its focus behaviour, its keyboard handling and its accessible name,
 * and is stretched transparently over the pill, which becomes its visible
 * face. Nothing is re-implemented, so nothing is lost — swapping in a div
 * would have cost the whole native listbox for a cosmetic problem.
 */
import Link from "next/link";
import { ChevronDown } from "lucide-react";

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
      className="inline-flex min-w-0 max-w-[10rem] items-center gap-1.5 rounded-full surface-secondary px-2 py-0.5 text-control text-themed"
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
        className="inline-flex w-fit items-center text-control font-medium text-[var(--color-primary)] transition hover:underline"
      >
        Set up statuses…
      </Link>
    );
  }

  return (
    <span
      className="relative inline-flex min-w-0 max-w-full items-center"
      onClick={(e) => e.stopPropagation()}
    >
      {/* THE control — a real, focusable, screen-reader-labelled <select>,
          stretched transparently over the face below. `peer` so the face can
          show the global focus token when this is keyboard-focused (an
          opacity-0 element cannot paint its own outline). */}
      <select
        aria-label={ariaLabel}
        value={status?.id ?? ""}
        disabled={disabled}
        onChange={(e) => onChange(e.target.value === "" ? null : e.target.value)}
        className="peer absolute inset-0 h-full w-full cursor-pointer appearance-none opacity-0 disabled:cursor-not-allowed"
      >
        <option value="">No status</option>
        {options.map((o) => (
          <option key={o.id} value={o.id}>
            {o.label}
          </option>
        ))}
      </select>
      {/* The visible face. aria-hidden: the select above already announces the
          same value, and a screen reader must not read the status twice. */}
      <span
        aria-hidden
        className="pointer-events-none inline-flex min-w-0 max-w-full items-center gap-1 peer-focus-visible:outline peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-[var(--focus)] peer-disabled:opacity-50"
      >
        {status ? (
          <MemberStatusPill status={status} />
        ) : (
          <span className="inline-flex min-w-0 max-w-[10rem] items-center rounded-full border border-themed px-2 py-0.5 text-control text-themed-muted">
            <span className="min-w-0 truncate">No status</span>
          </span>
        )}
        <ChevronDown className="h-3 w-3 shrink-0 text-themed-dim" />
      </span>
    </span>
  );
}
