"use client";

/**
 * The COLLAPSED member browse card, plus the shared ApplicationPill (also used
 * by the member's "Applied" list) and the shared action control.
 *
 * Owner, 2026-07: "opportunities formatting looks super ugly ngl — should only
 * be name, small descriptions, and compensation, and then all the details after
 * you click on it." So the card body is exactly THREE things: title, a two-line
 * description clamp, and compensation. Everything else (niches, video type,
 * deadline, slots, bonuses, the brief link, moderation state) lives in
 * OpportunityDetailModal, opened by clicking the card.
 *
 * Structure note: the summary is its own <button> and the action row is a
 * SIBLING, never a descendant — a button nested inside a button is invalid HTML
 * and breaks keyboard activation of the inner control.
 *
 * Pure UI — all data/state/fetch logic stays in MemberOpportunitiesView.
 */
import { ChevronRight } from "lucide-react";
import { Button } from "@/components/ui/Button";
import {
  COMPENSATION_UNSPECIFIED,
  fmtCompensation,
  memberOppAction,
  type ApplicationStatus,
  type MemberOpp,
} from "./opportunities-shared";

const APP_PILL: Record<ApplicationStatus, { label: string; className: string }> = {
  PENDING: { label: "Pending", className: "bg-[color-mix(in_srgb,var(--color-warning)_15%,transparent)] text-[var(--color-warning)]" },
  ACCEPTED: { label: "Accepted", className: "bg-[color-mix(in_srgb,var(--color-success)_15%,transparent)] text-[var(--color-success)]" },
  DECLINED: { label: "Declined", className: "bg-themed-hover text-themed-dim" },
};

export function ApplicationPill({ status }: { status: ApplicationStatus }) {
  const pill = APP_PILL[status];
  return (
    <span
      className={`inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-medium ${pill.className}`}
    >
      {pill.label}
    </span>
  );
}

/**
 * The one action control for an opportunity: Apply (→ the application form),
 * the member's existing application status, or why they cannot apply. Shared by
 * the collapsed card and the detail modal so the two can never disagree about
 * the apply gate (see `memberOppAction`).
 */
export function OpportunityAction({
  opp,
  onApply,
  variant = "secondary",
  stretch = false,
}: {
  opp: MemberOpp;
  onApply: () => void;
  variant?: "primary" | "secondary";
  /** Stretch the Apply button full-width (detail footer on a phone). */
  stretch?: boolean;
}) {
  const action = memberOppAction(opp);
  if (action.kind === "applied") return <ApplicationPill status={action.status} />;
  if (action.kind === "blocked") {
    return <span className="text-xs font-medium text-themed-dim">{action.label}</span>;
  }
  return (
    <Button
      variant={variant}
      size="sm"
      onClick={onApply}
      className={stretch ? "w-full" : undefined}
    >
      {opp.kind === "REFERRAL" ? "Apply via referral" : "Apply"}
    </Button>
  );
}

export function MemberOpportunityCard({
  opp,
  onApply,
  onOpenDetail,
}: {
  opp: MemberOpp;
  onApply: () => void;
  onOpenDetail: () => void;
}) {
  const compensation = fmtCompensation(opp.payRange);

  return (
    <div className="flex flex-col rounded-xl surface-card">
      <button
        type="button"
        onClick={onOpenDetail}
        aria-haspopup="dialog"
        aria-label={`View details — ${opp.title}`}
        className="flex-1 rounded-t-xl p-4 text-left transition hover:bg-themed-hover focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-600/50"
      >
        <h3 className="line-clamp-2 break-words text-sm font-semibold text-themed">
          {opp.title}
        </h3>
        {opp.description && (
          <p className="mt-1 line-clamp-2 break-words text-sm text-themed-muted">
            {opp.description}
          </p>
        )}
        <span className="mt-2 flex items-center justify-between gap-2">
          <span
            className={`truncate text-sm font-medium ${
              compensation ? "text-themed" : "text-themed-dim"
            }`}
          >
            {compensation ?? COMPENSATION_UNSPECIFIED}
          </span>
          <span className="inline-flex shrink-0 items-center text-xs text-themed-dim">
            Details
            <ChevronRight className="h-3.5 w-3.5" />
          </span>
        </span>
      </button>

      <div className="flex items-center px-4 pb-4">
        <OpportunityAction opp={opp} onApply={onApply} />
      </div>
    </div>
  );
}
