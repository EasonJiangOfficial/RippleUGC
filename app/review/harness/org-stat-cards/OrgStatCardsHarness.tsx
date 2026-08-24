"use client";

/**
 * The owner's two screenshots, side by side, from the SAME fixture.
 *
 * Top row is what a LEADER sees on /brand/dashboard and /community/dashboard
 * (`OverviewTile`). Bottom row is what a MEMBER of the same org sees on
 * /community-view/[communityId] (`MemberHeroKpiRow`). Both are fed
 * `MEMBERS = 14`, which is the exact number in the bug report, so any
 * difference on this page is a real difference and not a data artefact.
 *
 * Both surfaces need a signed-in org and a populated database to reach
 * normally, and there is no local Postgres — this page is how the change was
 * actually looked at.
 */
import { Users, Video, Eye, UsersRound, Wallet } from "lucide-react";

import { OverviewTile } from "@/app/brand/dashboard/BrandOverviewSection";
import { MemberHeroKpiRow } from "@/app/community-view/[communityId]/charts/MemberHeroKpiRow";
import type { MemberHeroKpis } from "@/lib/community/member-view/dashboard-types";

const HERO: MemberHeroKpis = {
  totalMembers: 14,
  totalVideos: 312,
  totalViews: 1_284_000,
  deltas: {
    members: { current: 7, previous: 4, deltaPct: 75, direction: "up" },
    videos: { current: 48, previous: 61, deltaPct: -21, direction: "down" },
    views: { current: 214_000, previous: 190_400, deltaPct: 12, direction: "up" },
  },
};

function Band({ title, note, children }: {
  title: string;
  note: string;
  children: React.ReactNode;
}) {
  return (
    <section className="space-y-3">
      <div>
        <h2 className="text-body-lg text-themed">{title}</h2>
        <p className="text-label text-themed-dim">{note}</p>
      </div>
      {children}
    </section>
  );
}

export function OrgStatCardsHarness({ dark }: { dark: boolean }) {
  return (
    <div className={dark ? "dark" : undefined}>
    <div className="min-h-screen bg-[var(--background)]">
    <div className="mx-auto max-w-[1200px] space-y-10 p-6">
      <header>
        <h1 className="text-heading-3 text-themed">Org stat cards</h1>
        <p className="text-body-sm text-themed-dim">
          The same metrics, at the same values, on both org surfaces.
        </p>
      </header>

      <Band
        title="Leader — /brand/dashboard and /community/dashboard"
        note="Members carries no delta: the value is a point-in-time roster and membership history is not retained."
      >
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-5">
          <OverviewTile
            label="Members"
            value="14"
            icon={Users}
            meaning="people"
            index={0}
            delta={null}
            caption="current roster"
          />
          <OverviewTile
            label="Videos"
            value="312"
            icon={Video}
            meaning="content"
            index={1}
            delta={{ deltaPct: -21, direction: "down" }}
            caption="vs. prior period"
          />
          <OverviewTile
            label="Views"
            value="1.3M"
            icon={Eye}
            meaning="performance"
            index={2}
            delta={{ deltaPct: 12, direction: "up" }}
            caption="vs. prior period"
          />
          <OverviewTile
            label="Audience"
            value="48.2K"
            icon={UsersRound}
            meaning="people"
            index={3}
            delta={null}
            caption="followers across all members"
          />
          <OverviewTile
            label="Payouts"
            value="$12,480"
            icon={Wallet}
            meaning="money"
            index={4}
            delta={null}
            caption="paid to members"
          />
        </div>
      </Band>

      <Band
        title="Member — /community-view/[communityId]"
        note="No Earnings card, on purpose: MemberHeroKpis carries no earnings field. The delta is new-member momentum, and the caption now says so."
      >
        <MemberHeroKpiRow hero={HERO} />
      </Band>
    </div>
    </div>
    </div>
  );
}
