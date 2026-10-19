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
 *   ?state=calculator      admin credit calculator (Snapchat row)
 */
import { useSearchParams } from "next/navigation";
import { useState } from "react";
import { ToastProvider } from "@/lib/toast-context";
import AdminBoostedAccountsTab from "@/app/admin/components/AdminBoostedAccountsTab";
import { BoostedAccountCards } from "@/components/campaigns/BoostedAccountCards";
import { CreditCalculator } from "@/components/credits/CreditCalculator";

const CAMPAIGNS = [{ id: "c-krea", name: "Krea", ownerLabel: "Kent", ownerEmail: "kent@example.test", boosted: true, hasLivePartnerAccount: true, hasAdminBinding: true, needsAttach: false, archived: false, swelloSetup: null }];
const IG = { id: "acc-ig", platform: "INSTAGRAM", username: "kentinvests", provider: "PARTNER", disconnectedAt: null, campaignId: "c-krea", boostedFacebookCrosspost: true, swelloFacebookLinked: true, swelloTrialReelEligible: true };
const TT = { id: "acc-tt", platform: "TIKTOK", username: "kentinvests", provider: "PARTNER", disconnectedAt: null, campaignId: "c-krea" };
const SC = { id: "acc-sc", platform: "SNAPCHAT", username: "kenthustles", provider: "PARTNER", disconnectedAt: null, campaignId: "c-krea" };
const audit = (id: string, accountId: string) => ({ id, connectedAccountId: accountId, creatorUserId: "kent", connectedByAdminId: "admin_eason", connectedAt: "2026-10-18T20:15:00.000Z", detachedAt: null, note: null });
const mappingAccount = (id: string, platform: string, username: string, trialReelEligible: boolean | null = null) => ({ id, platform, username, state: "ready", reason: null, trialReelEligible });

function install(attached: boolean) {
  if (typeof window === "undefined") return;
  const w = window as { __snapAdminStub?: boolean };
  if (w.__snapAdminStub) return;
  w.__snapAdminStub = true;
  const json = (body: unknown) => new Response(JSON.stringify(body), { headers: { "Content-Type": "application/json" } });
  window.fetch = (async (input: RequestInfo | URL) => {
    const path = new URL(String(typeof input === "string" ? input : (input as Request).url ?? input), window.location.origin).pathname;
    if (path === "/api/admin/campaigns/boosted") return json({ unavailable: false, campaigns: CAMPAIGNS });
    if (path.endsWith("/connected-accounts")) return json({
      campaignId: "c-krea", campaignName: "Krea", connectMode: "ADMIN_CONTROLLED", determined: true, unavailable: false, hasStaleAdminConnections: false, analyticsAccountLinks: [],
      connections: attached ? [audit("aac-ig", "acc-ig"), audit("aac-sc", "acc-sc")] : [audit("aac-ig", "acc-ig")],
      creatorAccounts: attached ? [IG, TT, SC] : [IG, TT],
    });
    if (path.endsWith("/swello-mapping")) return json({ available: true, reason: null, creatorUserId: "kent", mapping: { remoteCreatorId: 19626, revoked: false, lastSyncedAt: null, accounts: [
      mappingAccount("m-ig", "INSTAGRAM", "kentinvests", true), mappingAccount("m-tt", "TIKTOK", "kentinvests"), ...(attached ? [mappingAccount("m-sc", "SNAPCHAT", "kenthustles")] : []),
    ] } });
    if (path === "/api/admin/credit-calculator") return new Response("{}", { status: 503 });
    return json({});
  }) as typeof fetch;
}

export function BoostedSnapchatAdmin() {
  const state = useSearchParams().get("state") ?? "cards-empty";
  const attached = state.endsWith("attached");
  useState(() => install(attached));
  if (state.startsWith("cards")) {
    return <div className="max-w-4xl" data-testid="snap-admin-cards">
      <BoostedAccountCards pending={false} facebookCrosspost accounts={[{ platform: "INSTAGRAM", username: "kentinvests", swelloFacebookLinked: true }, { platform: "TIKTOK", username: "kentinvests" }, ...(attached ? [{ platform: "SNAPCHAT", username: "kenthustles" }] : [])]} />
    </div>;
  }
  if (state === "calculator") return <CreditCalculator />;
  return <ToastProvider><AdminBoostedAccountsTab /></ToastProvider>;
}
