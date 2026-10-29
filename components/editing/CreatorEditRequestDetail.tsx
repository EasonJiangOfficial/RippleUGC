"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useEditorT } from "@/lib/i18n/useEditorLocale";
import { Button } from "@/components/ui/Button";
import { SelectField } from "@/components/ui/SelectField";
import { DealOptionRow } from "@/components/posts/composer/DealOptionRow";
import { CreatorRequestStatePanel } from "@/components/editing/PostEditRequestPanel";
import type { CreatorRequestDto } from "@/components/editing/edit-request-dto";
import { safeExternalHref } from "@/lib/planner/reference-video";
import { notifyCreditsChanged } from "@/components/credits/credits-changed";

type Detail = { request: CreatorRequestDto; campaigns: Array<{ id: string; name: string }>; canMutate: boolean };
export function CreatorEditRequestDetail({ requestId }: { requestId: string }) {
  return <DetailBody key={requestId} requestId={requestId} />;
}
function DetailBody({ requestId }: { requestId: string }) {
  const t = useEditorT("marketplace");
  const [data, setData] = useState<Detail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [campaignId, setCampaignId] = useState("");
  const [deliveryUrl, setDeliveryUrl] = useState<string | null>(null);
  const [openIndex, setOpenIndex] = useState(0);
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
        throw new Error(body.error ?? t("creatorRequest.loadError"));
      }
      setData(body);
      setCampaignId((previous) => body.campaigns.some((campaign: { id: string }) => campaign.id === previous)
        ? previous : body.campaigns.some((campaign: { id: string }) => campaign.id === body.request.campaignId) ? body.request.campaignId : "");
      setError(null);
    } catch (cause) {
      if (mounted.current && !controller.signal.aborted) setError(cause instanceof Error ? cause.message : t("creatorRequest.loadError"));
    } finally {
      if (mounted.current && !controller.signal.aborted) setLoading(false);
    }
  }, [endpoint, t]);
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
      if (!response.ok) throw new Error(body.error ?? t("creatorRequest.actionError"));
      if (method === "DELETE") notifyCreditsChanged();
      if (!mounted.current) return;
      setDeliveryUrl(null);
      await load();
    } catch (cause) {
      if (mounted.current) setError(cause instanceof Error ? cause.message : t("creatorRequest.actionError"));
    } finally {
      inFlight.current = false;
      if (mounted.current) setBusy(false);
    }
  };
  const openDelivery = async (index = 0) => {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    try {
      const response = await fetch(`${endpoint}/delivery${index === 0 ? "" : `?index=${index}`}`, { cache: "no-store" });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error ?? t("creatorRequest.deliveryError"));
      if (mounted.current) { setOpenIndex(index); setDeliveryUrl(body.url); setError(null); }
    } catch (cause) {
      if (mounted.current) setError(cause instanceof Error ? cause.message : t("creatorRequest.deliveryError"));
    } finally { inFlight.current = false; if (mounted.current) setBusy(false); }
  };
  const request = data?.request;
  const rawSnapshot = request?.referenceVideoSnapshot;
  const snapshot = rawSnapshot && typeof rawSnapshot === "object" ? rawSnapshot as Record<string, unknown> : null;
  const referenceHref = safeExternalHref(typeof snapshot?.postUrl === "string" ? snapshot.postUrl : typeof snapshot?.videoUrl === "string" ? snapshot.videoUrl : null);
  const referenceTitle = typeof snapshot?.title === "string" ? snapshot.title : null;
  return <main className="mx-auto w-full max-w-4xl space-y-5 px-4 py-6 sm:px-6">
    <Link href="/editing" className="text-caption text-themed-muted hover:text-themed">{t("creatorRequest.back")}</Link>
    <h1 className="text-2xl font-semibold text-themed break-words">{request?.title || t("creatorRequest.title")}</h1>
    {loading ? <p role="status" className="text-body-sm text-themed-muted">{t("creatorRequest.loading")}</p> : null}
    {error ? <div role="alert" className="space-y-2 border border-themed p-4 text-body-sm text-themed">
      <p>{error}</p><Button variant="secondary" size="sm" onClick={() => void load()}>{t("creatorRequest.retry")}</Button>
    </div> : null}
    {data && request ? <>
      {request.notes ? <section className="space-y-2"><h2 className="text-caption font-semibold text-themed">{t("creatorRequest.notes")}</h2><p className="whitespace-pre-wrap break-words text-body-sm text-themed-muted">{request.notes}</p></section> : null}
      <section className="space-y-2"><h2 className="text-caption font-semibold text-themed">{t("creatorRequest.reference")}</h2>
        {referenceHref ? <a href={referenceHref} target="_blank" rel="noopener noreferrer" className="text-body-sm text-[var(--link)] break-words">{referenceTitle || t("creatorRequest.referenceOpen")}</a> : <p className="text-body-sm text-themed-muted">{t("creatorRequest.referenceMissing")}</p>}
      </section>
      {request.state === "DELIVERED" && request.hasDelivery ? <section className="space-y-3">
        <p className="text-body-sm text-themed">{t((request.videoCount ?? 1) === 1 ? "creatorRequest.deliveredVideos.one" : "creatorRequest.deliveredVideos.many", { count: request.videoCount ?? 1 })}</p>
        {deliveryUrl ? <div className="space-y-2"><video controls playsInline src={deliveryUrl} className="w-full max-h-[60vh] bg-[var(--surface)] object-contain" aria-label={(request.videoCount ?? 1) === 1 ? t("creatorRequest.finished") : t("creatorRequest.finishedVideo", { count: openIndex + 1 })} /><a href={deliveryUrl} download className="text-body-sm text-[var(--link)]">{t("creatorRequest.downloadVideo", { count: openIndex + 1 })}</a></div> : null}
        {(request.videoCount ?? 1) === 1 ? <Button variant="secondary" disabled={busy} onClick={() => void openDelivery()}>{t("creatorRequest.openFinished")}</Button> : (request.deliveries?.length ? request.deliveries : [{ index: 0, assetPath: "", addedScheduledPostId: request.addedScheduledPostId }]).map((delivery) => <div key={delivery.index} className="flex flex-wrap items-center gap-2 border border-themed p-3 text-body-sm">
          <span className="me-auto text-themed">{t("creatorRequest.finishedVideo", { count: delivery.index + 1 })}</span>
          <Button variant="secondary" size="sm" disabled={busy} onClick={() => void openDelivery(delivery.index)}>{t("creatorRequest.previewDownload")}</Button>
          {(request.videoCount ?? 1) > 1 && (delivery.addedScheduledPostId ? <Link href={`/posts/create?tab=planner&post=${encodeURIComponent(delivery.addedScheduledPostId)}`} className="text-[var(--link)]">{t("creatorRequest.viewPlanner")}</Link> : data.canMutate ? <Button size="sm" disabled={busy || !campaignId} onClick={() => void act("POST", "/add-to-planner", { campaignId, deliveryIndex: delivery.index })}>{t("creatorRequest.addPlanner")}</Button> : null)}
        </div>)}
        {data.canMutate && !request.addedScheduledPostId ? <div className="space-y-2 text-caption text-themed"><span>{t("creatorRequest.deal")}</span>
          <SelectField value={campaignId} onValueChange={setCampaignId} disabled={busy} aria-label={t("creatorRequest.deal")} 
            // "" stays pickable, as the native option was: it clears the deal.
            options={[{ value: "", label: t("creatorRequest.chooseDeal") }, ...data.campaigns.map((campaign) => ({ value: campaign.id, label: <DealOptionRow compact campaign={campaign} />, textValue: campaign.name }))]} />
        </div> : null}
      </section> : null}
      <CreatorRequestStatePanel standalone request={request} postId={request.scheduledPostId ?? ""} campaignId={campaignId || null} postHasVideo={false} busy={busy} canMutate={data.canMutate}
        onWithdraw={() => void act("DELETE")} onRequestRevision={(note) => void act("PATCH", "", { note })}
        onAddDelivery={() => void act("POST", "/add-to-planner", { campaignId, deliveryIndex: 0 })} onLateChoiceDone={() => void load()} />
      {request.addedScheduledPostId ? <Link href={`/posts/create?tab=planner&post=${encodeURIComponent(request.addedScheduledPostId)}`} className="inline-block text-body-sm text-[var(--link)]">{t("creatorRequest.planner")}</Link> : null}
    </> : null}
  </main>;
}
