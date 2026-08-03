/**
 * /campaigns — the campaigns index.
 *
 * This was briefly a thin redirect into `/posts/create?tab=campaigns` (UI
 * cleanup batch 2). The Auto Poster redesign
 * (docs/plans/auto-poster-redesign-prd.md §4) cut the Auto Poster down to TWO
 * tabs — `New video` and `Planner` — because "Plan / Calendar are two views of
 * the same data, Campaigns / Accounts are two different objects", and mixing
 * them taught a beginner nothing about the shape of the product.
 *
 * So Campaigns comes back to its own route rather than the redirect dangling.
 * The body still lives in `components/campaigns/CampaignsPageContent.tsx` —
 * it moved there during the redirect era and never needed to move back.
 *
 * `/campaigns/join`, `/campaigns/new` and `/campaigns/[id]` are, and always
 * were, separate routes.
 */
import { CampaignsPageContent } from "@/components/campaigns/CampaignsPageContent";

export default function CampaignsPage() {
  return <CampaignsPageContent />;
}
