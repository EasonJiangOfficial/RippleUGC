/**
 * /campaigns — thin redirect (UI cleanup batch 2).
 *
 * Campaigns now live as a tab on the Auto Poster: /posts/create?tab=campaigns.
 * The full page body moved verbatim (minus the stat-tiles row) into
 * components/campaigns/CampaignsPageContent.tsx, which the tab renders.
 *
 * Deep links are PRESERVED: /campaigns/join, /campaigns/new and
 * /campaigns/[id] are separate routes and keep working untouched — only this
 * index route redirects.
 */
import { redirect } from "next/navigation";

export default function CampaignsPage() {
  redirect("/posts/create?tab=campaigns");
}
