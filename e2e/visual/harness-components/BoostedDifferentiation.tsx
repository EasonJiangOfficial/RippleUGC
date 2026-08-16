"use client";

/**
 * Visual harness — BOOSTED vs NORMAL, side by side, on every surface that
 * shares the "normal post thing" (owner, 2026-08-14).
 *
 * Every component below is IMPORTED, never copied (fidelity level 3 in
 * `e2e/visual/README.md`), so what is screenshotted is the shipped surface.
 * The tree drives itself off `fetch`, so a single stub is installed DURING
 * RENDER via a `useState` initializer — React runs a parent's render body
 * before any child effect, and both `PostPlannerTable` and
 * `BoostCampaignPanel` fire their requests from a mount effect.
 *
 * Gate worlds come from `HARNESS_PREMIUM_RAIL_GATES`. An always-true stub
 * hid ineligible (empty), rail locked (empty), and credit short (greyed).
 *
 * Nothing here reaches a database, and the route tree 404s in production.
 */
import { useState } from "react";

import { PostPlannerTable } from "@/components/posts/PostPlannerTable";
import { PostCard } from "@/components/posts/PostCard";
import { CampaignCard } from "@/components/campaigns/CampaignCard";
import { BoostCampaignPanel } from "@/components/campaigns/BoostCampaignPanel";
import { FulfilmentChoice } from "@/components/campaigns/wizard/FulfilmentChoice";
import { PremiumRailControl } from "@/components/posts/composer/PremiumRailControl";

import {
  BOOSTED_CAMPAIGN_ID,
  NORMAL_CAMPAIGN_ID,
  BOOST_ON_CAMPAIGN_ID,
  BOOST_INELIGIBLE_CAMPAIGN_ID,
  BOOST_LOCKED_CAMPAIGN_ID,
  BOOST_SHORT_CAMPAIGN_ID,
  HARNESS_CAMPAIGNS,
  HARNESS_POSTS,
  HARNESS_PREMIUM_RAIL_GATES,
  boostPreviewFor,
} from "@/e2e/visual/fixtures/boosted-differentiation";

function json(body: unknown): Response {
  const text = JSON.stringify(body);
  return {
    ok: true,
    status: 200,
    headers: new Headers({ "content-type": "application/json" }),
    json: async () => body,
    text: async () => text,
  } as unknown as Response;
}

function installStubFetch() {
  window.fetch = (async (input: RequestInfo | URL) => {
    const url = String(
      typeof input === "string" ? input : ((input as Request).url ?? input),
    );
    if (url.includes("/boost")) {
      if (url.includes(BOOST_ON_CAMPAIGN_ID)) return json(boostPreviewFor("on"));
      if (url.includes(BOOST_INELIGIBLE_CAMPAIGN_ID))
        return json(boostPreviewFor("ineligible"));
      if (url.includes(BOOST_LOCKED_CAMPAIGN_ID))
        return json(boostPreviewFor("unavailable"));
      if (url.includes(BOOST_SHORT_CAMPAIGN_ID))
        return json(boostPreviewFor("creditShort"));
      return json(boostPreviewFor("off"));
    }
    if (url.includes("/api/credits/balance")) {
      return json({ plan: "PRO", balanceCredits: 120, creditMetered: true });
    }
    if (url.includes("/api/campaigns")) return json(HARNESS_CAMPAIGNS);
    if (url.includes("/api/posts")) return json(HARNESS_POSTS);
    return json({});
  }) as typeof fetch;
}

function Section({
  title,
  note,
  children,
}: {
  title: string;
  note: string;
  children: React.ReactNode;
}) {
  return (
    <section className="space-y-3">
      <div>
        <h2 className="font-mono text-micro uppercase tracking-wider text-themed-muted">
          {title}
        </h2>
        <p className="mt-1 text-body-sm text-themed-muted">{note}</p>
      </div>
      {children}
    </section>
  );
}

/**
 * A labeled cell so "the control rendered nothing" is a visible empty box,
 * not a missing column. minHeight is inline: Tailwind does not scan this
 * directory, so a utility used only here would be purged.
 */
function RailSlot({
  testId,
  label,
  note,
  children,
}: {
  testId: string;
  label: string;
  note: string;
  children: React.ReactNode;
}) {
  return (
    <div className="space-y-2" data-testid={testId}>
      <div>
        <h3 className="text-control font-medium text-themed">{label}</h3>
        <p className="text-control text-themed-muted">{note}</p>
      </div>
      <div
        className="rounded-2xl border border-dashed border-themed p-2"
        style={{ minHeight: "3rem" }}
      >
        {children}
      </div>
    </div>
  );
}

const POST_BASE = {
  status: "SCHEDULED",
  video: { id: "v1", filename: "clip.mp4" },
  targets: [],
  scheduledAt: "2026-08-20T15:00:00.000Z",
  creativePhase: "SCRIPTING",
};

export function BoostedDifferentiation() {
  useState(() => {
    if (typeof window !== "undefined") installStubFetch();
    return null;
  });

  const [boosted, normal, longBoosted] = HARNESS_CAMPAIGNS;
  const eligible = HARNESS_PREMIUM_RAIL_GATES.eligible;

  return (
    <div className="space-y-10">
      <Section
        title="1 — Planner rows"
        note="The real PostPlannerTable. Row 1 + row 3 are boosted, row 2 is not."
      >
        <PostPlannerTable onRowClick={() => {}} />
      </Section>

      <Section
        title="2 — Campaign cards"
        note="The real CampaignCard. Left is boosted, middle is not, right is boosted with a long name."
      >
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          <CampaignCard campaign={boosted as never} onDeleteRequest={() => {}} />
          <CampaignCard campaign={normal as never} onDeleteRequest={() => {}} />
          <CampaignCard
            campaign={longBoosted as never}
            onDeleteRequest={() => {}}
          />
        </div>
      </Section>

      <Section
        title="3 — Post cards"
        note="The real PostCard. Left belongs to a boosted campaign, right does not."
      >
        <div className="grid gap-4 sm:grid-cols-2">
          <PostCard
            {...POST_BASE}
            id="pc-boosted"
            description="Night routine, take 3"
            campaign={{ name: boosted.name, color: boosted.color }}
            campaignId={boosted.id}
          />
          <PostCard
            {...POST_BASE}
            id="pc-normal"
            description="Cable management in 30 seconds"
            campaign={{ name: normal.name, color: normal.color }}
            campaignId={normal.id}
          />
        </div>
      </Section>

      <Section
        title="4 — Per-post rail picker (composer + slideout schedule step)"
        note="The real PremiumRailControl. First pair: campaign boosted vs not, both on an eligible gate. Then the three gates an always-true stub hid: ineligible (empty), rail locked (empty), credit short (greyed)."
      >
        <div className="grid gap-4 lg:grid-cols-2">
          <RailSlot
            testId="harness-rail-slot-boosted"
            label="Boosted campaign, eligible"
            note="Choice is live."
          >
            <PremiumRailControl
              gate={eligible}
              checked={false}
              onChange={() => {}}
              testId="harness-rail-boosted"
              platformCount={2}
              campaignBoosted
              campaignId={BOOSTED_CAMPAIGN_ID}
            />
          </RailSlot>
          <RailSlot
            testId="harness-rail-slot-normal"
            label="Normal campaign, eligible"
            note="Visible, greyed, reason links to the campaign."
          >
            <PremiumRailControl
              gate={eligible}
              checked={false}
              onChange={() => {}}
              testId="harness-rail-normal"
              platformCount={2}
              campaignBoosted={false}
              campaignId={NORMAL_CAMPAIGN_ID}
            />
          </RailSlot>
          <RailSlot
            testId="harness-rail-ineligible"
            label="Ineligible plan (LITE)"
            note="Must be empty. The server would silently downgrade."
          >
            <PremiumRailControl
              gate={HARNESS_PREMIUM_RAIL_GATES.ineligible}
              checked={false}
              onChange={() => {}}
              testId="harness-rail-ineligible"
              platformCount={2}
              campaignBoosted
              campaignId={BOOSTED_CAMPAIGN_ID}
            />
          </RailSlot>
          <RailSlot
            testId="harness-rail-locked"
            label="Rail locked (Sheet down)"
            note="Must be empty. This deployment cannot deliver."
          >
            <PremiumRailControl
              gate={HARNESS_PREMIUM_RAIL_GATES.railLocked}
              checked={false}
              onChange={() => {}}
              testId="harness-rail-locked"
              platformCount={2}
              campaignBoosted
              campaignId={BOOSTED_CAMPAIGN_ID}
            />
          </RailSlot>
          <RailSlot
            testId="harness-rail-short"
            label="Credit short"
            note="Offered, greyed, names the shortfall."
          >
            <PremiumRailControl
              gate={HARNESS_PREMIUM_RAIL_GATES.creditShort}
              checked={false}
              onChange={() => {}}
              testId="harness-rail-short"
              platformCount={2}
              campaignBoosted
              campaignId={BOOSTED_CAMPAIGN_ID}
            />
          </RailSlot>
        </div>
      </Section>

      <Section
        title="5 — Boost upgrade panel"
        note="The real BoostCampaignPanel. Off, already on, ineligible plan, credit short, and unavailable (empty)."
      >
        <div className="grid gap-4 lg:grid-cols-2">
          <RailSlot
            testId="harness-boost-off"
            label="Not boosted yet"
            note="The upgrade ask."
          >
            <BoostCampaignPanel campaignId={BOOSTED_CAMPAIGN_ID} />
          </RailSlot>
          <RailSlot
            testId="harness-boost-on"
            label="Already boosted"
            note="Turn-off path."
          >
            <BoostCampaignPanel campaignId={BOOST_ON_CAMPAIGN_ID} />
          </RailSlot>
          <RailSlot
            testId="harness-boost-ineligible"
            label="Ineligible plan"
            note="Says the plan does not include it."
          >
            <BoostCampaignPanel campaignId={BOOST_INELIGIBLE_CAMPAIGN_ID} />
          </RailSlot>
          <RailSlot
            testId="harness-boost-short"
            label="Credit short"
            note="Quote plus the shortfall line. Button disabled."
          >
            <BoostCampaignPanel campaignId={BOOST_SHORT_CAMPAIGN_ID} />
          </RailSlot>
          <RailSlot
            testId="harness-boost-locked"
            label="Unavailable (rail locked)"
            note="Must be empty. Feature cannot work here."
          >
            <BoostCampaignPanel campaignId={BOOST_LOCKED_CAMPAIGN_ID} />
          </RailSlot>
        </div>
      </Section>

      <Section
        title="6 — Fulfilment choice (create + join campaign wizards)"
        note="The real FulfilmentChoice. The FIRST place anyone picks a rail — boosted selected on the left of the pair."
      >
        <div className="surface-card p-5">
          <FulfilmentChoice value="BOOSTED" onChange={() => {}} />
        </div>
      </Section>
    </div>
  );
}
