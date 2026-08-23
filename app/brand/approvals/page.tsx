"use client";

/**
 * /brand/approvals — the on-site approval queue page (Auto Feedback).
 *
 * Brand owner / manager only. The /brand/* layout already bounces non-brand and
 * COMMUNITY-org users away and is unreachable while impersonating, so this page
 * needs no extra guard. All data + decisions live in <ApprovalQueue/>.
 */

import { ClipboardCheck } from "lucide-react";
import { ApprovalQueue } from "@/components/brand/approvals/ApprovalQueue";

export default function BrandApprovalsPage() {
  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold tracking-tight text-themed flex items-center gap-2">
          <ClipboardCheck className="h-6 w-6 text-[var(--color-primary)]" />
          Post{" "}
          <span className="font-display italic text-[var(--color-primary)]">
            approvals
          </span>
        </h1>
        <p className="mt-1 text-sm text-themed-muted">
          Review and approve creator posts before they publish. Held posts come
          from campaigns where you&apos;ve enabled approval.
        </p>
      </div>

      <ApprovalQueue />
    </div>
  );
}
