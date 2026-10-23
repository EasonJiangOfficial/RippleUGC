import { notFound } from "next/navigation";
import { SettingsApprovalDefault } from "@/e2e/visual/harness-components/SettingsApprovalDefault";

/**
 * Visual-verification harness — Settings -> My planner, the REAL
 * `MyDashboardVisibilityCard` with its "Require approval by default" row
 * (owner 2026-10-23). Open it with `#require-approval-default` to see the deep
 * link every "Require approval before publishing" switch carries land on the
 * row and focus its switch. PATCH /api/user/profile is stubbed in the browser.
 *
 * Gated out of production builds.
 */
export default function SettingsApprovalDefaultHarnessPage() {
  if (process.env.NODE_ENV === "production") notFound();
  return <SettingsApprovalDefault />;
}
