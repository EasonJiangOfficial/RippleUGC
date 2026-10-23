"use client";

/**
 * VaApprovalQueue — the approval surface for `/va/approvals` (Ultra Inc 4,
 * plan §3 Phase 1). Fetches the VA's PENDING_APPROVAL videos across their
 * assigned creators (brand-sponsored or not — Ultra is Ripple's own creator
 * offer), renders a VaBrandApprovalCard per row, and owns the network calls +
 * optimistic drop on a decision. MONEY-FREE.
 */

import { useCallback, useEffect, useState } from "react";
import { Inbox, AlertCircle, ClipboardCheck } from "lucide-react";
import { EmptyState } from "@/components/ui/EmptyState";
import { PageHeader } from "@/components/ui/PageHeader";
import { Spinner } from "@/components/ui/Spinner";
import { VaBrandApprovalCard } from "@/components/va/VaBrandApprovalCard";
import type { VaApprovalQueueRow } from "@/lib/va/approval-queue";

type LoadState = "loading" | "ready" | "error";

async function postDecision(
  postId: string,
  body: { action: "SENT" | "APPROVED" | "NEEDS_CHANGES"; note?: string },
): Promise<void> {
  const res = await fetch(`/api/va/posts/${postId}/brand-decision`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    const data = (await res.json().catch(() => null)) as { error?: string } | null;
    throw new Error(data?.error ?? "Something went wrong. Please try again.");
  }
}

export function VaApprovalQueue() {
  const [rows, setRows] = useState<readonly VaApprovalQueueRow[]>([]);
  const [state, setState] = useState<LoadState>("loading");
  const [actionError, setActionError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setState("loading");
    try {
      const res = await fetch("/api/va/approvals", { cache: "no-store" });
      if (!res.ok) throw new Error("Failed to load the approval queue.");
      const data = (await res.json()) as { posts: VaApprovalQueueRow[] };
      setRows(data.posts);
      setState("ready");
    } catch {
      setState("error");
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const drop = useCallback((postId: string) => {
    setRows((prev) => prev.filter((r) => r.id !== postId));
  }, []);

  const handleApprove = useCallback(
    async (postId: string) => {
      setActionError(null);
      try {
        await postDecision(postId, { action: "APPROVED" });
        drop(postId);
      } catch (err) {
        setActionError(err instanceof Error ? err.message : "Approval failed.");
      }
    },
    [drop],
  );

  const handleNeedsChanges = useCallback(
    async (postId: string, note: string) => {
      setActionError(null);
      try {
        await postDecision(postId, { action: "NEEDS_CHANGES", note: note || undefined });
        drop(postId);
      } catch (err) {
        setActionError(err instanceof Error ? err.message : "Revision request failed.");
      }
    },
    [drop],
  );

  const handleSendToBrand = useCallback(async (postId: string) => {
    setActionError(null);
    try {
      await postDecision(postId, { action: "SENT" });
      // Optimistically stamp so the card flips to the "Sent" state.
      setRows((prev) =>
        prev.map((r) =>
          r.id === postId ? { ...r, vaSentToBrandAt: new Date().toISOString() } : r,
        ),
      );
    } catch (err) {
      setActionError(err instanceof Error ? err.message : "Could not mark as sent.");
    }
  }, []);

  return (
    <div className="mx-auto w-full max-w-3xl px-4 py-6 sm:px-6">
      <header className="mb-5">
        <h1 className="text-body-sm text-themed">Approvals</h1>
        <p className="mt-1 text-sm text-themed-muted">
          Review each day&apos;s cut from your creators. Approving schedules the
          post; needs-changes sends it back to the editor. For brand-sponsored
          posts you can also share the cut to the brand first.
        </p>
      </header>

      {actionError && (
        <div
          role="alert"
          className="mb-4 flex items-start gap-2 rounded-xl border border-[color-mix(in_srgb,var(--color-danger)_30%,transparent)] bg-[color-mix(in_srgb,var(--color-danger)_12%,transparent)] px-3 py-2 text-sm text-[var(--color-danger)]"
        >
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
          <span>{actionError}</span>
        </div>
      )}

      {state === "loading" && (
        <div className="flex justify-center py-16">
          <Spinner />
        </div>
      )}

      {state === "error" && (
        <div className="flex flex-col items-center gap-3 py-16 text-center text-themed-muted">
          <AlertCircle className="h-8 w-8 text-themed-dim" />
          <p className="text-body-sm">Couldn&apos;t load the approval queue.</p>
          <button
            type="button"
            onClick={() => void load()}
            className="text-sm font-medium text-[var(--color-primary)] hover:underline"
          >
            Try again
          </button>
        </div>
      )}

      {state === "ready" && rows.length === 0 && (
        <EmptyState
          icon={Inbox}
          title="Nothing waiting on you"
          description="No videos waiting for brand approval right now."
        />
      )}

      {state === "ready" && rows.length > 0 && (
        <div className="flex flex-col gap-4">
          {rows.map((post) => (
            <VaBrandApprovalCard
              key={post.id}
              post={post}
              onApprove={handleApprove}
              onNeedsChanges={handleNeedsChanges}
              onSendToBrand={handleSendToBrand}
            />
          ))}
        </div>
      )}
    </div>
  );
}
