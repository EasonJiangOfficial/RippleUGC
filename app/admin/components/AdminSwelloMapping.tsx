"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Card } from "@/components/shadcn/card";
import AdminSwelloLegacyAdoption from "./AdminSwelloLegacyAdoption";
import { swelloMappingStatusSchema, type SwelloMappingStatus } from "@/lib/swello/mapping-status";
import { platformDisplayName } from "@/lib/platform-display";

export default function AdminSwelloMapping({ campaignId }: { campaignId: string }) {
  const [status, setStatus] = useState<SwelloMappingStatus | null>(null);
  const [loadedCampaignId, setLoadedCampaignId] = useState<string | null>(null);
  const [remoteId, setRemoteId] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const owner = useRef({ campaignId, generation: 0 });
  if (owner.current.campaignId !== campaignId) owner.current = { campaignId, generation: owner.current.generation + 1 };
  const endpoint = `/api/admin/campaigns/${encodeURIComponent(campaignId)}/swello-mapping`;
  const load = useCallback(async () => {
    const current = owner.current;
    setLoading(true); setError(null);
    try {
      const response = await fetch(endpoint, { cache: "no-store" });
      const data = swelloMappingStatusSchema.safeParse(await response.json());
      if (!response.ok || !data.success) throw new Error("Boosted account status could not be loaded. Try again.");
      if (owner.current !== current) return;
      setStatus(data.data); setLoadedCampaignId(current.campaignId);
    } catch {
      if (owner.current === current) { setStatus(null); setLoadedCampaignId(current.campaignId); setError("Boosted account status could not be loaded. Try again."); }
    } finally { if (owner.current === current) setLoading(false); }
  }, [endpoint]);
  useEffect(() => {
    setStatus(null); setLoadedCampaignId(null); setRemoteId(""); setSaving(false);
    void load();
    return () => { owner.current = { ...owner.current, generation: owner.current.generation + 1 }; };
  }, [load]);
  async function save(event: React.FormEvent) {
    event.preventDefault();
    if (loadedCampaignId !== campaignId || saving || loading || !status?.available || !status.creatorUserId || status.mapping) return;
    const numericId = Number(remoteId);
    if (!/^\d+$/.test(remoteId.trim()) || !Number.isSafeInteger(numericId) || numericId < 1 || numericId > 2_147_483_647) { setError("Enter the numeric posting-service creator ID."); return; }
    const current = owner.current;
    setSaving(true); setError(null);
    try {
      const response = await fetch(endpoint, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ creatorUserId: status.creatorUserId, remoteCreatorId: numericId }) });
      const data = await response.json();
      if (!response.ok || typeof data?.id !== "string" || data.campaignId !== campaignId || data.remoteCreatorId !== numericId) throw new Error("Mapping was not confirmed. Check the creator ID and retry.");
      if (owner.current === current) await load();
    } catch { if (owner.current === current) setError("Mapping was not confirmed. Check the creator ID and retry."); }
    finally { if (owner.current === current) setSaving(false); }
  }
  const currentStatus = loadedCampaignId === campaignId ? status : null;
  const currentLoading = loading || loadedCampaignId !== campaignId;
  const mapping = currentStatus?.mapping;
  return <Card className="p-5 space-y-4">
    <div className="flex items-start justify-between gap-3">
      <div><h3 className="text-base font-semibold text-themed">Boosted account link</h3><p className="mt-1 text-sm text-themed-dim">Link this deal to the creator configured for Boosted posting.</p></div>
      <button type="button" onClick={() => void load()} disabled={loading || saving} className="shrink-0 text-sm font-semibold text-themed disabled:opacity-40">Refresh</button>
    </div>
    {currentLoading ? <p role="status" className="text-sm text-themed-dim">Loading account link…</p> : null}
    {loadedCampaignId === campaignId && error ? <p role="alert" className="text-sm text-[var(--color-danger)]">{error}</p> : null}
    {!currentLoading && currentStatus && !currentStatus.available ? <p className="text-sm text-themed-dim">{currentStatus.reason === "campaign_unavailable" ? "This deal is not available for a Boosted account link." : "Boosted account linking is not available yet. Server setup is required."}</p> : null}
    {!currentLoading && currentStatus?.available && mapping ? <div className="space-y-3">
      <p className="text-sm text-themed">Posting-service creator <span className="font-mono">{mapping.remoteCreatorId}</span> · {mapping.revoked ? "Link revoked" : "Identity verified"}</p>
      {!mapping.revoked && currentStatus.creatorUserId ? <AdminSwelloLegacyAdoption key={`${campaignId}-${mapping.remoteCreatorId}`} campaignId={campaignId} creatorUserId={currentStatus.creatorUserId} remoteCreatorId={mapping.remoteCreatorId} onApplied={() => void load()} /> : null}
      {!mapping.revoked && mapping.accounts.length === 0 ? <p className="text-sm text-themed-dim">Waiting for Benson to connect accounts. They will appear after the next account check.</p> : null}
      {!mapping.revoked && mapping.accounts.length > 0 ? <ul className="space-y-2">{mapping.accounts.map(account => <li key={account.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-themed"><span className="min-w-0 break-all">{platformDisplayName(account.platform)} {account.username ? `@${account.username}` : ""}</span><span className="text-themed-dim">{account.state === "ready" ? "Account linked" : account.state === "waiting" ? "Waiting on posting service" : "Disconnected"}</span>{account.platform === "INSTAGRAM" ? <span data-testid="swello-mapping-trial-reels" className="text-themed-dim">Trial reels: {account.trialReelEligible === true ? "on" : account.trialReelEligible === false ? "off" : "unknown"}</span> : null}{account.state === "waiting" && account.reason ? <span className="w-full break-words text-themed-dim">{account.reason}</span> : null}</li>)}</ul> : null}
    </div> : null}
    {!currentLoading && currentStatus?.available && !mapping ? <form onSubmit={save} className="space-y-3">
      <div><label htmlFor={`swello-creator-${campaignId}`} className="mb-1 block text-sm font-semibold text-themed">Posting-service creator ID</label><input id={`swello-creator-${campaignId}`} inputMode="numeric" value={remoteId} onChange={event => setRemoteId(event.target.value)} disabled={saving} placeholder="Enter the verified creator ID" className="w-full rounded-lg border border-themed bg-transparent px-3 py-2 text-sm text-themed placeholder:text-themed-dim" /></div>
      <p className="text-sm text-themed-dim">Use the exact ID for this creator and deal, not a username.</p>
      <button type="submit" disabled={saving || !remoteId.trim()} className="rounded-lg glass-button-primary px-3.5 py-2 text-sm font-semibold disabled:opacity-40">{saving ? "Verifying…" : "Verify creator link"}</button>
    </form> : null}
    <p className="text-sm text-themed-dim">Accounts marked Account linked take Boosted posts.</p>
  </Card>;
}
