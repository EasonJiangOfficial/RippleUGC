"use client";

/**
 * OpportunityDetailModal — everything the collapsed browse card no longer
 * shows, behind one click on that card (owner: "all the details after you click
 * on it").
 *
 * IDIOM: `components/ui/Modal`, the same detail/overlay surface every other
 * dialog in this feature already uses (OpportunityFormModal, the apply form,
 * the leader delete confirm). That gets Escape-to-close, a labelled Close
 * button, `role="dialog"`/`aria-modal`, a click-away backdrop and the
 * `modal-panel` viewport cap (over-tall content scrolls INSIDE the panel
 * instead of overflowing a phone) for free.
 *
 * Pure presentation — it renders the `MemberOpp` it is handed and calls
 * `onApply`; MemberOpportunitiesView owns the fetching and the application
 * form.
 *
 * V2.1: micro-caps mono field labels, mono tag chips at 2px radius with a
 * current-colour border (never a filled pill), `--link` for the brief link,
 * hairline rules. Every colour is a semantic token so the theme — and the
 * pending warm-palette pass — reaches all of it.
 */
import { ExternalLink } from "lucide-react";
import { Badge } from "@/components/ui/Badge";
import { Modal } from "@/components/ui/Modal";
import { OpportunityAction } from "./MemberOpportunityCard";
import {
  COMPENSATION_UNSPECIFIED,
  fmtCompensation,
  fmtDeadline,
  isHttpUrl,
  memberSlotsLabel,
  type MemberOpp,
} from "./opportunities-shared";

/** Field label voice — micro-caps mono in `muted` (V2.1 § Type). */
const FIELD_LABEL = "font-mono text-micro uppercase text-themed-muted";

/**
 * Tag chip — 1px current-colour border, 2px radius, transparent fill
 * (V2.1 § Status: never a filled pill). Not uppercased: a niche is data.
 */
const NICHE_CHIP =
  "inline-flex items-center rounded-[2px] border border-current px-1.5 py-0.5 font-mono text-mono-data text-themed-muted";

function Field({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <dt className={FIELD_LABEL}>{label}</dt>
      <dd className="mt-1 break-words text-body-sm text-themed">{value}</dd>
    </div>
  );
}

export function OpportunityDetailModal({
  opp,
  onClose,
  onApply,
}: {
  /** The opportunity being inspected, or null when the modal is closed. */
  opp: MemberOpp | null;
  onClose: () => void;
  onApply: (opp: MemberOpp) => void;
}) {
  return (
    <Modal isOpen={opp !== null} onClose={onClose} title={opp?.title ?? "Opportunity"} size="xl">
      {opp === null ? null : <DetailBody opp={opp} onApply={onApply} />}
    </Modal>
  );
}

function DetailBody({ opp, onApply }: { opp: MemberOpp; onApply: (opp: MemberOpp) => void }) {
  const compensation = fmtCompensation(opp.payRange);
  const deadline = fmtDeadline(opp.deadline);
  const slots = memberSlotsLabel(opp.slots, opp.full);
  // Members can only author REFERRALs, so an own PENDING/REJECTED row is always
  // a referral awaiting (or refused by) leader moderation.
  const ownModeration =
    opp.isMine && opp.status === "PENDING"
      ? "Pending approval"
      : opp.isMine && opp.status === "REJECTED"
        ? "Not approved"
        : null;
  const niches = opp.niches ?? [];

  return (
    <div className="space-y-5 text-left">
      <div className="flex flex-wrap items-center gap-2">
        <Badge variant="glass">{opp.kind === "REFERRAL" ? "Referral" : "Opportunity"}</Badge>
        {ownModeration && <Badge variant="warning">{ownModeration}</Badge>}
        {opp.effectiveStatus === "EXPIRED" && <Badge variant="warning">Expired</Badge>}
        {opp.effectiveStatus === "CLOSED" && <Badge variant="warning">Closed</Badge>}
        {opp.full && <Badge variant="warning">Full</Badge>}
      </div>

      <p className="whitespace-pre-wrap break-words text-body leading-relaxed text-themed-muted">
        {opp.description ?? "No description was added to this post."}
      </p>

      <dl className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <Field label="Compensation" value={compensation ?? COMPENSATION_UNSPECIFIED} />
        {opp.bonuses && <Field label="Bonuses" value={opp.bonuses} />}
        {opp.videoType && <Field label="Video type" value={opp.videoType} />}
        {deadline && <Field label="Deadline" value={deadline} />}
        {slots && <Field label="Slots" value={slots} />}
      </dl>

      {niches.length > 0 && (
        <div>
          <p className={FIELD_LABEL}>Niches</p>
          <div className="mt-1.5 flex flex-wrap gap-1.5">
            {niches.map((n) => (
              <span key={n} className={NICHE_CHIP}>
                {n}
              </span>
            ))}
          </div>
        </div>
      )}

      {isHttpUrl(opp.externalLink) && (
        <a
          href={opp.externalLink}
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex items-center gap-1 text-body-sm font-medium text-[var(--link)] transition-colors duration-state ease-state hover:underline"
        >
          View brief <ExternalLink className="h-3.5 w-3.5" />
        </a>
      )}

      {opp.kind === "REFERRAL" && !opp.isMine && (
        <p className="text-body-sm text-themed-dim">
          Referred by another member and approved by your community. Your application still
          goes to your community leaders.
        </p>
      )}

      <div className="border-t border-[var(--hairline)] pt-4">
        <OpportunityAction
          opp={opp}
          onApply={() => onApply(opp)}
          variant="primary"
          stretch
        />
      </div>
    </div>
  );
}
