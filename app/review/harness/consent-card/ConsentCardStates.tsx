"use client";

/**
 * Client half of the consent-card harness (see page.tsx): the REAL ConsentCard
 * over fixture props, and the REAL AdminSettingsTab for the mode select.
 */
import { useEffect, useState } from "react";

import AdminSettingsTab from "@/app/admin/components/AdminSettingsTab";
import type { SiteSettingsData } from "@/app/admin/components/AdminUI";
import { ConsentCard, type ConsentCardProps } from "@/components/oauth/ConsentCard";

import type { HarnessState } from "./states";

const BASE: ConsentCardProps = {
  clientKind: "claude",
  host: "claude.ai",
  scopes: ["read", "write"],
  userName: "Maya Chen",
  userEmail: "maya.chen@example.com",
  isCommunityLeader: false,
  rid: "Zm9vYmFyX2Jhei1xdXV4LXJpZA",
  refusal: null,
};

const CARD: Record<Exclude<HarnessState, "admin">, Partial<ConsentCardProps>> = {
  "read-write": {},
  "write-off": {},
  leader: { isCommunityLeader: true },
  chatgpt: { clientKind: "chatgpt", host: "chatgpt.com" },
  loopback: { clientKind: "claude-code", host: "localhost" },
  local: { clientKind: "local", host: "localhost" },
  "read-only": { scopes: ["read"] },
  expired: { refusal: "expired" },
  "mode-off": { refusal: "mode_off" },
  plan: { refusal: "plan" },
  "brand-only": { refusal: "brand_only" },
  staff: { refusal: "staff" },
  impersonating: { refusal: "impersonating" },
};

const ADMIN_FORM: SiteSettingsData = {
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
  wiseAutoBatchEnabled: true,
  wiseAllSendsEnabled: false,
  payoutLaunchAllowlist: [],
  paypalAllSendsEnabled: true,
  trendingDropsEnabled: false,
  mcpConnectorMode: "ADMIN",
  inspirationAutoRefresh: true,
  inspirationRefreshHour: 4,
  inspirationMaxScrapePerRun: 50,
  autoRefreshEnabled: true,
  autoRefreshHour: 4,
  refreshOrchestratorHour: 4,
  opsAlertEmails: null,
  brandSeatPriceUsd: 49,
  brandCalendlyUrl: null,
  partnerCallBookingUrl: "https://calendly.com/example/onboarding",
};

function AdminState() {
  const [form, setForm] = useState(ADMIN_FORM);
  useEffect(() => {
    document.getElementById("admin-mcp-connector-mode")?.scrollIntoView({ block: "center" });
  }, []);
  return (
    <AdminSettingsTab
      settingsForm={form}
      saving={false}
      saveSuccess={false}
      onSetSettingsForm={setForm}
      onSaveSettings={() => {}}
    />
  );
}

export function ConsentCardStates({ state }: { state: HarnessState }) {
  useEffect(() => {
    // Idempotent: a StrictMode double effect must not flip it back on.
    const toggle = document.getElementById("consent-write-toggle");
    if (state === "write-off" && toggle?.getAttribute("aria-checked") === "true") toggle.click();
  }, [state]);

  if (state === "admin") return <AdminState />;
  return (
    <div className="flex min-h-[80vh] items-center justify-center py-10">
      <ConsentCard {...BASE} {...CARD[state]} />
    </div>
  );
}
