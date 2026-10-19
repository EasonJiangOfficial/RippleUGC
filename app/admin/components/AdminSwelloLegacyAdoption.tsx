"use client";
import { useRef, useState } from "react";
import { platformDisplayName } from "@/lib/platform-display";
// The same four the API accepts (swello-mapping/route.ts adoptionSchema).
const platforms = ["INSTAGRAM", "TIKTOK", "YOUTUBE", "SNAPCHAT"] as const;
export default function AdminSwelloLegacyAdoption({ campaignId, creatorUserId, remoteCreatorId, onApplied }: { campaignId: string; creatorUserId: string; remoteCreatorId: number; onApplied: () => void }) {
  const [values, setValues] = useState<Record<string, string>>({});
  const [reviewed, setReviewed] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState(false);
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);
  const signature = JSON.stringify({ campaignId, creatorUserId, remoteCreatorId, values });
  async function submit(apply: boolean) {
    if (pending.current || (apply && reviewed !== signature)) return;
    const accounts = platforms.filter(p => values[`${p}-local`] || values[`${p}-remote`]).map(platform => ({ platform, connectedAccountId: values[`${platform}-local`]?.trim(), remoteAccountId: Number(values[`${platform}-remote`]) }));
    if (!accounts.length || accounts.some(a => !a.connectedAccountId || !Number.isSafeInteger(a.remoteAccountId) || a.remoteAccountId < 1)) { setError(true); setMessage("Enter both exact IDs for each selected platform."); return; }
    pending.current = true; setBusy(true); setReviewed(null); setMessage(null); setError(false);
    try {
      const response = await fetch(`/api/admin/campaigns/${encodeURIComponent(campaignId)}/swello-mapping`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ creatorUserId, remoteCreatorId, accounts, adoptionMode: apply ? "apply" : "preview" }) });
      const data = await response.json();
      if (!response.ok || data.dryRun !== !apply || data.campaignId !== campaignId || data.remoteCreatorId !== remoteCreatorId || !Array.isArray(data.accounts) || data.accounts.length !== accounts.length || accounts.some(a => !data.accounts.some((r: typeof a & { outcome?: string }) => r.connectedAccountId === a.connectedAccountId && r.remoteAccountId === a.remoteAccountId && r.platform === a.platform && (r.outcome === "already_adopted" || r.outcome === (apply ? "adopted" : "would_adopt"))))) throw new Error("REFUSED");
      setMessage(apply ? "Account identities adopted. No posts were sent." : "Selection verified. Review these exact IDs before applying.");
      if (!apply) setReviewed(signature); else onApplied();
    } catch { setError(true); setMessage("Account adoption was not confirmed. Refresh and review the exact identities before retrying."); }
    finally { pending.current = false; setBusy(false); }
  }
  return <details className="border-t border-themed pt-3"><summary className="cursor-pointer text-sm font-semibold text-themed">Use existing Ripple accounts</summary><div className="mt-3 space-y-3">
    <p className="text-sm text-themed-dim">For legacy Boosted handles only. Enter the exact Ripple account ID and its verified posting-service account ID. Preview does not change accounts.</p>
    {platforms.map(platform => <fieldset key={platform} disabled={busy} className="grid gap-2 sm:grid-cols-2"><legend className="text-xs font-semibold text-themed">{platformDisplayName(platform)}</legend>{["local", "remote"].map(kind => <label key={kind} className="text-xs text-themed-muted">{platformDisplayName(platform)} {kind === "local" ? "Ripple" : "Posting-service"} account ID<input value={values[`${platform}-${kind}`] ?? ""} onChange={e => { setValues(v => ({ ...v, [`${platform}-${kind}`]: e.target.value })); setReviewed(null); }} className="mt-1 w-full rounded-lg border border-themed bg-transparent px-3 py-2 text-sm text-themed" /></label>)}</fieldset>)}
    {message && <p role={error ? "alert" : "status"} className="text-sm text-themed-muted">{message}</p>}
    <p className="text-xs text-themed-dim">Applying preserves history and consent. It makes accounts available to normal scheduling; resolve any old Sheet ownership first.</p>
    <div className="flex flex-wrap gap-2"><button type="button" disabled={busy} onClick={()=>void submit(false)} className="rounded-lg border border-themed px-3 py-2 text-sm text-themed disabled:opacity-40">Preview account adoption</button><button type="button" disabled={busy || reviewed !== signature} onClick={()=>void submit(true)} className="rounded-lg glass-button-primary px-3 py-2 text-sm font-semibold disabled:opacity-40">Apply reviewed selection</button></div>
  </div></details>;
}
