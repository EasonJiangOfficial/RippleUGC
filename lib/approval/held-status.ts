/**
 * Client-safe "held for approval" presentation helpers (Auto Feedback UI).
 *
 * Pure values only — NO server imports (no Prisma, no next/server). Both the
 * planner row (PostPlannerTable) and the standalone PostCard import these so the
 * "Pending approval" pill copy + themed (dark-mode-correct) classes live in ONE
 * place. The pill is a READ-ONLY signal: a held post (PostStatus.PENDING_APPROVAL)
 * is awaiting the brand's decision in the on-site queue; the creator can still
 * move it among creative phases (the foundation governs the status itself).
 *
 * Dark-mode: the badge uses amber tokens with explicit `dark:` text variants —
 * never a raw white panel or an opacity-on-hex (`bg-[#fff]/NN`) bug.
 */

/** The single PostStatus value that means "held, awaiting brand approval". */
export const PENDING_APPROVAL_STATUS = "PENDING_APPROVAL" as const;

/** Human label shown on the held-status pill. */
export const PENDING_APPROVAL_LABEL = "Pending approval" as const;

/** True when a post is held awaiting the brand's approve/reject decision. */
export function isPendingApproval(status: string | null | undefined): boolean {
  return status === PENDING_APPROVAL_STATUS;
}

/**
 * Themed badge classes for the held-status pill. Amber tone (matches the
 * "Feedback"/warning family), dark-mode-correct via explicit `dark:` variants.
 * `size` controls the compact planner-row pill vs the larger card badge.
 */
export function pendingApprovalPillClasses(size: "sm" | "md" = "sm"): string {
  const sizing =
    size === "sm"
      ? "px-2 py-0.5 text-[10px] gap-1"
      : "px-2.5 py-0.5 text-xs gap-1.5";
  return `inline-flex items-center rounded-md font-medium ${sizing} bg-amber-500/15 text-amber-700 dark:bg-amber-500/20 dark:text-amber-300`;
}
