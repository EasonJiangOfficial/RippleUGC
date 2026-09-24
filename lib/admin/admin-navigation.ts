import type { AdminTab } from "./admin-tabs";

export type AdminSectionId = "overview" | "people" | "work" | "money" | "platform";
export interface AdminDestination { id: AdminTab; label: string; group?: string }
export interface AdminSection { id: AdminSectionId; label: string; tabs: readonly AdminDestination[] }

/** Presentation only: the URL and grant registry continue to use the original slugs. */
export const ADMIN_SECTIONS: readonly AdminSection[] = [
  { id: "overview", label: "Overview", tabs: [{ id: "stats", label: "Overview" }] },
  { id: "people", label: "People", tabs: [
    { id: "manage", label: "People & creators" }, { id: "editors", label: "Editors" },
  ] },
  { id: "work", label: "Work", tabs: [
    { id: "campaigns", label: "UGC deals" }, { id: "boosted-accounts", label: "Boosted accounts" },
    { id: "partner-calls", label: "Partner calls" }, { id: "edit-jobs", label: "Edit jobs" },
  ] },
  { id: "money", label: "Money", tabs: [
    { id: "costs", label: "Costs" }, { id: "credit-calculator", label: "Credit calculator" },
    { id: "invoices", label: "Invoices" }, { id: "escrow", label: "Escrow" },
    { id: "referrals", label: "Referrals" },
  ] },
  { id: "platform", label: "Platform", tabs: [
    { id: "system-health", label: "System health" }, { id: "admins", label: "Admins" },
    { id: "settings", label: "Settings" }, { id: "inspiration-content", label: "Inspiration", group: "Content & training" },
    { id: "portfolio-builder", label: "Portfolio builder", group: "Content & training" },
    { id: "editor-course", label: "Editor course", group: "Content & training" },
    { id: "editor-roadmap", label: "Editor roadmap", group: "Content & training" },
    { id: "creator-roadmap", label: "Creator roadmap", group: "Content & training" },
    { id: "editor-resources", label: "Editor resources", group: "Content & training" },
  ] },
];

export function sectionForTab(tab: AdminTab): AdminSection | undefined {
  return ADMIN_SECTIONS.find((section) => section.tabs.some((destination) => destination.id === tab));
}

export function visibleAdminSections(allowedTabs: readonly AdminTab[], portfolioEnabled: boolean): AdminSection[] {
  const allowed = new Set(allowedTabs);
  return ADMIN_SECTIONS.map((section) => ({
    ...section,
    tabs: section.tabs.filter((tab) => allowed.has(tab.id) && (tab.id !== "portfolio-builder" || portfolioEnabled)),
  })).filter((section) => section.tabs.length > 0);
}
