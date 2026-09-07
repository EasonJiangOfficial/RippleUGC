"use client";
import { useEffect, useState } from "react";
import Link from "next/link";
import { Button } from "@/components/ui/Button";
import type { CreatorRequestDto } from "@/components/editing/edit-request-dto";
import { CREATOR_REQUEST_STATE_META } from "@/lib/editor/creator-request-state-meta";

export function UnlinkedEditRequests() {
  const [requests, setRequests] = useState<CreatorRequestDto[]>([]);
  const [error, setError] = useState(false);
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    void (async () => {
      try {
        const response = await fetch("/api/editing/requests?unlinkedOnly=true", { cache: "no-store", signal: controller.signal });
        if (!response.ok) throw new Error("Request list unavailable");
        const body = await response.json();
        if (!controller.signal.aborted) { setRequests(body.requests.filter((request: CreatorRequestDto) => request.scheduledPostId == null)); setError(false); }
      } catch {
        if (!controller.signal.aborted) { setRequests([]); setError(true); }
      }
    })();
    return () => controller.abort();
  }, [retry]);
  if (error) return <section className="mt-6 space-y-2 text-body-sm text-themed-muted" role="alert">
    <p>We couldn&apos;t load your other editor requests.</p>
    <Button variant="secondary" size="sm" onClick={() => setRetry((value) => value + 1)}>Try again</Button>
  </section>;
  if (!requests.length) return null;
  return <section className="mt-6 space-y-3" aria-labelledby="unlinked-edit-requests-heading">
    <h2 id="unlinked-edit-requests-heading" className="text-lg font-semibold text-themed">More editor requests</h2>
    <p className="text-body-sm text-themed-muted">Open a request to see your original notes and finished edit.</p>
    <ul className="divide-y divide-themed border border-themed">
      {requests.map((request) => <li key={request.id}>
        <Link href={`/editing/requests/${encodeURIComponent(request.id)}`} className="flex min-h-11 flex-col items-start gap-1 p-3 sm:flex-row sm:items-center sm:justify-between sm:gap-4 text-body-sm text-themed hover:bg-[var(--surface)]">
          <span className="min-w-0 break-words">{request.title || request.caption || "Editor request"}</span>
          <span className="shrink-0 text-caption text-themed-muted">{CREATOR_REQUEST_STATE_META[request.state].label}</span>
        </Link>
      </li>)}
    </ul>
    {requests.length >= 100 ? <p className="text-caption text-themed-muted">Showing your 100 latest requests here. Links to older requests still open their details.</p> : null}
  </section>;
}
