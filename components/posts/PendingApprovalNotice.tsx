import Link from "next/link";
import { Card } from "@/components/shadcn/card";

/** Navigation only. The planner and server retain final-footage, ownership,
 * plan and credit checks; this notice never releases a post itself. */
export function PendingApprovalNotice({ post }: { post: {
  id: string;
  status: string;
  approvalReady?: boolean;
  creatorRequireApproval?: boolean | null;
  campaign?: { brandId?: string | null } | null;
} }) {
  if (post.status !== "PENDING_APPROVAL") return null;
  const ready = post.approvalReady === true;
  const selfHeld = post.creatorRequireApproval === true && !post.campaign?.brandId;
  const message = !ready
    ? "Approval is waiting for the final video. Open the planner to check the footage and editing status."
    : selfHeld
      ? "Your final video is ready for review. Open it in the planner to approve and schedule it."
      : post.campaign?.brandId
        ? "This video is waiting for your brand’s review. Open the planner to see its review status."
        : "This video is waiting for review. Open the planner to see its review status.";
  return (
    <Card className="mb-6 flex flex-col gap-4 p-4 sm:flex-row sm:items-center sm:justify-between" data-testid="pending-approval-notice">
      <div className="min-w-0">
        <h2 className="text-sm font-semibold text-[var(--text-primary)]">Waiting for approval</h2>
        <p className="mt-1 text-sm leading-relaxed text-[var(--text-muted)]">{message}</p>
      </div>
      <Link
        href={`/posts/create?tab=planner&post=${encodeURIComponent(post.id)}`}
        className="inline-flex min-h-9 shrink-0 items-center justify-center rounded-lg border border-[var(--border)] px-3 text-sm font-semibold text-[var(--text-primary)] hover:bg-[var(--surface-secondary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]"
      >
        Open in planner
      </Link>
    </Card>
  );
}
