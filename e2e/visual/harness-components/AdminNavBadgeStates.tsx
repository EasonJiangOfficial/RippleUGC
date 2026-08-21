"use client";

/**
 * The System Health tab badge, in every state it can be in.
 *
 * Fidelity level 3 from `e2e/visual/README.md` — a REAL import of `AdminNav`,
 * so this cannot drift. AdminNav is props-in / callback-out with no fetch of
 * its own, so nothing needs stubbing.
 *
 * ═══ WHY THIS SURFACE EXISTS ═══════════════════════════════════════════════
 * The badge is the thing that failed. It only ever had two states: red (an
 * open CRITICAL or ERROR) and muted grey (everything else). A WARN therefore
 * silently incremented a grey number on a tab nobody opens — which is how
 * YT_DLP_PIN_STALE fired correctly for 18 days and reached nobody, and how
 * SCRAPE_PROVIDER_PAYMENT_REQUIRED was ignored for 422 occurrences.
 *
 * The fix adds a THIRD rung, amber, for a WARN that `lib/alerts/
 * persistent-warn.ts` judges non-transient. The point of the middle rung is
 * that it is NOT red: making every WARN red would put the badge permanently in
 * alarm and hide the real ones, which is the same failure in reverse.
 *
 * The four states below are what an operator has to be able to tell apart at a
 * glance, and they are unseeable in the real app without seeding SystemAlert
 * rows in four different shapes against a local database.
 */
import { useState } from "react";
import { AlertOctagon, BarChart3, Settings } from "lucide-react";
import { AdminNav, type AdminNavItem } from "@/app/admin/components/AdminNav";

interface State {
  readonly label: string;
  readonly note: string;
  readonly badge: number;
  readonly tone: AdminNavItem["badgeTone"];
}

/** The four states, in escalation order. */
const STATES: ReadonlyArray<State> = [
  {
    label: "Nothing wrong",
    note: "No open alerts. No badge at all.",
    badge: 0,
    tone: "muted",
  },
  {
    label: "Transient WARN",
    note: "Routine throttling / a saturated rotation the next tick drains. Counted, muted, deliberately quiet.",
    badge: 3,
    tone: "muted",
  },
  {
    label: "Escalated WARN",
    note: "Open past 72 h, or past 50 occurrences, and still firing. Something is quietly dead. Amber, not red.",
    badge: 4,
    tone: "warning",
  },
  {
    label: "CRITICAL",
    note: "An active failure. Red, exactly as today.",
    badge: 7,
    tone: "danger",
  },
];

function navItems(state: State): AdminNavItem[] {
  return [
    { id: "stats", label: "Stats", icon: BarChart3 },
    { id: "settings", label: "Settings", icon: Settings },
    {
      id: "system-health",
      label: "System Health",
      icon: AlertOctagon,
      badge: state.badge,
      badgeTone: state.tone,
    },
  ];
}

function Row({ state }: { readonly state: State }) {
  const [activeTab, setActiveTab] = useState<"stats">("stats");
  return (
    <div
      className="rounded-xl border border-[var(--glass-border)] bg-[var(--surface)] p-4"
      data-testid={`admin-nav-badge-${state.tone ?? "default"}-${state.badge}`}
    >
      <p className="mb-1 text-xs font-semibold text-themed">{state.label}</p>
      <p className="mb-3 text-xs text-themed-muted">{state.note}</p>
      <AdminNav
        items={navItems(state)}
        activeTab={activeTab}
        onSelect={() => setActiveTab("stats")}
      />
    </div>
  );
}

export function AdminNavBadgeStates() {
  return (
    <div className="space-y-4">
      {STATES.map((s) => (
        <Row key={s.label} state={s} />
      ))}
    </div>
  );
}
