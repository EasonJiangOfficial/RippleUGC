"use client";

/**
 * Presentational card for one opportunity on the MEMBER browse grid, plus the
 * shared ApplicationPill (also used by the member's "Applied" list). Pure UI —
 * all data/state/fetch logic stays in MemberOpportunitiesView; this file only
 * renders an opp and calls `onApply` when the member wants to apply.
 */
import { ExternalLink } from "lucide-react";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import {
  fmtDeadline,
  isHttpUrl,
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

export function MemberOpportunityCard({
  opp,
  onApply,
}: {
  opp: MemberOpp;
  onApply: () => void;
}) {
  const slotsLabel = opp.slots == null ? null : opp.full ? "Full" : `${opp.slots} slots`;
  const meta: string[] = [];
  if (opp.videoType) meta.push(opp.videoType);
  if (opp.payRange) meta.push(opp.payRange);
  const deadline = fmtDeadline(opp.deadline);
  if (deadline) meta.push(`Due ${deadline}`);
  if (slotsLabel) meta.push(slotsLabel);

  // Own PENDING/REJECTED referrals get a moderation badge instead of Apply.
  const ownBadge =
    opp.isMine && opp.status === "PENDING"
      ? "Pending approval"
      : opp.isMine && opp.status === "REJECTED"
        ? "Not approved"
        : null;

  const applyable =
    !opp.isMine && !opp.myApplication && opp.effectiveStatus === "OPEN" && !opp.full;

  return (
    <div className="flex flex-col rounded-xl surface-card p-4">
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="text-sm font-semibold text-themed">{opp.title}</h3>
        <Badge variant="glass">{opp.kind === "REFERRAL" ? "Referral" : "Opportunity"}</Badge>
        {ownBadge && <Badge variant="warning">{ownBadge}</Badge>}
        {opp.effectiveStatus === "EXPIRED" && <Badge variant="warning">Expired</Badge>}
      </div>

      {opp.description && (
        <p className="mt-1 line-clamp-3 whitespace-pre-wrap text-sm text-themed-muted">
          {opp.description}
        </p>
      )}

      {(opp.niches ?? []).length > 0 && (
        <div className="mt-2 flex flex-wrap gap-1.5">
          {opp.niches.map((n) => (
            <span
              key={n}
              className="rounded-full bg-themed-hover px-2 py-0.5 text-xs text-themed-muted"
            >
              {n}
            </span>
          ))}
        </div>
      )}

      {meta.length > 0 && <p className="mt-2 text-xs text-themed-dim">{meta.join(" · ")}</p>}
      {opp.bonuses && <p className="mt-1 text-xs text-themed-dim">Bonuses: {opp.bonuses}</p>}

      {isHttpUrl(opp.externalLink) && (
        <a
          href={opp.externalLink}
          target="_blank"
          rel="noopener noreferrer"
          className="mt-2 inline-flex items-center gap-1 text-xs font-medium text-[var(--color-primary)] hover:underline"
        >
          View brief <ExternalLink className="h-3 w-3" />
        </a>
      )}

      <div className="mt-3 flex items-center justify-between gap-2 pt-1">
        {opp.myApplication ? (
          <ApplicationPill status={opp.myApplication.status} />
        ) : applyable ? (
          <Button variant="secondary" size="sm" onClick={onApply}>
            Apply
          </Button>
        ) : opp.full ? (
          <span className="text-xs font-medium text-themed-dim">Full</span>
        ) : ownBadge ? (
          <span className="text-xs text-themed-dim">Your submission</span>
        ) : (
          <span className="text-xs text-themed-dim">Closed</span>
        )}
      </div>
    </div>
  );
}
