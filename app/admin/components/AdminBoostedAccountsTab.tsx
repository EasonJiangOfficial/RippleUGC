"use client";

/**
 * AdminBoostedAccountsTab — the UI for admin-controlled account connection
 * (owner, 2026-08: "admin-controlled account connection — it ONLY applies to
 * boosted campaigns").
 *
 * The API this screen drives (`GET`/`POST`/`DELETE`
 * `/api/admin/campaigns/[id]/connected-accounts`, plus the picker at
 * `GET /api/admin/campaigns/boosted`) was fully built and tested before this
 * component existed — an admin could only reach it with `curl`. This is that
 * screen.
 *
 * Three panels, top to bottom:
 *   1. Pick a boosted campaign (`GET /api/admin/campaigns/boosted`).
 *   2. Attach one of the creator's EXISTING connected accounts to it.
 *   3. The audit trail — every `AdminAccountConnection` row, who bound what,
 *      when, with the operator note — and a Detach action per live row.
 *
 * ═══ ⚠️ THE UN-MIGRATED STATE IS THE STATE THIS SCREEN SHIPS INTO ══════════
 * `prisma/migrations/20260813120000_admin_account_connection/migration.sql`
 * (the `AdminAccountConnection` table) and
 * `prisma/migrations/20260809120000_v2_pricing_ladder/migration.sql` (the
 * `Campaign.fulfilment` column `BOOSTED_CAMPAIGN_WHERE` reads) are BOTH
 * written and, per their own headers, NOT YET APPLIED to any database. Every
 * query this screen depends on can throw P2022/P2021 at the database layer —
 * every driver function it calls already fails closed instead of throwing
 * (`resolveCampaignConnectMode`, `listAdminConnections`,
 * `adminDetachAccountFromCampaign`, the `/boosted` picker route), so this
 * component's job is ONLY to render what they report honestly:
 *   · the campaign picker shows `unavailable: true` as an explicit banner,
 *     never an empty list that looks identical to "nobody has boosted
 *     anything";
 *   · the detail panel shows `unavailable: true` the same way, and disables
 *     Attach with copy that names the reason rather than just greying out.
 * See the "Boosted-detection unavailable" banner below for the exact copy.
 * An operator applying BOTH migrations is what turns this screen live; it is
 * NOT something this component, or any code, can do for them.
 */
import { useCallback, useEffect, useMemo, useState } from "react";
import { AlertTriangle, Link2, RefreshCw, Unlink } from "lucide-react";
import { Card } from "@/components/shadcn/card";
import {
  PARTNER_HANDLE_PLATFORMS,
  PARTNER_PROVIDER,
  normalizePartnerHandle,
} from "@/lib/connected-account/admin-connect";

const PARTNER_PLATFORM_LABEL: Record<(typeof PARTNER_HANDLE_PLATFORMS)[number], string> = {
  INSTAGRAM: "Instagram",
  TIKTOK: "TikTok",
  YOUTUBE: "YouTube",
  FACEBOOK: "Facebook",
};

interface BoostedCampaignListItem {
  id: string;
  name: string;
  ownerLabel: string;
  /** true = needs an account attached; false = has one; null = can't tell
   *  (AdminAccountConnection unreadable — see the API route's doc comment). */
  needsAttach: boolean | null;
}

interface AdminConnectionRow {
  id: string;
  connectedAccountId: string;
  creatorUserId: string;
  connectedByAdminId: string;
  connectedAt: string;
  detachedAt: string | null;
  note: string | null;
}

interface CreatorAccountRow {
  id: string;
  platform: string;
  username: string;
  provider?: string;
  disconnectedAt: string | null;
  campaignId: string | null;
}

interface CampaignDetail {
  campaignId: string;
  campaignName: string | null;
  connectMode: "ADMIN_CONTROLLED" | "CREATOR_CONNECTED";
  determined: boolean;
  unavailable: boolean;
  connections: AdminConnectionRow[];
  hasStaleAdminConnections: boolean;
  creatorAccounts: CreatorAccountRow[];
}

const labelCls = "block text-micro font-medium uppercase text-themed-dim mb-1";
function inputCls(extra = ""): string {
  return `w-full rounded-lg border border-themed bg-transparent px-2.5 py-1.5 text-sm text-themed placeholder:text-themed-dim ${extra}`;
}

function formatWhen(iso: string): string {
  try {
    return new Date(iso).toLocaleString();
  } catch {
    return iso;
  }
}

export default function AdminBoostedAccountsTab() {
  // ── Campaign picker ────────────────────────────────────────────────────
  const [campaigns, setCampaigns] = useState<BoostedCampaignListItem[]>([]);
  const [campaignsUnavailable, setCampaignsUnavailable] = useState(false);
  const [loadingCampaigns, setLoadingCampaigns] = useState(true);
  const [campaignsError, setCampaignsError] = useState<string | null>(null);
  const [selectedCampaignId, setSelectedCampaignId] = useState<string | null>(null);

  const loadCampaigns = useCallback(async () => {
    setLoadingCampaigns(true);
    setCampaignsError(null);
    try {
      const res = await fetch("/api/admin/campaigns/boosted");
      if (!res.ok) throw new Error("Failed to load boosted campaigns");
      const data = (await res.json()) as {
        unavailable: boolean;
        campaigns: BoostedCampaignListItem[];
      };
      setCampaignsUnavailable(data.unavailable);
      setCampaigns(data.campaigns);
    } catch (err) {
      setCampaignsError(err instanceof Error ? err.message : "Failed to load");
    } finally {
      setLoadingCampaigns(false);
    }
  }, []);

  useEffect(() => {
    void loadCampaigns();
  }, [loadCampaigns]);

  // ── Selected campaign's detail ─────────────────────────────────────────
  const [detail, setDetail] = useState<CampaignDetail | null>(null);
  const [loadingDetail, setLoadingDetail] = useState(false);
  const [detailError, setDetailError] = useState<string | null>(null);

  const loadDetail = useCallback(async (campaignId: string) => {
    setLoadingDetail(true);
    setDetailError(null);
    try {
      const res = await fetch(`/api/admin/campaigns/${campaignId}/connected-accounts`);
      if (!res.ok) throw new Error("Failed to load this campaign's accounts");
      setDetail((await res.json()) as CampaignDetail);
    } catch (err) {
      setDetailError(err instanceof Error ? err.message : "Failed to load");
      setDetail(null);
    } finally {
      setLoadingDetail(false);
    }
  }, []);

  useEffect(() => {
    if (selectedCampaignId) void loadDetail(selectedCampaignId);
    else setDetail(null);
  }, [selectedCampaignId, loadDetail]);

  // ── Attach ──────────────────────────────────────────────────────────────
  const [attachMode, setAttachMode] = useState<"existing" | "partner-handle">("existing");
  const [attachAccountId, setAttachAccountId] = useState("");
  const [partnerPlatform, setPartnerPlatform] = useState("");
  const [partnerHandle, setPartnerHandle] = useState("");
  const [attachNote, setAttachNote] = useState("");
  const [attaching, setAttaching] = useState(false);
  // Server-authored message, one distinct string per refusal reason
  // (NOT_BOOSTED / CAMPAIGN_NOT_FOUND / ACCOUNT_NOT_FOUND / ACCOUNT_DISCONNECTED
  // / PLATFORM_SLOT_TAKEN) — this screen renders it VERBATIM rather than
  // re-deriving a client-side copy of the same mapping, so the two can never
  // drift and every refusal reads as what actually happened, not one generic
  // "attach failed".
  const [attachMsg, setAttachMsg] = useState<{ text: string; ok: boolean } | null>(null);

  const selectedOwnerLabel = useMemo(
    () => campaigns.find((c) => c.id === selectedCampaignId)?.ownerLabel ?? null,
    [campaigns, selectedCampaignId],
  );

  // ⚠️ 2026-08-29, owner ruling (*"I shouldnt have to enter the handle 2x"*):
  // the confirm field is GONE. The typo it guarded against (a partner posting
  // to the wrong person's account) is now caught by showing the admin the
  // exact string that will be saved — the SAME `normalizePartnerHandle` the
  // server applies, so the echo can never disagree with what lands in the row.
  // This is an echo, not a second step: do not turn it back into a confirm
  // field or a modal.
  const partnerHandleEcho = normalizePartnerHandle(partnerHandle);

  const handleAttach = useCallback(async () => {
    if (!selectedCampaignId || attaching) return;
    const isPartner = attachMode === "partner-handle";
    if (isPartner) {
      if (!partnerPlatform || !partnerHandleEcho) return;
    } else if (!attachAccountId) {
      return;
    }
    setAttaching(true);
    setAttachMsg(null);
    try {
      const res = await fetch(
        `/api/admin/campaigns/${selectedCampaignId}/connected-accounts`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(
            isPartner
              ? {
                  platform: partnerPlatform,
                  handle: partnerHandle.trim(),
                  note: attachNote.trim() === "" ? undefined : attachNote.trim(),
                }
              : {
                  accountId: attachAccountId,
                  note: attachNote.trim() === "" ? undefined : attachNote.trim(),
                },
          ),
        },
      );
      const body = (await res.json().catch(() => null)) as
        | { error?: string; account?: { username: string; platform: string } }
        | null;
      if (!res.ok) {
        throw new Error(body?.error ?? "Attach failed");
      }
      setAttachMsg({
        text: body?.account
          ? `Attached @${body.account.username} (${body.account.platform.toLowerCase()}).`
          : "Attached.",
        ok: true,
      });
      setAttachAccountId("");
      setPartnerPlatform("");
      setPartnerHandle("");
      setAttachNote("");
      await loadDetail(selectedCampaignId);
    } catch (err) {
      setAttachMsg({ text: err instanceof Error ? err.message : "Attach failed", ok: false });
      // ⚠️ RELOAD ON FAILURE TOO, not only on success. A CONFLICT (or any
      // other) refusal means the world moved since this screen last loaded —
      // showing the OLD detail next to a "this changed" message would be
      // exactly the staleness this refusal exists to catch. `loadDetail`
      // already catches its own errors internally (sets `detailError`), so
      // nothing more is needed here.
      await loadDetail(selectedCampaignId);
    } finally {
      setAttaching(false);
    }
  }, [
    selectedCampaignId,
    attachMode,
    attachAccountId,
    partnerPlatform,
    partnerHandle,
    partnerHandleEcho,
    attachNote,
    attaching,
    loadDetail,
  ]);

  // ── Detach ──────────────────────────────────────────────────────────────
  const [detachingAccountId, setDetachingAccountId] = useState<string | null>(null);
  const [detachMsg, setDetachMsg] = useState<{ text: string; ok: boolean } | null>(null);

  const handleDetach = useCallback(
    async (accountId: string, label: string) => {
      if (!selectedCampaignId || detachingAccountId) return;
      if (!confirm(`Detach ${label} from this UGC Deal? The account stops posting here.`)) return;
      setDetachingAccountId(accountId);
      setDetachMsg(null);
      try {
        const res = await fetch(
          `/api/admin/campaigns/${selectedCampaignId}/connected-accounts`,
          {
            method: "DELETE",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ accountId }),
          },
        );
        const body = (await res.json().catch(() => null)) as { error?: string } | null;
        if (!res.ok) throw new Error(body?.error ?? "Detach failed");
        setDetachMsg({ text: `Detached ${label}.`, ok: true });
        await loadDetail(selectedCampaignId);
      } catch (err) {
        setDetachMsg({ text: err instanceof Error ? err.message : "Detach failed", ok: false });
        // Reload on failure too — e.g. NOT_FOUND means someone else already
        // detached this pair; the stale "Live" row must not keep showing.
        await loadDetail(selectedCampaignId);
      } finally {
        setDetachingAccountId(null);
      }
    },
    [selectedCampaignId, detachingAccountId, loadDetail],
  );

  // Only accounts NOT already the live binding for THIS campaign are worth
  // offering — re-attaching the same account is harmless (the driver is
  // idempotent) but an admin picking from a list that includes the current
  // account reads as "nothing happened" when they click Attach on it.
  const attachableAccounts = useMemo(
    () => (detail?.creatorAccounts ?? []).filter((a) => a.campaignId !== detail?.campaignId),
    [detail],
  );

  const canAttach =
    !!detail && detail.connectMode === "ADMIN_CONTROLLED" && !detail.unavailable;

  return (
    <div className="space-y-6">
      {/* ── Campaign picker ──────────────────────────────────────────────── */}
      <Card className="p-5">
        <h2 className="text-lg font-semibold text-themed mb-1 flex items-center gap-2">
          <Link2 className="w-5 h-5 text-themed-dim" />
          Boosted UGC Deal accounts
          <button
            onClick={() => void loadCampaigns()}
            className="ml-auto text-themed-dim hover:text-themed transition-colors"
            aria-label="Refresh"
          >
            <RefreshCw className="w-4 h-4" />
          </button>
        </h2>
        <p className="text-xs text-themed-dim mb-4">
          A boosted UGC Deal runs on the partner&apos;s phone farm, so an admin
          chooses which of the creator&apos;s accounts it posts from. Pick a
          UGC Deal below to see its accounts, attach or detach one, and see
          who did what.
        </p>

        {campaignsUnavailable && (
          <div
            data-testid="campaigns-unavailable-banner"
            className="mb-4 flex gap-2.5 rounded-xl border border-[color-mix(in_srgb,var(--color-warning)_40%,transparent)] bg-[color-mix(in_srgb,var(--color-warning)_6%,transparent)] p-3.5 text-sm text-themed"
          >
            <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-[var(--color-warning)]" />
            <div>
              <p className="font-medium">Boosted-UGC-Deal detection isn&apos;t available yet</p>
              <p className="mt-1 text-xs text-themed-muted">
                The database migrations this screen needs
                (<code className="font-mono">{"Campaign.fulfilment"}</code> and{" "}
                <code className="font-mono">AdminAccountConnection</code>) are written
                but not yet applied. Nobody can be shown as boosted, and nothing can be
                attached or detached, until an operator runs{" "}
                <code className="font-mono">prisma migrate deploy</code> against this
                environment. This is not a bug in this screen: it is the current,
                honest state of the database.
              </p>
            </div>
          </div>
        )}

        {campaignsError && (
          <p className="mb-3 text-xs text-[var(--color-danger)]">{campaignsError}</p>
        )}

        {loadingCampaigns ? (
          <p className="text-sm text-themed-dim">Loading…</p>
        ) : campaigns.length === 0 ? (
          !campaignsUnavailable && (
            <p className="text-sm text-themed-dim">
              No live boosted UGC Deals. A UGC Deal becomes boosted from the creator&apos;s
              own boost flow, or from Costs → boosted UGC Deal usage.
            </p>
          )
        ) : (
          <div className="flex flex-wrap gap-2">
            {campaigns.map((c) => (
              <button
                key={c.id}
                type="button"
                onClick={() => setSelectedCampaignId(c.id)}
                className={`inline-flex items-center gap-2 rounded-lg border px-3 py-1.5 text-sm transition-colors ${
                  selectedCampaignId === c.id
                    ? "glass-button-primary border-transparent"
                    : "border-themed bg-[var(--surface)] text-themed hover:bg-black/[0.03] dark:hover:bg-white/[0.03]"
                }`}
              >
                <span className="truncate max-w-[160px]">{c.name}</span>
                <span className="text-micro uppercase text-themed-dim">
                  {c.ownerLabel}
                </span>
                {c.needsAttach === true && (
                  <span
                    title="Boosted with no account attached yet"
                    className="w-1.5 h-1.5 rounded-full bg-[var(--color-warning)] shrink-0"
                  />
                )}
                {c.needsAttach === null && (
                  <span
                    title="Can't tell if an account is attached (attach state unreadable)"
                    className="text-micro text-themed-dim shrink-0"
                  >
                    ?
                  </span>
                )}
              </button>
            ))}
          </div>
        )}
      </Card>

      {/* ── Selected campaign's detail ───────────────────────────────────── */}
      {selectedCampaignId && (
        <Card className="p-5">
          {loadingDetail ? (
            <p className="text-sm text-themed-dim">Loading…</p>
          ) : detailError ? (
            <div className="rounded-xl border border-[color-mix(in_srgb,var(--color-danger)_40%,transparent)] bg-[color-mix(in_srgb,var(--color-danger)_5%,transparent)] p-4 text-sm text-[var(--color-danger)]">
              {detailError}
            </div>
          ) : detail ? (
            <div className="space-y-5">
              <div className="flex flex-wrap items-center gap-2">
                <h3 className="text-base font-semibold text-themed">
                  {detail.campaignName ?? "(campaign not found)"}
                </h3>
                <span
                  className={`px-1.5 py-0.5 rounded-full text-micro font-medium uppercase ${
                    detail.connectMode === "ADMIN_CONTROLLED"
                      ? "bg-[color-mix(in_srgb,var(--color-primary)_15%,transparent)] text-[var(--color-primary)]"
                      : "bg-black/5 dark:bg-white/5 text-themed-dim"
                  }`}
                >
                  {detail.connectMode === "ADMIN_CONTROLLED" ? "Admin-controlled" : "Creator-connected"}
                </span>
                {!detail.determined && (
                  <span className="text-micro uppercase text-themed-dim">
                    (unable to confirm, falls back to creator-connected)
                  </span>
                )}
              </div>

              {detail.unavailable && (
                <div className="flex gap-2.5 rounded-xl border border-[color-mix(in_srgb,var(--color-warning)_40%,transparent)] bg-[color-mix(in_srgb,var(--color-warning)_6%,transparent)] p-3 text-sm text-themed">
                  <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-[var(--color-warning)]" />
                  <p className="text-xs text-themed-muted">
                    Boosted detection is unavailable in this environment (see the banner
                    above). Attach is disabled here, and would be refused with
                    &ldquo;Boosted UGC Deals are not switched on for this environment
                    yet.&rdquo; The account list below still shows who the creator is and
                    what they have connected: that part reads the database directly and
                    does not depend on the missing column.
                  </p>
                </div>
              )}

              {detail.hasStaleAdminConnections && (
                <div className="flex gap-2.5 rounded-xl border border-[color-mix(in_srgb,var(--color-warning)_40%,transparent)] bg-[color-mix(in_srgb,var(--color-warning)_6%,transparent)] p-3 text-sm text-themed">
                  <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-[var(--color-warning)]" />
                  <p className="text-xs text-themed-muted">
                    This campaign holds a live admin-connected account but is no longer
                    boosted. The account keeps posting; the creator can now re-point it
                    themselves. Detach below if that is not what you want.
                  </p>
                </div>
              )}

              {/* Attach */}
              <div className="border-t border-themed pt-4">
                <p className={labelCls}>Attach an account</p>
                {!canAttach && (
                  <p className="mb-2 text-label text-themed-dim">
                    {detail.unavailable
                      ? "Disabled: boosted detection is unavailable in this environment."
                      : "Disabled: this campaign is not boosted, so its accounts are the creator's to connect."}
                  </p>
                )}
                <div className="mb-2 min-w-[220px] max-w-sm">
                  <select
                    aria-label="How to attach"
                    value={attachMode}
                    onChange={(e) =>
                      setAttachMode(e.target.value === "partner-handle" ? "partner-handle" : "existing")
                    }
                    disabled={!canAttach}
                    className={inputCls("disabled:opacity-40")}
                  >
                    <option value="existing">Attach an existing account</option>
                    <option value="partner-handle">Add a handle the partner manages</option>
                  </select>
                </div>
                {attachMode === "partner-handle" && selectedOwnerLabel && (
                  <p className="mb-2 text-label text-themed-muted">
                    Linking for <span className="font-medium text-themed">{selectedOwnerLabel}</span>
                    . Pick the platform, then type the public handle once.
                    Check the preview below before you add it. Never a
                    password: the login handover happens on the call.
                  </p>
                )}
                <div className="flex flex-wrap items-end gap-2">
                  {attachMode === "existing" ? (
                    <div className="min-w-[220px] flex-1">
                      <select
                        aria-label="Account to attach"
                        value={attachAccountId}
                        onChange={(e) => setAttachAccountId(e.target.value)}
                        disabled={!canAttach}
                        className={inputCls("disabled:opacity-40")}
                      >
                        <option value="">
                          {attachableAccounts.length === 0
                            ? "No other live accounts on this creator"
                            : "Select an account…"}
                        </option>
                        {attachableAccounts.map((a) => (
                          <option key={a.id} value={a.id}>
                          {a.platform} · @{a.username}
                          {a.provider === PARTNER_PROVIDER ? " · partner" : ""}
                          {a.campaignId ? " (currently on another campaign)" : ""}
                          </option>
                        ))}
                      </select>
                    </div>
                  ) : (
                    <>
                      {/* All four platforms laid OUT, not folded into a menu
                          (owner, 2026-08-29: *"the 4 options for social media
                          accounts should be out"*). One click picks; a second
                          click on the same chip clears it. */}
                      <div
                        role="group"
                        aria-label="Platform"
                        className="flex flex-wrap gap-1.5"
                      >
                        {PARTNER_HANDLE_PLATFORMS.map((p) => {
                          const active = partnerPlatform === p;
                          return (
                            <button
                              key={p}
                              type="button"
                              onClick={() => setPartnerPlatform(active ? "" : p)}
                              disabled={!canAttach}
                              aria-pressed={active}
                              className={`rounded-lg px-2.5 py-1.5 text-sm transition disabled:opacity-40 ${
                                active
                                  ? "bg-[var(--surface-secondary)] text-themed ring-1 ring-[var(--glass-border)]"
                                  : "border border-themed text-themed-muted hover:text-themed"
                              }`}
                            >
                              {PARTNER_PLATFORM_LABEL[p]}
                            </button>
                          );
                        })}
                      </div>
                      <div className="min-w-[140px] flex-1">
                        <input
                          aria-label="Handle the partner manages"
                          value={partnerHandle}
                          onChange={(e) => setPartnerHandle(e.target.value)}
                          placeholder="Handle (no @)"
                          autoComplete="off"
                          disabled={!canAttach}
                          className={inputCls("disabled:opacity-40")}
                        />
                      </div>
                    </>
                  )}
                  <div className="min-w-[160px] flex-1">
                    <input
                      value={attachNote}
                      onChange={(e) => setAttachNote(e.target.value)}
                      placeholder="Note (optional): which call, never a password"
                      disabled={!canAttach}
                      className={inputCls("disabled:opacity-40")}
                    />
                  </div>
                  <button
                    onClick={() => void handleAttach()}
                    disabled={
                      !canAttach ||
                      attaching ||
                      (attachMode === "existing"
                        ? !attachAccountId
                        : !partnerPlatform || !partnerHandleEcho)
                    }
                    className="px-3.5 py-1.5 rounded-lg glass-button-primary text-sm font-medium disabled:opacity-40"
                  >
                    {attaching
                      ? attachMode === "partner-handle"
                        ? "Adding…"
                        : "Attaching…"
                      : attachMode === "partner-handle"
                        ? "Add handle"
                        : "Attach"}
                  </button>
                </div>
                {attachMode === "partner-handle" && partnerHandle.trim() !== "" && (
                  <p
                    className={`mt-2 text-xs ${partnerHandleEcho ? "text-themed-muted" : "text-[var(--color-danger)]"}`}
                  >
                    {partnerHandleEcho ? (
                      <>
                        Will be saved as{" "}
                        <span className="font-medium text-themed">
                          @{partnerHandleEcho}
                        </span>
                        {partnerPlatform
                          ? ` on ${PARTNER_PLATFORM_LABEL[partnerPlatform as (typeof PARTNER_HANDLE_PLATFORMS)[number]]}`
                          : " (pick a platform)"}
                        . Check it against the call notes before you add it.
                      </>
                    ) : (
                      "That is not a usable handle. Public username only — no spaces, no login details."
                    )}
                  </p>
                )}
                {attachMsg && (
                  <p
                    className={`mt-2 text-xs ${attachMsg.ok ? "text-[var(--color-success)]" : "text-[var(--color-danger)]"}`}
                    role="status"
                  >
                    {attachMsg.text}
                  </p>
                )}
              </div>

              {/* Audit trail */}
              <div className="border-t border-themed pt-4">
                <p className={labelCls}>
                  Audit trail ({detail.connections.length})
                </p>
                {detachMsg && (
                  <p
                    className={`mb-2 text-xs ${detachMsg.ok ? "text-[var(--color-success)]" : "text-[var(--color-danger)]"}`}
                    role="status"
                  >
                    {detachMsg.text}
                  </p>
                )}
                {detail.connections.length === 0 ? (
                  <p className="text-sm text-themed-dim">
                    {detail.unavailable
                      ? "Can't be shown: the audit table isn't available in this environment yet."
                      : "No admin connections yet."}
                  </p>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-sm">
                      <thead>
                        <tr className="text-left text-micro uppercase text-themed-dim">
                          <th className="pb-1.5 pr-3">Account</th>
                          <th className="pb-1.5 pr-3">Connected by</th>
                          <th className="pb-1.5 pr-3">When</th>
                          <th className="pb-1.5 pr-3">Note</th>
                          <th className="pb-1.5 pr-3">Status</th>
                          <th className="pb-1.5" />
                        </tr>
                      </thead>
                      <tbody>
                        {detail.connections.map((c) => {
                          const account = detail.creatorAccounts.find(
                            (a) => a.id === c.connectedAccountId,
                          );
                          const label = account
                            ? `${account.platform} · @${account.username}`
                            : c.connectedAccountId;
                          const live = c.detachedAt === null;
                          return (
                            <tr key={c.id} className="border-t border-themed/50">
                              <td className="py-1.5 pr-3 text-themed">{label}</td>
                              <td className="py-1.5 pr-3 text-themed-muted font-mono text-xs">
                                {c.connectedByAdminId}
                              </td>
                              <td className="py-1.5 pr-3 text-themed-muted text-xs tabular-nums">
                                {formatWhen(c.connectedAt)}
                              </td>
                              <td className="py-1.5 pr-3 text-themed-muted">{c.note ?? "—"}</td>
                              <td className="py-1.5 pr-3">
                                <span
                                  className={`px-1.5 py-0.5 rounded-full text-micro font-medium uppercase ${
                                    live
                                      ? "bg-[color-mix(in_srgb,var(--color-success)_15%,transparent)] text-[var(--color-success)]"
                                      : "bg-black/5 dark:bg-white/5 text-themed-dim"
                                  }`}
                                >
                                  {live ? "Live" : `Detached ${formatWhen(c.detachedAt!)}`}
                                </span>
                              </td>
                              <td className="py-1.5">
                                {live && (
                                  <button
                                    type="button"
                                    onClick={() => void handleDetach(c.connectedAccountId, label)}
                                    disabled={detachingAccountId === c.connectedAccountId}
                                    className="inline-flex items-center gap-1 text-xs text-themed-muted hover:text-[var(--color-danger)] transition-colors disabled:opacity-40"
                                  >
                                    <Unlink className="w-3 h-3" />
                                    {detachingAccountId === c.connectedAccountId
                                      ? "Detaching…"
                                      : "Detach"}
                                  </button>
                                )}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            </div>
          ) : null}
        </Card>
      )}
    </div>
  );
}
