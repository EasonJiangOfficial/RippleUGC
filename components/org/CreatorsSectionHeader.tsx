"use client";

/**
 * CreatorsSectionHeader — the band header above the roster on BOTH creators
 * pages: an eyebrow, the section title, and the Roster | Tracker toggle.
 *
 * /brand/creators owned this markup; /community/creators rendered the toggle
 * ALONE, with no eyebrow and no title, so the community page jumped from its
 * H1 straight into the roster while the brand page announced "Creator
 * performance". Same feature, two readings. The words also depend on the
 * ACTIVE VIEW ("Creator performance" vs "Progress tracker"), which is the kind
 * of pairing that drifts the moment it exists twice — so it lives here once,
 * as data, and both pages render this component.
 *
 * The toggle itself is unchanged (components/org/CreatorsViewToggle); this
 * header is the only thing that grew.
 */
import {
  CreatorsViewToggle,
  type CreatorsView,
} from "@/components/org/CreatorsViewToggle";

/** Quiet micro-caps kicker per view. */
export const CREATORS_VIEW_EYEBROW: Record<CreatorsView, string> = {
  roster: "Leaderboard",
  tracker: "Tracker",
};

/** The section title per view. */
export const CREATORS_VIEW_TITLE: Record<CreatorsView, string> = {
  roster: "Creator performance",
  tracker: "Progress tracker",
};

export function CreatorsSectionHeader({
  view,
  onChange,
}: {
  view: CreatorsView;
  onChange: (view: CreatorsView) => void;
}) {
  return (
    <div className="flex flex-wrap items-end justify-between gap-3">
      <div className="min-w-0">
        {/* Inter micro-caps eyebrow: a small quiet label, which is exactly what the
            typography rule reserves the treatment for. */}
        <p className="text-[11px] font-semibold uppercase tracking-[0.14em] text-themed-muted">
          {CREATORS_VIEW_EYEBROW[view]}
        </p>
        <h2 className="mt-1 text-heading-2 text-themed">
          {CREATORS_VIEW_TITLE[view]}
        </h2>
      </div>
      <CreatorsViewToggle view={view} onChange={onChange} />
    </div>
  );
}
