"use client";

/**
 * FeedbackReceivedList — the creator "Feedback Received" surface (redesign
 * Phase 1). Fetches GET /api/creator/feedback and renders every rejection +
 * VA revision-request note addressed to the signed-in creator, newest first.
 *
 * Mirrors the loading/empty/error state conventions of
 * components/brand/approvals/ApprovalQueue.tsx (the brand-side sibling this
 * page is a creator-facing mirror of) and the "Brand feedback" / "Ripple team
 * feedback" heading split of components/posts/BrandFeedbackCard.tsx.
 */
import { useCallback, useEffect, useState } from "react";
import { format, parseISO } from "date-fns";
import { AlertCircle, Inbox, MessageSquare, RotateCcw, XCircle } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { RippleLoader } from "@/components/shadcn/ripple-loader";
import { cn } from "@/lib/utils";
import type { CreatorFeedbackItem } from "@/lib/creator/feedback";

type LoadState = "loading" | "ready" | "error";

function safeDate(iso: string): string {
  try {
    return format(parseISO(iso), "MMM d, yyyy 'at' h:mm a");
  } catch {
    return iso;
  }
}

export function FeedbackReceivedList() {
  const [items, setItems] = useState<CreatorFeedbackItem[]>([]);
  const [state, setState] = useState<LoadState>("loading");

  const fetchFeedback = useCallback(async () => {
    setState("loading");
    try {
      const res = await fetch("/api/creator/feedback", { cache: "no-store" });
      if (!res.ok) throw new Error("Failed to load feedback");
      const data = (await res.json()) as { items?: CreatorFeedbackItem[] };
      setItems(Array.isArray(data.items) ? data.items : []);
      setState("ready");
    } catch {
      setState("error");
    }
  }, []);

  useEffect(() => {
    void fetchFeedback();
  }, [fetchFeedback]);

  if (state === "loading") {
    return (
      <div className="flex h-[40vh] items-center justify-center">
        <RippleLoader variant="inline" />
      </div>
    );
  }

  if (state === "error") {
    return (
      <div className="surface-card border border-themed rounded-2xl p-10 flex flex-col items-center justify-center text-center gap-3">
        <AlertCircle className="w-8 h-8 text-red-500" />
        <p className="text-sm text-themed-muted">Couldn&apos;t load your feedback.</p>
        <Button variant="secondary" size="sm" onClick={() => void fetchFeedback()}>
          Retry
        </Button>
      </div>
    );
  }

  if (items.length === 0) {
    return (
      <div
        data-testid="feedback-empty"
        className="surface-card border border-themed rounded-2xl p-12 flex flex-col items-center justify-center text-center gap-3"
      >
        <div className="flex h-14 w-14 items-center justify-center rounded-2xl bg-blue-500/15 text-blue-600 dark:text-blue-300">
          <Inbox className="w-7 h-7" />
        </div>
        <h2 className="text-base font-semibold text-themed">No feedback yet</h2>
        <p className="text-sm text-themed-muted max-w-sm">
          When a brand rejects a post or an editor sends one back for changes,
          it will show up here.
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <div className="flex items-center gap-2 text-sm text-themed-muted">
        <MessageSquare className="w-4 h-4" />
        <span>
          {items.length} feedback item{items.length === 1 ? "" : "s"}
        </span>
      </div>
      {items.map((item) => (
        <FeedbackCard key={item.id} item={item} />
      ))}
    </div>
  );
}

function FeedbackCard({ item }: { item: CreatorFeedbackItem }) {
  const isRejection = item.type === "REJECTION";
  const source = item.isBrandSponsored ? "Brand" : "Ripple team";
  const heading = isRejection
    ? `${source} feedback — rejected`
    : `${source} feedback — changes requested`;

  return (
    <div
      data-testid="feedback-card"
      className={cn(
        "surface-card border rounded-xl p-4 space-y-2",
        isRejection
          ? "border-red-500/30 bg-red-500/10"
          : "border-amber-500/30 bg-amber-500/10",
      )}
    >
      <div className="flex items-center gap-2 text-sm font-medium text-themed">
        {isRejection ? (
          <XCircle className="w-4 h-4 text-red-500 shrink-0" />
        ) : (
          <RotateCcw className="w-4 h-4 text-amber-500 shrink-0" />
        )}
        <span>{heading}</span>
      </div>
      {item.campaignName && (
        <p className="text-xs text-themed-muted">{item.campaignName}</p>
      )}
      {item.postDescription && (
        <p className="text-sm text-themed line-clamp-2">{item.postDescription}</p>
      )}
      <p className="text-sm text-themed">{item.message ?? "No reason provided"}</p>
      <p className="text-xs text-themed-muted">
        {item.authorName ? `${item.authorName} · ` : ""}
        {safeDate(item.createdAt)}
      </p>
    </div>
  );
}
