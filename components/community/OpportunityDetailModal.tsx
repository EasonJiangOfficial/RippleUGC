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
 * HIERARCHY (owner, 2026-08: "theres not enough visual hierarchy … bonuses,
 * componestaion, niches could be pills"). The old body was a wall of
 * left-aligned text at one weight under grey uppercase labels. It now separates
 * PROSE from DATA:
 *
 *   • the image (or its monogram stand-in) anchors the panel;
 *   • COMPENSATION is the one number a creator decides on, so it leads the
 *     facts in its own block at its own size;
 *   • BONUSES are a payout ladder, so they are one pill per tier;
 *   • VIDEO TYPE and NICHES are small closed sets, so they are pills too;
 *   • the description is the only genuinely free prose, and stays prose.
 *
 * COLOUR: the bonus pills wear `--accent-marigold`, the ONE accent hue on this
 * view (NOTION-LAYER.md: accent cast on surfaces and pills, never on actions).
 * They are a `color-mix` WASH of the token, not a fill, so they cannot be
 * mistaken for the filled Apply button — which stays the single obvious action.
 * The accent cast is fixed, theme-aware and independent of the org's brand
 * colour, so these pills look identical and correct under a purple org, a cream
 * one, or a near-black one; only the monogram wash tracks the brand.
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
import { OpportunityAction, OpportunityImage } from "./MemberOpportunityCard";
import {
  COMPENSATION_UNSPECIFIED,
  fmtCompensation,
  fmtDeadline,
  isHttpUrl,
  memberSlotsLabel,
  parseBonusTiers,
  splitVideoTypes,
  type MemberOpp,
} from "./opportunities-shared";

/** The one section-label style, so every band on the panel starts the same. */
function SectionLabel({ children }: { children: React.ReactNode }) {
  return (
    <p className="text-[11px] font-medium uppercase tracking-wide text-themed-dim">
      {children}
    </p>
  );
}

/**
 * A plain label/value fact (deadline, slots, and a bonuses blob that is prose
 * rather than a ladder).
 *
 * ⚠️ `whitespace-pre-wrap` is THE newline fix, and it lives HERE — on the one
 * shared field renderer — rather than on bonuses. The description directly
 * below always pre-wrapped; this `<dd>` did not, which is why one field on this
 * panel kept its paragraph breaks and its neighbour collapsed a stored
 * "10.0K views → $60\n\n50.0K views → $100" into a run-on line. Every field
 * that routes through here now behaves like the description.
 */
function Field({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <dt>
        <SectionLabel>{label}</SectionLabel>
      </dt>
      <dd className="mt-0.5 whitespace-pre-wrap break-words text-sm text-themed">
        {value}
      </dd>
    </div>
  );
}

/**
 * A neutral pill for a closed-set value (a niche, a video type). Deliberately
 * NOT accent-coloured: NOTION-LAYER.md allows one accent hue per view, and on
 * this view that hue belongs to the bonus ladder.
 */
function Pill({ children, testId }: { children: React.ReactNode; testId?: string }) {
  return (
    <span
      data-testid={testId}
      className="inline-flex items-center rounded-full border border-themed bg-themed-hover px-2.5 py-0.5 text-xs text-themed-muted"
    >
      {children}
    </span>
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
  const videoTypes = splitVideoTypes(opp.videoType);
  const bonusTiers = parseBonusTiers(opp.bonuses);

  return (
    <div className="space-y-5 text-left">
      <OpportunityImage
        opp={opp}
        className="h-36 w-full rounded-xl sm:h-44"
        monogramClassName="text-4xl"
      />

      <div className="flex flex-wrap items-center gap-2">
        <Badge variant="glass">{opp.kind === "REFERRAL" ? "Referral" : "Opportunity"}</Badge>
        {ownModeration && <Badge variant="warning">{ownModeration}</Badge>}
        {opp.effectiveStatus === "EXPIRED" && <Badge variant="warning">Expired</Badge>}
        {opp.effectiveStatus === "CLOSED" && <Badge variant="warning">Closed</Badge>}
        {opp.full && <Badge variant="warning">Full</Badge>}
      </div>

      {/* THE headline fact. Deadline and slots ride alongside it as small
          qualifiers rather than as three more equal-weight rows. */}
      <div
        data-testid="compensation-hero"
        className="flex flex-wrap items-end justify-between gap-x-6 gap-y-2 rounded-xl surface-card px-4 py-3"
      >
        <div className="min-w-0">
          <SectionLabel>Compensation</SectionLabel>
          <p
            className={`mt-0.5 break-words text-xl font-semibold leading-tight ${
              compensation ? "text-themed" : "text-base font-medium text-themed-dim"
            }`}
          >
            {compensation ?? COMPENSATION_UNSPECIFIED}
          </p>
        </div>
        {(deadline || slots) && (
          <div className="flex shrink-0 flex-wrap items-center gap-x-4 gap-y-1 text-xs text-themed-muted">
            {deadline && (
              <span>
                <span className="text-themed-dim">Deadline </span>
                {deadline}
              </span>
            )}
            {slots && (
              <span>
                <span className="text-themed-dim">Slots </span>
                {slots}
              </span>
            )}
          </div>
        )}
      </div>

      {bonusTiers ? (
        <div>
          <SectionLabel>Bonuses</SectionLabel>
          <div className="mt-1.5 flex flex-wrap gap-1.5">
            {bonusTiers.map((tier) => (
              <span
                key={`${tier.label}-${tier.value}`}
                data-testid="bonus-tier"
                className="inline-flex items-baseline gap-1.5 rounded-full px-2.5 py-1 text-xs"
                style={{
                  background:
                    "color-mix(in srgb, var(--accent-marigold) 18%, var(--surface-2))",
                  border:
                    "1px solid color-mix(in srgb, var(--accent-marigold) 36%, transparent)",
                }}
              >
                <span className="text-themed-muted">{tier.label}</span>
                <span className="font-semibold text-themed">{tier.value}</span>
              </span>
            ))}
          </div>
        </div>
      ) : (
        opp.bonuses && (
          <dl>
            <Field label="Bonuses" value={opp.bonuses} />
          </dl>
        )
      )}

      {videoTypes.length > 0 && (
        <div>
          <SectionLabel>Video type</SectionLabel>
          <div className="mt-1.5 flex flex-wrap gap-1.5">
            {videoTypes.map((v) => (
              <Pill key={v} testId={`video-type-pill-${v}`}>
                {v}
              </Pill>
            ))}
          </div>
        </div>
      )}

      {niches.length > 0 && (
        <div>
          <SectionLabel>Niches</SectionLabel>
          <div className="mt-1.5 flex flex-wrap gap-1.5">
            {niches.map((n) => (
              <Pill key={n} testId={`niche-pill-${n}`}>
                {n}
              </Pill>
            ))}
          </div>
        </div>
      )}

      <div>
        <SectionLabel>About</SectionLabel>
        <p className="mt-1.5 whitespace-pre-wrap break-words text-sm leading-relaxed text-themed-muted">
          {opp.description ?? "No description was added to this post."}
        </p>
      </div>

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
