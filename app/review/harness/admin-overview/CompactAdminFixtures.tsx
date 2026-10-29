"use client";

/** Synthetic props for visual review of the shipped admin controls. The route
 * that imports these fixtures must be dev-only and intercept admin GETs. */
import { useEffect, useState } from "react";
import AdminManageTab from "@/app/admin/components/AdminManageTab";
import AdminSettingsTab from "@/app/admin/components/AdminSettingsTab";
import type { AdminStats, SiteSettingsData } from "@/app/admin/components/AdminUI";

const noop = () => {};
const creator: AdminStats["posts"]["allUsers"][number] = {
  id: "demo-creator-long-name",
  name: "Demo Alexandra Morgan Rivera with an unusually long creator name",
  email: "demo.alexandra.morgan.rivera.with.a.long.address@example.invalid",
  plan: "MAX",
  planDisplay: "Trial",
  adminRole: "USER",
  emailOnOpsAlerts: false,
  onboardingCompleted: false,
  postCount: 18,
  trialUser: true,
  trialEditsRemaining: 3,
  trialEndsAt: new Date(Date.now() + 3.5 * 24 * 60 * 60 * 1000).toISOString(),
  hasRealSubscription: false,
  communities: ["Demo Creators Community"],
  brands: ["Demo Brand Collective"],
  staff: [],
};

const manageStats = {
  brands: { brandList: [] },
  posts: { allUsers: [
    creator,
    { ...creator, id: "demo-expired", name: "Demo Expired Trial", email: "expired@example.invalid", planDisplay: "Trial over", trialUser: false, trialEditsRemaining: null, trialEndsAt: "2026-09-01T00:00:00.000Z", communities: [], brands: [] },
    { ...creator, id: "demo-subscriber", name: "Demo Subscription", email: "subscriber@example.invalid", planDisplay: "MAX · subscription", trialUser: false, trialEditsRemaining: null, trialEndsAt: null, hasRealSubscription: true, communities: [], brands: [] },
    { ...creator, id: "demo-grant", name: "Demo Admin Grant", email: "grant@example.invalid", planDisplay: "MAX · grant", trialUser: false, trialEditsRemaining: null, trialEndsAt: null, communities: [], brands: [] },
    { ...creator, id: "demo-completed", name: "Demo Completed Trial", email: "completed@example.invalid", planDisplay: "FREE", plan: "FREE", trialUser: false, trialEditsRemaining: null, trialEndsAt: null, communities: [], brands: [] },
  ], topUsers: [creator] },
} as unknown as AdminStats;

const initialSettings: SiteSettingsData = {
  prePostScrollMin: 5,
  postPostScrollMin: 5,
  maxFreeRefreshes: 3,
  maxProRefreshes: 10,
  maxMaxRefreshes: 20,
  proMonthlyEditLimit: 7,
  maxMonthlyEditLimit: 11,
  viewFreezeDays: 30,
  cyclePayoutMode: "CYCLE_ONLY",
  maturityWindowDays: 14,
  maintenanceMode: false,
  stripeConnectEnabled: true,
  wiseAutoBatchEnabled: false,
  wiseAllSendsEnabled: false,
  paypalAllSendsEnabled: true,
  trendingDropsEnabled: false,
  payoutLaunchAllowlist: [],
  inspirationAutoRefresh: true,
  inspirationRefreshHour: 4,
  inspirationMaxScrapePerRun: 50,
  autoRefreshEnabled: true,
  autoRefreshHour: 4,
  refreshOrchestratorHour: 4,
  opsAlertEmails: null,
  brandSeatPriceUsd: 49,
  brandCalendlyUrl: "https://example.invalid/demo-brand-booking",
  partnerCallBookingUrl: "https://example.invalid/demo-creator-booking",
};

export function CompactManageFixture() {
  return (
    <AdminManageTab
      stats={manageStats}
      deletingId={null}
      togglingPlanId={null}
      togglingAdminRoleId={null}
      togglingOpsAlertsId={null}
      togglingOnboardingId={null}
      currentUserId={null}
      loginAsId={null}
      onLoginAs={noop}
      onDeleteBrand={noop}
      onDeleteUser={noop}
      onRestoreTrial={noop}
      onSetPlan={noop}
      onToggleAdminRole={noop}
      onToggleOpsAlerts={noop}
      onToggleOnboarding={noop}
      onSetTrialDays={noop}
      onCreateBrand={async () => ({ success: false, error: "Visual fixture only" })}
      onLoadStats={noop}
      canCreateOrg={false}
      canReviewCredits
    />
  );
}

export function CompactSettingsFixture() {
  const [settingsForm, setSettingsForm] = useState(initialSettings);
  // ?limits=empty previews the two monthly edit limits unset (Unlimited).
  useEffect(() => {
    if (new URLSearchParams(window.location.search).get("limits") === "empty") {
      setSettingsForm((form) => ({ ...form, proMonthlyEditLimit: null, maxMonthlyEditLimit: null }));
    }
  }, []);
  return (
    <AdminSettingsTab
      settingsForm={settingsForm}
      saving={false}
      saveSuccess={false}
      onSetSettingsForm={setSettingsForm}
      onSaveSettings={noop}
    />
  );
}
