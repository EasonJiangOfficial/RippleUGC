"use client";

/**
 * /community/approvals — the on-site approval queue for a COMMUNITY org.
 *
 * A byte-for-byte mirror of /brand/approvals, and it exists because the brand
 * page is UNREACHABLE for a community leader: the /brand/* layout bounces them
 * (`sessionHasBrandAccess` returns false for `orgType === "COMMUNITY"`,
 * lib/team/workspace.ts), so they were redirected to /community/dashboard.
 *
 * Nothing else was missing. `GET /api/brand/approval` selects on
 * `{ status: PENDING_APPROVAL, campaign: { brandId } }` with NO orgType test,
 * and `requireOrgSession` resolves a community org fine — the APIs have always
 * served community leaders. Only the PAGE was brand-gated.
 *
 * That gap did not matter while a community campaign could never produce a
 * held post (`postNeedsApproval` returns false for COMMUNITY by design). It
 * matters now: accepting an editor's delivered cut holds the post for ANY org,
 * community included (owner 2026-08-19), so those rows need a surface.
 *
 * The /community/* layout already guards access and is unreachable while
 * impersonating, so this page needs no guard of its own. All data + decisions
 * live in <ApprovalQueue/>.
 */

import { ClipboardCheck } from "lucide-react";
import { ApprovalQueue } from "@/components/brand/approvals/ApprovalQueue";

export default function CommunityApprovalsPage() {
  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold tracking-tight text-themed flex items-center gap-2">
          <ClipboardCheck className="h-6 w-6 text-blue-600 dark:text-blue-400" />
          Post{" "}
          <span className="font-display italic text-blue-600 dark:text-blue-400">
            approvals
          </span>
        </h1>
        <p className="mt-1 text-sm text-themed-muted">
          Review and approve creator posts before they publish. Held posts come
          from your campaigns, including edited cuts a creator just accepted.
        </p>
      </div>

      <ApprovalQueue />
    </div>
  );
}
