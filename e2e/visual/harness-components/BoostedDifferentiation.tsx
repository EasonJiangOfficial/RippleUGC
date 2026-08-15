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
 * Nothing here reaches a database, and the route tree 404s in production.
 */
import { useState } from "react";

import { PostPlannerTable } from "@/components/posts/PostPlannerTable";
import { PostCard } from "@/components/posts/PostCard";
import { CampaignCard } from "@/components/campaigns/CampaignCard";
import { BoostCampaignPanel } from "@/components/campaigns/BoostCampaignPanel";
import { FulfilmentChoice } from "@/components/campaigns/wizard/FulfilmentChoice";
import { PremiumRailControl } from "@/components/posts/composer/PremiumRailControl";
import type { PremiumRailGate } from "@/lib/plan/premium-rail";

import {
  BOOSTED_CAMPAIGN_ID,
  NORMAL_CAMPAIGN_ID,
  HARNESS_CAMPAIGNS,
  HARNESS_POSTS,
  boostPreview,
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
    // Two BoostCampaignPanel mounts: the "off, and free" quote and the
    // already-on state. Keyed by the campaign id in the path.
    if (url.includes("/boost")) {
      if (url.includes("camp-boosted-on")) {
        return json(
          boostPreview({
            campaignId: "camp-boosted-on",
            boosted: true,
            boostedAt: "2026-07-01T00:00:00.000Z",
            activeCount: 1,
            remainingIncluded: 0,
          }),
        );
      }
      return json(boostPreview());
    }
    if (url.includes("/api/credits/balance")) {
      return json({ plan: "PRO", balanceCredits: 120, creditMetered: true });
    }
    if (url.includes("/api/campaigns")) return json(HARNESS_CAMPAIGNS);
    if (url.includes("/api/posts")) return json(HARNESS_POSTS);
    return json({});
  }) as typeof fetch;
}

const GATE: PremiumRailGate = {
  plan: "PRO",
  planEligible: true,
  railAvailable: true,
  creditMetered: true,
  balanceCredits: 120,
  requiredCredits: 1,
  accountStatus: "ACTIVE",
};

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
        note="The real PremiumRailControl. Left: campaign IS boosted, so the choice is live. Right: campaign is NOT boosted — the option stays VISIBLE, greyed, says why, and the reason is a link to the campaign page where boosting is turned on. Both carry the 'What is the difference?' note."
      >
        <div className="grid gap-4 lg:grid-cols-2">
          <PremiumRailControl
            gate={GATE}
            checked={false}
            onChange={() => {}}
            testId="harness-rail-boosted"
            platformCount={2}
            campaignBoosted
            campaignId={BOOSTED_CAMPAIGN_ID}
          />
          <PremiumRailControl
            gate={GATE}
            checked={false}
            onChange={() => {}}
            testId="harness-rail-normal"
            platformCount={2}
            campaignBoosted={false}
            campaignId={NORMAL_CAMPAIGN_ID}
          />
        </div>
      </Section>

      <Section
        title="5 — Boost upgrade panel"
        note="The real BoostCampaignPanel. Left: not boosted yet (the upgrade ask). Right: already boosted."
      >
        <div className="grid gap-4 lg:grid-cols-2">
          <BoostCampaignPanel campaignId={BOOSTED_CAMPAIGN_ID} />
          <BoostCampaignPanel campaignId="camp-boosted-on" />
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
