"use client";

/**
 * RemoveCreatorDialog — shared confirm dialog for removing a creator/member from
 * an org roster, used by BOTH the brand creators leaderboard and the community
 * members page. Wraps the generic `Modal` with destructive-action copy and a
 * loading-aware "Remove" button.
 *
 * Client-safe: imports only React / lucide + the client `Modal`/`Button` — never
 * the `@/lib/community` server barrel (which would drag Prisma into the bundle).
 *
 * The dialog only confirms intent; the caller owns the actual DELETE request,
 * optimistic update, toast, and refetch (so the brand vs community endpoint
 * difference stays in the page).
 */
import { AlertTriangle } from "lucide-react";
import { Modal } from "@/components/ui/Modal";
import { Button } from "@/components/ui/Button";

interface RemoveCreatorDialogProps {
  /** Whether the dialog is open. */
  open: boolean;
  /** Display name of the creator/member being removed (for the copy). */
  creatorName: string;
  /** Word for a roster entry — "creator" (brand) or "member" (community). */
  noun?: string;
  /** True while the DELETE request is in flight (button shows a spinner). */
  isRemoving: boolean;
  /** Confirm the removal. */
  onConfirm: () => void;
  /** Dismiss without removing. */
  onClose: () => void;
}

export function RemoveCreatorDialog({
  open,
  creatorName,
  noun = "creator",
  isRemoving,
  onConfirm,
  onClose,
}: RemoveCreatorDialogProps) {
  return (
    <Modal
      isOpen={open}
      // Block dismissal while the request is in flight so the user can't
      // half-close mid-remove.
      onClose={isRemoving ? () => {} : onClose}
      title={`Remove ${noun}?`}
    >
      <div className="space-y-5">
        <div className="flex gap-3">
          <div className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-[color-mix(in_srgb,var(--color-danger)_12%,transparent)] text-[var(--color-danger)]">
            <AlertTriangle className="h-5 w-5" />
          </div>
          <p className="text-sm leading-relaxed text-themed-muted">
            Remove{" "}
            <span className="font-semibold text-themed">{creatorName}</span> from
            your roster? Their connected accounts will be detached so their views
            and earnings stop counting toward your program. Their own account and
            posts are kept. You can undo this by re-inviting them.
          </p>
        </div>

        <div className="flex justify-end gap-3">
          <Button
            variant="secondary"
            size="sm"
            onClick={onClose}
            disabled={isRemoving}
          >
            Cancel
          </Button>
          <Button
            variant="danger"
            size="sm"
            onClick={onConfirm}
            isLoading={isRemoving}
          >
            Remove
          </Button>
        </div>
      </div>
    </Modal>
  );
}
