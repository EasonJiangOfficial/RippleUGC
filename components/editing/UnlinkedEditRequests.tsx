"use client";
import { useEffect, useState } from "react";
import Link from "next/link";
import { useEditorT } from "@/lib/i18n/useEditorLocale";
import { Button } from "@/components/ui/Button";
import type { CreatorRequestDto } from "@/components/editing/edit-request-dto";

export function UnlinkedEditRequests() {
  const t = useEditorT("marketplace");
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
    <p>{t("creatorRequest.listError")}</p>
    <Button variant="secondary" size="sm" onClick={() => setRetry((value) => value + 1)}>{t("creatorRequest.retry")}</Button>
  </section>;
  if (!requests.length) return null;
  return <section className="mt-6 space-y-3" aria-labelledby="unlinked-edit-requests-heading">
    <h2 id="unlinked-edit-requests-heading" className="text-lg font-semibold text-themed">{t("creatorRequest.listTitle")}</h2>
    <p className="text-body-sm text-themed-muted">{t("creatorRequest.listHelp")}</p>
    <ul className="divide-y divide-themed border border-themed">
      {requests.map((request) => <li key={request.id}>
        <Link href={`/editing/requests/${encodeURIComponent(request.id)}`} className="flex min-h-11 flex-col items-start gap-1 p-3 sm:flex-row sm:items-center sm:justify-between sm:gap-4 text-body-sm text-themed hover:bg-[var(--surface)]">
          <span className="min-w-0 break-words">{request.title || request.caption || t("creatorRequest.title")}</span>
          <span className="shrink-0 text-caption text-themed-muted">{t(`creatorRequest.${request.state}`)}</span>
        </Link>
      </li>)}
    </ul>
    {requests.length >= 100 ? <p className="text-caption text-themed-muted">{t("creatorRequest.listLimit")}</p> : null}
  </section>;
}
