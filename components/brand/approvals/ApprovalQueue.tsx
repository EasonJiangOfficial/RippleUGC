"use client";

/**
 * ApprovalQueue — the on-site approval queue surface (Auto Feedback).
 *
 * Lists every PENDING_APPROVAL post for the brand from GET /api/brand/approval
 * and lets the brand owner/manager Approve (POST /api/posts/[id]/approve) or
 * Reject (POST /api/posts/[id]/reject, optional reason). Each decision drops the
 * card OPTIMISTICALLY, toasts the outcome, and re-fetches to reconcile with the
 * server (a 409 — another team member already decided — restores the list via
 * the refetch and surfaces a warning). Renders a loading spinner, an empty
 * state, and an error state with a retry.
 *
 * This surface lives under /brand/* which is brand-only by construction and
 * unreachable while impersonating (the brand leader browsing as a creator is on
 * /dashboard, not /brand/*). No extra impersonation guard is required here.
 */

import { useCallback, useEffect, useState } from "react";
import { Inbox, AlertCircle, ShieldCheck } from "lucide-react";
import { Spinner } from "@/components/ui/Spinner";
import { Button } from "@/components/ui/Button";
import { useToast } from "@/lib/toast-context";
import { ApprovalCard } from "@/components/brand/approvals/ApprovalCard";
import {
  approvalCreatorName,
  type ApprovalQueuePost,
} from "@/lib/approval/queue-types";

type LoadState = "loading" | "ready" | "error";

export function ApprovalQueue() {
  const toast = useToast();
  const [posts, setPosts] = useState<ApprovalQueuePost[]>([]);
  const [state, setState] = useState<LoadState>("loading");

  const fetchQueue = useCallback(async () => {
    try {
      const res = await fetch("/api/brand/approval", { cache: "no-store" });
      if (!res.ok) throw new Error("Failed to load approval queue");
      const data = (await res.json()) as ApprovalQueuePost[];
      setPosts(Array.isArray(data) ? data : []);
      setState("ready");
    } catch {
      setState("error");
    }
  }, []);

  useEffect(() => {
    void fetchQueue();
  }, [fetchQueue]);

  /** Optimistically drop a post, run the decision call, then reconcile. */
  const decide = useCallback(
    async (
      postId: string,
      endpoint: "approve" | "reject",
      body: Record<string, unknown> | undefined,
      successMsg: string,
    ) => {
      const removed = posts.find((p) => p.id === postId) ?? null;
      // Optimistic drop.
      setPosts((prev) => prev.filter((p) => p.id !== postId));
      try {
        const res = await fetch(`/api/posts/${postId}/${endpoint}`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body ?? {}),
        });
        if (!res.ok) {
          // 409 = another team member already decided this post; the refetch
          // below reconciles the list (the row is simply gone server-side).
          if (res.status === 409) {
            toast.warning("That post was already decided by someone else.");
          } else {
            // Restore the optimistic drop on a real failure so the brand can retry.
            if (removed) setPosts((prev) => [removed, ...prev]);
            const data = await res.json().catch(() => ({}));
            const msg =
              typeof data?.error === "string" ? data.error : "Action failed";
            toast.error(msg);
            return;
          }
        } else {
          toast.success(successMsg);
        }
      } catch {
        if (removed) setPosts((prev) => [removed, ...prev]);
        toast.error("Network error. Please try again.");
        return;
      }
      // Reconcile with the server (handles 409s + concurrent submissions).
      void fetchQueue();
    },
    [posts, toast, fetchQueue],
  );

  const handleApprove = useCallback(
    async (postId: string) => {
      const name = posts.find((p) => p.id === postId);
      await decide(
        postId,
        "approve",
        undefined,
        `Approved${name ? ` ${approvalCreatorName(name)}'s post` : ""}. It will publish as scheduled.`,
      );
    },
    [decide, posts],
  );

  const handleReject = useCallback(
    async (postId: string, reason: string) => {
      await decide(
        postId,
        "reject",
        reason ? { reason } : {},
        "Post rejected. The creator has been notified.",
      );
    },
    [decide],
  );

  if (state === "loading") {
    return (
      <div className="flex h-[40vh] items-center justify-center">
        <Spinner size="lg" />
      </div>
    );
  }

  if (state === "error") {
    return (
      <div className="surface-card border border-themed rounded-2xl p-10 flex flex-col items-center justify-center text-center gap-3">
        <AlertCircle className="w-8 h-8 text-[var(--color-danger)]" />
        <p className="text-sm text-themed-muted">
          Couldn&apos;t load the approval queue.
        </p>
        <Button variant="secondary" size="sm" onClick={() => { setState("loading"); void fetchQueue(); }}>
          Retry
        </Button>
      </div>
    );
  }

  if (posts.length === 0) {
    return (
      <div
        data-testid="approval-empty"
        className="surface-card border border-themed rounded-2xl p-12 flex flex-col items-center justify-center text-center gap-3"
      >
        <div className="flex h-14 w-14 items-center justify-center rounded-2xl bg-[color-mix(in_srgb,var(--color-success)_12%,transparent)] text-[var(--color-success)]">
          <ShieldCheck className="w-7 h-7" />
        </div>
        <h2 className="text-base font-semibold text-themed">All caught up</h2>
        <p className="text-sm text-themed-muted max-w-sm">
          No posts are waiting for approval. When a creator submits a post to a
          campaign with on-site approval enabled, it will appear here for you to
          review before it publishes.
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <div className="flex items-center gap-2 text-sm text-themed-muted">
        <Inbox className="w-4 h-4" />
        <span>
          {posts.length} post{posts.length === 1 ? "" : "s"} awaiting your review
        </span>
      </div>
      {posts.map((post) => (
        <ApprovalCard
          key={post.id}
          post={post}
          onApprove={handleApprove}
          onReject={handleReject}
        />
      ))}
    </div>
  );
}
