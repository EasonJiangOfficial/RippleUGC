"use client";
/**
 * Snapchat + trial reels across the deal page and the admin side (owner
 * 2026-10-19: "dont hide the card", "make sure both trials and snapchat
 * connection and stuff works on the admin side"). Real components, stubbed
 * fetch, no database.
 *   ?state=cards-empty     deal cards, no Snapchat attached: the dashed slot
 *   ?state=cards-attached  deal cards, @kenthustles attached
 *   ?state=admin-empty     Admin > Boosted accounts, deal with no Snapchat
 *   ?state=admin-attached  same deal with a Snapchat partner row + audit row
 *                          (&trial=on|off|unknown sets Instagram trial reels in
 *                          the Accounts list and the posting-service mapping;
 *                          the Detach capture drives Detach on @kenthustles)
 *   ?state=admin-picker    a Snapchat account on the creator, not on this deal:
 *                          the attach picker offers it (captures also drive the
 *                          partner-handle form with a Snapchat handle typed)
 *   ?state=calculator      admin credit calculator. Its default leaves Snapchat
 *                          unchecked; the "-snapchat" captures tick it, and the
 *                          "-native" capture also picks Normal (API): refused
 *   ?state=stats           Admin Stats platform breakdown, Snapchat/Facebook bars
 */
import { useSearchParams } from "next/navigation";
import { useState } from "react";
import { ToastProvider } from "@/lib/toast-context";
import AdminBoostedAccountsTab from "@/app/admin/components/AdminBoostedAccountsTab";
import { BoostedAccountCards } from "@/components/campaigns/BoostedAccountCards";
import { CreditCalculator } from "@/components/credits/CreditCalculator";
import AdminStatsTab from "@/app/admin/components/AdminStatsTab";
import type { UsageData } from "@/app/admin/components/AdminUI";
import { creditCalculatorEconomicsPayload } from "@/lib/admin/credit-plan-economics";

const CAMPAIGNS = [{ id: "c-krea", name: "Krea", ownerLabel: "Kent", ownerEmail: "kent@example.test", boosted: true, hasLivePartnerAccount: true, hasAdminBinding: true, needsAttach: false, archived: false, swelloSetup: null }];
const IG = { id: "acc-ig", platform: "INSTAGRAM", username: "kentinvests", provider: "PARTNER", disconnectedAt: null, campaignId: "c-krea", boostedFacebookCrosspost: true, swelloFacebookLinked: true, swelloTrialReelEligible: true };
const TT = { id: "acc-tt", platform: "TIKTOK", username: "kentinvests", provider: "PARTNER", disconnectedAt: null, campaignId: "c-krea" };
const SC = { id: "acc-sc", platform: "SNAPCHAT", username: "kenthustles", provider: "PARTNER", disconnectedAt: null, campaignId: "c-krea" };
const SC_ELSEWHERE = { ...SC, id: "acc-sc2", username: "kentsnaps", campaignId: null };
const trialEligible = (trial: string | null) => trial === "off" ? false : trial === "unknown" ? null : true;
const audit = (id: string, accountId: string, detachedAt: string | null = null) => ({ id, connectedAccountId: accountId, creatorUserId: "kent", connectedByAdminId: "admin_eason", connectedAt: "2026-10-18T20:15:00.000Z", detachedAt, note: null });
const mappingAccount = (id: string, platform: string, username: string, trialReelEligible: boolean | null = null) => ({ id, platform, username, state: "ready", reason: null, trialReelEligible });

function install(state: string, trial: string | null) {
  const attached = state === "admin-attached";
  const ig = { ...IG, swelloTrialReelEligible: trialEligible(trial) };
  let snapDetached = false;
  if (typeof window === "undefined") return;
  const w = window as { __snapAdminStub?: boolean };
  if (w.__snapAdminStub) return;
  w.__snapAdminStub = true;
  const json = (body: unknown) => new Response(JSON.stringify(body), { headers: { "Content-Type": "application/json" } });
  window.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = new URL(String(typeof input === "string" ? input : (input as Request).url ?? input), window.location.origin).pathname;
    if (path.endsWith("/connected-accounts") && init?.method === "DELETE") { snapDetached = true; return json({ ok: true }); }
    if (path === "/api/admin/campaigns/boosted") return json({ unavailable: false, campaigns: CAMPAIGNS });
    if (path.endsWith("/connected-accounts")) return json({
      campaignId: "c-krea", campaignName: "Krea", connectMode: "ADMIN_CONTROLLED", determined: true, unavailable: false, hasStaleAdminConnections: false, analyticsAccountLinks: [],
      connections: attached ? [audit("aac-ig", "acc-ig"), audit("aac-sc", "acc-sc", snapDetached ? "2026-10-19T14:30:00.000Z" : null)] : [audit("aac-ig", "acc-ig")],
      creatorAccounts: attached ? [ig, TT, snapDetached ? { ...SC, campaignId: null } : SC] : state === "admin-picker" ? [ig, TT, SC_ELSEWHERE] : [ig, TT],
    });
    if (path.endsWith("/swello-mapping")) return json({ available: true, reason: null, creatorUserId: "kent", mapping: { remoteCreatorId: 19626, revoked: false, lastSyncedAt: null, accounts: [
      mappingAccount("m-ig", "INSTAGRAM", "kentinvests", trialEligible(trial)), mappingAccount("m-tt", "TIKTOK", "kentinvests"), ...(attached ? [mappingAccount("m-sc", "SNAPCHAT", "kenthustles")] : []),
    ] } });
    if (path === "/api/admin/credit-calculator") return json(creditCalculatorEconomicsPayload());
    if (path === "/api/admin/worker-status") return json({ known: [] });
    return json({});
  }) as typeof fetch;
}

export function BoostedSnapchatAdmin() {
  const params = useSearchParams();
  const state = params.get("state") ?? "cards-empty";
  const attached = state.endsWith("attached");
  useState(() => install(state, params.get("trial")));
  if (state.startsWith("cards")) {
    return <div className="max-w-4xl" data-testid="snap-admin-cards">
      <BoostedAccountCards pending={false} facebookCrosspost accounts={[{ platform: "INSTAGRAM", username: "kentinvests", swelloFacebookLinked: true }, { platform: "TIKTOK", username: "kentinvests" }, ...(attached ? [{ platform: "SNAPCHAT", username: "kenthustles" }] : [])]} />
    </div>;
  }
  if (state === "calculator") return <CreditCalculator />;
  if (state === "stats") return <AdminStatsTab stats={null} usageData={STATS_USAGE} usageRange="30" usageLoading={false} deletingId={null} togglingPlanId={null} togglingAdminRoleId={null} togglingOnboardingId={null} currentUserId={null} onSetUsageRange={() => {}} onDeleteBrand={() => {}} onSetPlan={() => {}} onToggleAdminRole={() => {}} onToggleOnboarding={() => {}} />;
  return <ToastProvider><AdminBoostedAccountsTab /></ToastProvider>;
}

/** A range with Facebook and Snapchat posts beside Instagram and TikTok. */
const STATS_USAGE = {
  range: 30,
  services: {
    s3: { videoCount: 0, estimatedStorageGB: 0, estimatedCost: 0 },
    stripe: { proUsers: 0, estimatedRevenue: 0 },
    database: { totalRows: 0, breakdown: { users: 0, posts: 0, videos: 0, campaigns: 0, connectedAccounts: 0 }, estimatedTier: "Free", estimatedCost: 0 },
    redis: { queuedJobs: 0, estimatedCost: 0 },
    email: { usersWithFailedPosts: 0, estimatedCost: 0 },
  },
  apiCalls: { instagram: 42, tiktok: 30, facebook: 12, snapchat: 7, total: 91 },
  activeUsers: { last7d: 0, last30d: 0 },
  totalMonthlyCost: 0,
  stripeRevenue: 0,
  usageOverTime: [],
  platformBreakdown: [{ platform: "Instagram", posts: 42 }, { platform: "TikTok", posts: 30 }, { platform: "Facebook", posts: 12 }, { platform: "Snapchat", posts: 7 }],
  userGrowth: [],
} as unknown as UsageData;
