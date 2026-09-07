"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { Button } from "@/components/ui/Button";
import { CreatorRequestStatePanel } from "@/components/editing/PostEditRequestPanel";
import type { CreatorRequestDto } from "@/components/editing/edit-request-dto";
import { safeExternalHref } from "@/lib/planner/reference-video";
import { notifyCreditsChanged } from "@/components/credits/credits-changed";

type Detail = { request: CreatorRequestDto; campaigns: Array<{ id: string; name: string }>; canMutate: boolean };
export function CreatorEditRequestDetail({ requestId }: { requestId: string }) {
  return <DetailBody key={requestId} requestId={requestId} />;
}
function DetailBody({ requestId }: { requestId: string }) {
  const [data, setData] = useState<Detail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [campaignId, setCampaignId] = useState("");
  const [deliveryUrl, setDeliveryUrl] = useState<string | null>(null);
  const mounted = useRef(true);
  const inFlight = useRef(false);
  const currentRead = useRef<AbortController | null>(null);
  const endpoint = `/api/editing/requests/${encodeURIComponent(requestId)}`;
  const load = useCallback(async () => {
    if (!mounted.current) return;
    currentRead.current?.abort();
    const controller = new AbortController();
    currentRead.current = controller;
    try {
      const response = await fetch(`${endpoint}/detail`, { cache: "no-store", signal: controller.signal });
      const body = await response.json();
      if (!mounted.current || controller.signal.aborted) return;
      if (!response.ok) {
        setData(null); setDeliveryUrl(null);
        throw new Error(body.error ?? "Couldn't load this editor request.");
      }
      setData(body);
      setCampaignId((previous) => body.campaigns.some((campaign: { id: string }) => campaign.id === previous)
        ? previous : body.campaigns.some((campaign: { id: string }) => campaign.id === body.request.campaignId) ? body.request.campaignId : "");
      setError(null);
    } catch (cause) {
      if (mounted.current && !controller.signal.aborted) setError(cause instanceof Error ? cause.message : "Couldn't load this editor request.");
    } finally {
      if (mounted.current && !controller.signal.aborted) setLoading(false);
    }
  }, [endpoint]);
  useEffect(() => {
    mounted.current = true;
    void load();
    return () => { mounted.current = false; currentRead.current?.abort(); };
  }, [load]);

  const act = async (method: "DELETE" | "PATCH" | "POST", suffix = "", payload?: unknown) => {
    if (inFlight.current || !data?.canMutate) return;
    inFlight.current = true;
    setBusy(true);
    setError(null);
    try {
      const response = await fetch(`${endpoint}${suffix}`, { method,
        ...(payload === undefined ? {} : { headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) }) });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error ?? "That action couldn't be completed.");
      if (method === "DELETE") notifyCreditsChanged();
      if (!mounted.current) return;
      setDeliveryUrl(null);
      await load();
    } catch (cause) {
      if (mounted.current) setError(cause instanceof Error ? cause.message : "That action couldn't be completed.");
    } finally {
      inFlight.current = false;
      if (mounted.current) setBusy(false);
    }
  };
  const openDelivery = async () => {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    try {
      const response = await fetch(`${endpoint}/delivery`, { cache: "no-store" });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error ?? "Couldn't open the finished cut.");
      if (mounted.current) { setDeliveryUrl(body.url); setError(null); }
    } catch (cause) {
      if (mounted.current) setError(cause instanceof Error ? cause.message : "Couldn't open the finished cut.");
    } finally { inFlight.current = false; if (mounted.current) setBusy(false); }
  };
  const request = data?.request;
  const rawSnapshot = request?.referenceVideoSnapshot;
  const snapshot = rawSnapshot && typeof rawSnapshot === "object" ? rawSnapshot as Record<string, unknown> : null;
  const referenceHref = safeExternalHref(typeof snapshot?.postUrl === "string" ? snapshot.postUrl : typeof snapshot?.videoUrl === "string" ? snapshot.videoUrl : null);
  const referenceTitle = typeof snapshot?.title === "string" ? snapshot.title : null;
  return <main className="mx-auto w-full max-w-4xl space-y-5 px-4 py-6 sm:px-6">
    <Link href="/editing" className="text-caption text-themed-muted hover:text-themed">Back to editing</Link>
    <h1 className="text-2xl font-semibold text-themed break-words">{request?.title || "Editor request"}</h1>
    {loading ? <p role="status" className="text-body-sm text-themed-muted">Loading your request…</p> : null}
    {error ? <div role="alert" className="space-y-2 border border-themed p-4 text-body-sm text-themed">
      <p>{error}</p><Button variant="secondary" size="sm" onClick={() => void load()}>Try again</Button>
    </div> : null}
    {data && request ? <>
      {request.notes ? <section className="space-y-2"><h2 className="text-caption font-semibold text-themed">Your original notes</h2><p className="whitespace-pre-wrap break-words text-body-sm text-themed-muted">{request.notes}</p></section> : null}
      <section className="space-y-2"><h2 className="text-caption font-semibold text-themed">Reference video</h2>
        {referenceHref ? <a href={referenceHref} target="_blank" rel="noopener noreferrer" className="text-body-sm text-[var(--link)] break-words">{referenceTitle || "Open reference video"}</a> : <p className="text-body-sm text-themed-muted">The original reference link is unavailable.</p>}
      </section>
      {request.state === "DELIVERED" && request.hasDelivery ? <section className="space-y-3">
        {deliveryUrl ? <video controls playsInline src={deliveryUrl} className="w-full max-h-[60vh] bg-[var(--surface)] object-contain" aria-label="Finished edit" /> : null}
        <Button variant="secondary" disabled={busy} onClick={() => void openDelivery()}>Open finished cut</Button>
        {data.canMutate && !request.addedScheduledPostId ? <label className="block space-y-2 text-caption text-themed">UGC Deal for your finished cut
          <select value={campaignId} onChange={(event) => setCampaignId(event.target.value)} className="block w-full border border-themed bg-[var(--surface)] p-3 text-themed" disabled={busy}>
            <option value="">Choose a UGC Deal</option>{data.campaigns.map((campaign) => <option value={campaign.id} key={campaign.id}>{campaign.name}</option>)}
          </select>
        </label> : null}
      </section> : null}
      <CreatorRequestStatePanel standalone request={request} postId={request.scheduledPostId ?? ""} campaignId={campaignId || null} postHasVideo={false} busy={busy} canMutate={data.canMutate}
        onWithdraw={() => void act("DELETE")} onRequestRevision={(note) => void act("PATCH", "", { note })}
        onAddDelivery={() => void act("POST", "/add-to-planner", { campaignId })} onLateChoiceDone={() => void load()} />
      {request.addedScheduledPostId ? <Link href={`/posts/create?tab=planner&post=${encodeURIComponent(request.addedScheduledPostId)}`} className="inline-block text-body-sm text-[var(--link)]">Open in planner</Link> : null}
    </> : null}
  </main>;
}
