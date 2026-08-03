"use client";

/**
 * Visual harness for the REAL `components/posts/InspirationPickerPanel.tsx` —
 * imported, not copied, so it cannot drift from the shipped component (see
 * e2e/visual/README.md, fidelity option 3: "real import + stubbed transport",
 * preferred whenever reachable).
 *
 * Verifies the picker's PREVIEW sub-view after it was migrated onto
 * `VideoDetailBody`, the shared inspiration slide-out body. Owner report,
 * 2026-07-29: "why doesnt this slidout have all the metrics And allow the user
 * just to play on the component instead of having to go to Instagram or TikTok
 * ... This should still be the same component. The slide out should be the
 * same."
 *
 * What is worth LOOKING at here, as opposed to asserting in jsdom:
 *   * the panel widening from max-w-xl to max-w-5xl when a preview opens, and
 *     the 2-column grid NOT being left sparse behind it (the `catalogue-grid`
 *     case is the control);
 *   * the two-column body at 1440 vs. the stacked one at 390;
 *   * the SCRIPT running full-width beneath both columns rather than inside
 *     the narrow insights column ("cramped", per the owner, twice);
 *   * the player's cold shells — captioned "Preparing this video…" and the
 *     retryable failure with its Retry + "Open on <Platform>" pair — which is
 *     what ~61% of first plays land on given production mirror coverage.
 *
 * The real tree fetches from four endpoints on mount / on opening a preview:
 *   - GET /api/inspiration/videos                      (the catalogue grid)
 *   - GET /api/campaigns/[id]/inspiration              (the campaign tab)
 *   - GET /api/inspiration/video/[id]/insights         (VideoInsightsPanel)
 *   - GET /api/inspiration/video/[id]/play?probe=1     (InlineVideoPlayer)
 * All four are answered by a single stubbed `window.fetch` installed DURING
 * RENDER (a `useState` initializer, not an effect) — React runs a parent's
 * render body before any child's effect, which is exactly when the deepest
 * child fires its first request. `/api/transcribe` and both attach routes are
 * never reached: they only fire on clicks this harness does not drive.
 *
 * Campaign fixtures use `thumbnailUrl: null` so `selfHealingThumbUrl` is never
 * asked to build an `/api/thumbnail?...` URL, which an <img> would fetch for
 * real against a session-gated route. Catalogue fixtures point at a local
 * same-origin asset. Nothing here reaches an external host or the database.
 */
import { useState } from "react";
import { InspirationPickerPanel } from "@/components/posts/InspirationPickerPanel";
import {
  HARNESS_PICKER_CARDS,
  HARNESS_PICKER_INSIGHTS,
  HARNESS_CAMPAIGN_SOURCES,
  HARNESS_CAMPAIGN_INSIGHTS,
  HARNESS_NICHE_PAGE,
  HARNESS_NICHE_PAGE_EMPTY,
  HARNESS_NICHE_PAGE_NONE,
  type HarnessPickerCase,
} from "@/e2e/visual/fixtures/picker-preview";

function nichePage(kind: HarnessPickerCase["niche"]) {
  if (kind === "empty") return HARNESS_NICHE_PAGE_EMPTY;
  if (kind === "null") return HARNESS_NICHE_PAGE_NONE;
  return HARNESS_NICHE_PAGE;
}

function installStubFetch(activeCase: HarnessPickerCase) {
  const probe = activeCase.probe;
  window.fetch = (async (input: RequestInfo | URL) => {
    const url = String(
      typeof input === "string" ? input : ((input as Request).url ?? input),
    );

    if (url.includes("/api/inspiration/videos")) {
      return {
        ok: true,
        status: 200,
        json: async () => ({ items: HARNESS_PICKER_CARDS, nextCursor: null }),
      } as unknown as Response;
    }

    // BEFORE the campaign-sources branch: the niche route lives under
    // /api/campaigns/[id]/inspiration/, so the looser match below would
    // swallow it and answer with `{ sources }`.
    if (url.includes("/inspiration/niche-videos")) {
      return {
        ok: true,
        status: 200,
        json: async () => nichePage(activeCase.niche),
      } as unknown as Response;
    }

    if (url.includes("/api/campaigns") && url.includes("/inspiration")) {
      return {
        ok: true,
        status: 200,
        json: async () => ({ sources: HARNESS_CAMPAIGN_SOURCES }),
      } as unknown as Response;
    }

    if (url.includes("/insights")) {
      const campaign = url.includes("/cv-");
      return {
        ok: true,
        status: 200,
        json: async () =>
          campaign ? HARNESS_CAMPAIGN_INSIGHTS : HARNESS_PICKER_INSIGHTS,
      } as unknown as Response;
    }

    if (url.includes("/play")) {
      return {
        ok: true,
        status: 200,
        json: async () => probe,
      } as unknown as Response;
    }

    // Anything else is not driven by this harness — deny loudly rather than
    // silently succeeding, so a gap shows up as an obvious error not a pass.
    return {
      ok: false,
      status: 404,
      json: async () => ({ error: "harness: unstubbed endpoint" }),
    } as unknown as Response;
  }) as typeof fetch;
}

export function InspirationPickerPreviewStates({
  activeCase,
}: {
  activeCase: HarnessPickerCase;
}) {
  // Runs exactly once, during this parent's first render — before the panel or
  // any of its fetch-driven children mounts.
  useState(() => {
    if (typeof window !== "undefined") installStubFetch(activeCase);
    return null;
  });

  // Whatever the notice's chooser picks — the harness stands in for the
  // composer, which owns `campaignId` and re-renders the panel with it.
  const [pickedCampaign, setPickedCampaign] = useState<string | null>(null);

  // `campaign` overrides the legacy rule; omitted, a campaign id appears only
  // for the campaign-preview cases, exactly as before.
  const campaignId =
    activeCase.campaign === "none"
      ? pickedCampaign
      : activeCase.campaign === "with" || activeCase.tab === "campaign"
        ? "harness-campaign"
        : null;

  return (
    <InspirationPickerPanel
      postId="harness-post"
      open
      onClose={() => {}}
      onPicked={() => {}}
      // A campaign id is what surfaces the "This campaign" tab AND makes it the
      // default, so the campaign cases need no tab click — only a card click.
      campaignId={campaignId}
      // The composer's campaign-scoped surface: four tabs even with no id.
      campaignScoped={activeCase.scoped ?? false}
      // …and, like the composer, the ability to TAKE the campaign choice from
      // inside the notice. Local state so the capture can click through it.
      campaignOptions={activeCase.campaigns}
      onCampaignChange={
        activeCase.campaigns ? (id) => setPickedCampaign(id) : undefined
      }
      onUseTranscript={() => {}}
    />
  );
}
