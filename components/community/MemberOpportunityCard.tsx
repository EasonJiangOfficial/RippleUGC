"use client";

/**
 * The COLLAPSED member browse card, plus the shared ApplicationPill (also used
 * by the member's "Applied" list) and the shared action control.
 *
 * Owner, 2026-07: "opportunities formatting looks super ugly ngl — should only
 * be name, small descriptions, and compensation, and then all the details after
 * you click on it." So the card body is still exactly those three things:
 * title, a two-line description clamp, and compensation. Everything else
 * (niches, video type, deadline, slots, bonuses, the brief link, moderation
 * state) lives in OpportunityDetailModal, opened by clicking the card.
 *
 * Owner, 2026-08: "make this component … have color and graphics, theres not
 * enough visual hierarchy". Two changes, neither of which re-adds a moved
 * field: an IMAGE band anchors the card (or a monogram tile when the poster
 * attached none), and compensation now outranks the two controls it used to sit
 * level with — the Details hint drops to 11px and Apply moves below a rule.
 *
 * Structure note: the summary is its own <button> and the action row is a
 * SIBLING, never a descendant — a button nested inside a button is invalid HTML
 * and breaks keyboard activation of the inner control.
 *
 * Pure UI — all data/state/fetch logic stays in MemberOpportunitiesView.
 */
import { ChevronRight } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { ImageWithFallback } from "@/components/ui/ImageWithFallback";
import {
  COMPENSATION_UNSPECIFIED,
  fmtCompensation,
  memberOppAction,
  type ApplicationStatus,
  type MemberOpp,
} from "./opportunities-shared";

/**
 * V2.1 § Status: status is TYPOGRAPHIC — the tag variant (1px current-colour
 * border, 2px radius, transparent fill), never a filled pill, and the hue is a
 * semantic token so it flips with the theme.
 */
const APP_PILL: Record<ApplicationStatus, { label: string; className: string }> = {
  PENDING: { label: "Pending", className: "text-[var(--color-warning)]" },
  ACCEPTED: { label: "Accepted", className: "text-[var(--color-success)]" },
  DECLINED: { label: "Declined", className: "text-themed-dim" },
};

export function ApplicationPill({ status }: { status: ApplicationStatus }) {
  const pill = APP_PILL[status];
  return (
    <span
      className={`inline-flex items-center rounded-sm border border-current px-2 py-0.5 text-[11px] font-semibold uppercase tracking-[0.14em] ${pill.className}`}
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
    return (
      <span className="text-[11px] font-semibold uppercase tracking-[0.14em] text-themed-dim">
        {action.label}
      </span>
    );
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

/* -------------------------------------------------------------------------- */
/* The poster-attached image, and what stands in for it                        */
/* -------------------------------------------------------------------------- */

/**
 * The no-image state. An opportunity without an image must look DECIDED, not
 * broken, so the slot is still filled — by a monogram tile carrying the first
 * letter of the title on a wash of the community's own brand colour.
 *
 * Why the brand colour and not a fixed hue: this surface is brand-themed, so
 * `--color-primary` is whatever the org stored (purple, cream, near-black…).
 * `color-mix` against `--surface-2` keeps the wash a SURFACE at every one of
 * them — a tint of a colour is never as saturated as the colour, so it cannot
 * be mistaken for the filled Apply button sitting under it. A literal hex here
 * would look correct for exactly one org.
 *
 * `aria-hidden`: the letter is decoration derived from the title, which the
 * heading beneath already announces.
 */
function OpportunityMonogram({ title, className }: { title: string; className?: string }) {
  const letter = title.trim().charAt(0).toUpperCase() || "?";
  return (
    <span
      data-testid="opportunity-monogram"
      aria-hidden="true"
      className={`flex items-center justify-center font-semibold text-[var(--color-primary)] ${className ?? ""}`}
      style={{
        background: "color-mix(in srgb, var(--color-primary) 12%, var(--surface-2))",
      }}
    >
      {letter}
    </span>
  );
}

/**
 * The image slot shared by the browse card and the detail modal, so the two
 * read as one family.
 *
 * ALWAYS through `ImageWithFallback`: a dead src paints its ALT TEXT, and alt
 * text obeys neither `border-radius` nor `object-fit`, so a line of prose
 * spills out of the frame. The URLs really do die here — the row can hold a
 * historical absolute URL, and the storage object behind a path can be removed.
 */
export function OpportunityImage({
  opp,
  className,
  monogramClassName,
}: {
  opp: Pick<MemberOpp, "title" | "imageUrl">;
  /** Sizing for the frame, e.g. "h-28 w-full". */
  className?: string;
  /** Type size for the fallback letter, e.g. "text-2xl". */
  monogramClassName?: string;
}) {
  const fallback = (
    <OpportunityMonogram
      title={opp.title}
      className={`${className ?? ""} ${monogramClassName ?? "text-2xl"}`}
    />
  );
  return (
    <ImageWithFallback
      src={opp.imageUrl}
      alt={opp.title}
      className={`${className ?? ""} object-cover`}
      fallback={fallback}
    />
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
    // `overflow-hidden` so the image clips to the card radius structurally
    // rather than relying on the child to round its own top corners.
    <div className="flex flex-col overflow-hidden rounded-xl surface-card">
      <button
        type="button"
        onClick={onOpenDetail}
        aria-haspopup="dialog"
        aria-label={`View details: ${opp.title}`}
        className="flex-1 text-left transition hover:bg-themed-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]"
      >
        <OpportunityImage opp={opp} className="h-28 w-full" />
        {/* Same elements as before the visual pass — the <h3> keeps the card's
            heading semantics; only the layout around it changed. */}
        <div className="p-4">
          <h3 className="line-clamp-2 break-words text-sm font-semibold text-themed">
            {opp.title}
          </h3>
          {opp.description && (
            <p className="mt-1 line-clamp-2 break-words text-sm text-themed-muted">
              {opp.description}
            </p>
          )}
          {/* The number a creator decides on. It used to sit at the same size
              and weight as the two controls beside it; now it outranks both —
              the Details hint drops to 11px dim, and Apply moves below a rule. */}
          <span className="mt-2.5 flex items-baseline justify-between gap-2">
            <span
              className={`truncate text-base font-semibold ${
                compensation ? "text-themed" : "text-sm font-medium text-themed-dim"
              }`}
            >
              {compensation ?? COMPENSATION_UNSPECIFIED}
            </span>
            <span className="inline-flex shrink-0 items-center text-[11px] text-themed-dim">
              Details
              <ChevronRight className="h-3 w-3" />
            </span>
          </span>
        </div>
      </button>

      <div className="flex items-center border-t border-themed px-4 py-3">
        <OpportunityAction opp={opp} onApply={onApply} />
      </div>
    </div>
  );
}
