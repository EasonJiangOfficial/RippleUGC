"use client";

import { useEffect, useState } from "react";
import { AdminPersonSheet } from "@/app/admin/components/AdminPersonSheet";

const person = { id: "visual-person", name: "Alexandra Rivera-Washington", email: "alexandra.rivera-washington@example.com" };
const page = <T,>(rows: T[], total: number, pageNumber: number) => ({ rows, total, page: pageNumber, pageSize: 25 as const, hasMore: pageNumber * 25 < total });
const date = "2026-09-22T14:00:00.000Z";
function json(value: unknown, status = 200) { return new Response(JSON.stringify(value), { status, headers: { "Content-Type": "application/json" } }); }

function report(view: "creator" | "editor", empty: boolean, params: URLSearchParams) {
  const getPage = (key: string) => Math.max(1, Number(params.get(key)) || 1);
  const jobsPage = getPage("jobsPage"), requestsPage = getPage("requestsPage"), ledgerPage = getPage("ledgerPage"), dealsPage = getPage("dealsPage");
  const rows = (pageNumber: number, total: number) => Array.from({ length: Math.max(0, Math.min(25, total - (pageNumber - 1) * 25)) }, (_, i) => (pageNumber - 1) * 25 + i + 1);
  if (view === "editor") return {
    view, user: person,
    totals: { jobsAll: empty ? 0 : 51, marketplaceJobs: empty ? 0 : 35, orgVideos: empty ? 0 : 12, legacyJobs: empty ? 0 : 4,
      earnedCents: empty ? 0 : 124950, recordedCents: empty ? 0 : 82600, providerPaidCents: empty ? 0 : 22400,
      failedSendCents: empty ? 0 : 7900, forfeitedCents: 0, withdrawalRequestedCents: empty ? 0 : 40500,
      withdrawalSettledCents: empty ? 0 : 12000, withdrawalCancelledCents: 0, outstandingCents: empty ? 0 : 70600,
      reservedCents: empty ? 0 : 40500, availableCents: empty ? 0 : 30100 },
    jobs: page(rows(jobsPage, empty ? 0 : 51).map((n) => ({ id: `job-${n}`, source: n % 3 === 0 ? "org" : "marketplace", status: "DONE", title: n % 3 === 0 ? `Community edit: very long campaign name and deliverable ${n}` : `Lifestyle cut for late summer campaign ${n}`, creatorUserId: n % 7 === 0 ? null : `creator-${n}`, creatorName: n % 7 === 0 ? null : n % 2 === 0 ? "Maya Chen" : "Alexandra Rivera-Washington", orgId: n % 3 === 0 ? "community-org" : null, at: date, earningCents: n % 3 === 0 ? null : 2250, earningStatus: n % 3 === 0 ? null : "RECORDED" })), empty ? 0 : 51, jobsPage),
    withdrawals: page(rows(requestsPage, empty ? 0 : 27).map((n) => ({ id: `request-${n}`, status: n === 1 ? "REQUESTED" : "SETTLED", amountCents: 7500, requestedAt: date, settledAt: n === 1 ? null : date, cancelledAt: null, payoutMethod: "PAYPAL", paypalEmailMasked: "a***@example.com" })), empty ? 0 : 27, requestsPage),
    orgPayNote: "Community rates are current settings; historical delivery-time cash amounts were not recorded.",
  };
  return {
    view, user: person,
    credits: { balanceCredits: empty ? 0 : 42.5, derivedBalanceCredits: empty ? 0 : 42.5, inSync: true, grossUsedCredits: empty ? 0 : 88, refundedCredits: empty ? 0 : 5.5, netUsedCredits: empty ? 0 : 82.5,
      byPurpose: empty ? [] : [{ purpose: "EDITING", grossUsedCredits: 48, refundedCredits: 2, netUsedCredits: 46 }, { purpose: "PREMIUM_POST", grossUsedCredits: 32, refundedCredits: 3.5, netUsedCredits: 28.5 }, { purpose: "BOOSTED_CAMPAIGN", grossUsedCredits: 8, refundedCredits: 0, netUsedCredits: 8 }] },
    ledger: page(rows(ledgerPage, empty ? 0 : 52).map((n) => ({ id: `ledger-${n}`, type: n % 4 === 0 ? "REFUND" : "SPEND", action: n % 4 === 0 ? "EDITING" : "PREMIUM_POST", amountCredits: n % 4 === 0 ? 1.5 : -2, balanceAfterCredits: 42.5, refType: "POST", refId: `post_${n}_long_reference`, createdAt: date })), empty ? 0 : 52, ledgerPage),
    boosted: { dealCount: empty ? 0 : 7, activeAccountCount: empty ? 0 : 11 },
    deals: page(rows(dealsPage, empty ? 0 : 27).map((n) => ({ id: `deal-${n}`, name: `Long campaign and product name for visual layout check ${n}`, fulfilment: n % 2 ? "BOOSTED" : "CREATOR_POSTED", archived: n > 20, boostedAt: n % 2 ? date : null, activeAccountCount: n % 2 ? 2 : 0 })), empty ? 0 : 27, dealsPage),
  };
}

export function AdminPersonProfilesHarness({ view, state, dark, tab }: { view: "creator" | "editor"; state: "ready" | "empty" | "error"; dark: boolean; tab: string | null }) {
  const [open, setOpen] = useState(true);
  const [mockReady, setMockReady] = useState(false);
  useEffect(() => {
    const wasDark = document.documentElement.classList.contains("dark");
    document.documentElement.classList.toggle("dark", dark);
    return () => { document.documentElement.classList.toggle("dark", wasDark); };
  }, [dark]);
  useEffect(() => {
    const allowed = view === "editor" ? ["jobs", "requests", "account"] : ["usage", "ledger", "deals"];
    if (!tab || !allowed.includes(tab)) return;
    const select = () => {
      const target = document.getElementById(`profile-tab-${tab}`);
      if (!target || target.getAttribute("aria-selected") === "true") return Boolean(target);
      target.click();
      return true;
    };
    if (select()) return;
    const observer = new MutationObserver(() => { if (select()) observer.disconnect(); });
    observer.observe(document.body, { childList: true, subtree: true });
    return () => observer.disconnect();
  }, [tab, view, open]);
  useEffect(() => {
    const originalFetch = window.fetch;
    window.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === "/api/admin/people/visual-person/account") {
        if (init?.method === "POST") return json(JSON.parse(String(init.body)).action === "email" ? { ok: true, emailedTo: person.email } : { ok: true, temporaryPassword: "fixture-Temp-9xQ2mK7vLp4R" });
        return json({ canResetPassword: true, account: {
          id: "cm1visualperson0000editor01", name: person.name, email: person.email, emailVerified: true, accountRole: "CREATOR", adminRole: "USER", adminGrantCount: 0,
          createdAt: date, passwordSet: state !== "empty", signInProviders: state === "empty" ? [] : ["google"], lastSignInAt: state === "empty" ? null : date, trustedDeviceCount: state === "empty" ? 0 : 2,
          sessionsRevokedAt: null, resetCodePending: false, resetLockedUntil: null, discord: state === "empty" ? null : { userId: "123", linkedAt: date },
          country: state === "empty" ? null : "US", locale: state === "empty" ? null : "en",
          editor: { status: "APPROVED", state: "active", globalScope: true, approvedAt: date, appliedAt: date, grantedAt: date, onboardingCompletedAt: date },
          payout: state === "empty" ? null : { method: "PAYPAL", emailMasked: "a***@example.com", usPerson: true }, taxForm: state === "empty" ? null : { formType: "W-9", status: "APPROVED" },
        } });
      }
      if (init?.method && init.method !== "GET") throw new Error("Fixture blocks mutations.");
      if (url.startsWith("/api/admin/people/visual-person?")) {
        if (state === "error") return json({ error: "Fixture: report temporarily unavailable." }, 503);
        return json(report(view, state === "empty", new URL(url, window.location.origin).searchParams));
      }
      if (url === "/api/admin/credits/visual-person") return json({ user: person, canHoldCredits: false, cannotHoldReason: "Fixture only", hasAccount: false, balanceCredits: 0, derivedBalanceCredits: 0, inSync: true, lifetimeGrantedCredits: 0, lifetimeSpentCredits: 0, status: "ACTIVE", currentCycleKey: null, entryCount: 0, entries: [], hasMore: false, confirmThresholdCredits: 100, maxAdjustmentCredits: 5000 });
      throw new Error(`Fixture blocks unexpected fetch: ${url}`);
    }) as typeof window.fetch;
    setMockReady(true);
    return () => { window.fetch = originalFetch; };
  }, [view, state]);
  return <div className={dark ? "dark" : undefined}>
    <div className="min-h-screen bg-[var(--background)] p-4 text-themed">
      <p className="text-xs font-semibold uppercase tracking-wide">Development fixture · fake data only · {view} · {state} · {tab || "default tab"}</p>
      <button className="mt-3 underline" onClick={() => setOpen(true)}>Open profile sheet</button>
      {mockReady && <AdminPersonSheet person={open ? person : null} view={view} onClose={() => setOpen(false)} />}
    </div>
  </div>;
}
