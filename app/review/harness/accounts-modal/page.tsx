"use client";

import { notFound } from "next/navigation";
import { AccountsModal } from "@/components/posts/AccountsModal";

/**
 * Visual-verification harness — the "Your accounts" modal, opened.
 *
 * Data comes from the real `/api/accounts` fetch inside AccountsContent, so a
 * Playwright run can `page.route()` the owner's worst case (a long handle, a
 * "Needs Reconnect" badge, and both Reconnect + Disconnect buttons) into it
 * without a login.
 *
 * Gated out of production builds: this route only renders under `next dev`.
 */
export default function AccountsModalHarness() {
  if (process.env.NODE_ENV === "production") notFound();

  return (
    <div className="min-h-screen bg-[var(--background)]">
      <AccountsModal open onClose={() => {}} roadmapSteps={[]} />
    </div>
  );
}
