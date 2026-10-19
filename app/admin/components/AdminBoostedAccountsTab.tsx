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
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AlertTriangle, Link2, RefreshCw, Unlink } from "lucide-react";
import { Card } from "@/components/shadcn/card";
import { Switch } from "@/components/shadcn/switch";
import AdminSwelloMapping from "./AdminSwelloMapping";
import {
  PARTNER_HANDLE_PLATFORMS,
  PARTNER_PROVIDER,
  normalizePartnerHandle,
} from "@/lib/connected-account/admin-connect";
import { platformDisplayName } from "@/lib/platform-display";

/** Instagram's trial-reel state from the posting service (null = not reported yet). */
const trialReelState = (eligible: boolean | null | undefined) => eligible === true ? "on" : eligible === false ? "off" : "unknown";

const PARTNER_PLATFORM_LABEL: Record<(typeof PARTNER_HANDLE_PLATFORMS)[number], string> = {
  INSTAGRAM: "Instagram",
  TIKTOK: "TikTok",
  YOUTUBE: "YouTube",
  FACEBOOK: "Facebook",
  SNAPCHAT: "Snapchat",
};

interface BoostedCampaignListItem {
  id: string;
  name: string;
  ownerLabel: string;
  /** Always present. Rendered beside the name so a row names WHO owns it. */
  ownerEmail: string;
  boosted: boolean;
  hasLivePartnerAccount: boolean;
  hasAdminBinding: boolean;
  /** true = needs an account attached; false = has one; null = can't tell
   *  (AdminAccountConnection unreadable — see the API route's doc comment). */
  needsAttach: boolean | null;
  /** true = archived (owner ruling 2026-09-06). Still listed, because its
   *  partner-run accounts are still attached until staff detach them — but
   *  badged and sorted last so it is never mistaken for a live deal. */
  archived: boolean;
  /** Live Boosted deal whose partner accounts cannot post yet, and the missing step. */
  swelloSetup?: "needs_creator_link" | "needs_adoption" | null;
}

/** The admin step a blocked Boosted deal is missing. */
const SWELLO_SETUP_COPY = {
  needs_creator_link: "This deal can't post yet: link it to the posting-service creator (ID from Benson), then adopt its accounts.",
  needs_adoption: "This deal can't post yet: adopt its accounts under \"Use existing Ripple accounts\" in the Boosted account link.",
} as const;

interface AdminConnectionRow {
  id: string;
  connectedAccountId: string;
  creatorUserId: string;
  connectedByAdminId: string;
  connectedAt: string;
  detachedAt: string | null;
  note: string | null;
}

/**
 * Which upload limit a creator's YouTube channel publishes on, so the owner can
 * watch the move off the shared limit (lib/providers/youtube-rollout.ts).
 * Admin-only copy, so it names the route plainly. Empty for every non-YouTube
 * row and for partner handles, which publish through neither.
 */
export function youtubeRouteLabel(row: { platform: string; provider?: string }): string {
  if (row.platform !== "YOUTUBE") return "";
  if (row.provider === "YOUTUBE_DIRECT") return " · Ripple direct (own limit)";
  if (row.provider === "POST_FOR_ME") return " · Post for Me (shared limit)";
  return "";
}

interface CreatorAccountRow {
  id: string;
  platform: string;
  username: string;
  provider?: string;
  disconnectedAt: string | null;
  campaignId: string | null;
  boostedFacebookCrosspost?: boolean | null;
  swelloFacebookLinked?: boolean | null;
  swelloTrialReelEligible?: boolean | null;
  facebookScrapeUrl?: string | null;
  facebookResourceKind?: "PAGE" | "PROFILE";
}

interface CampaignDetail {
  campaignId: string;
  campaignName: string | null;
  connectMode: "ADMIN_CONTROLLED" | "CREATOR_CONNECTED";
  determined: boolean;
  unavailable: boolean;
  connections: AdminConnectionRow[];
  connectionsUnavailable?: boolean;
  campaignUnavailable?: boolean;
  creatorAccountsUnavailable?: boolean;
  hasStaleAdminConnections: boolean;
  creatorAccounts: CreatorAccountRow[];
  analyticsAccountLinks: Array<{ id: string; targetAccountId: string; sourceAccountId: string; metricPlatform: string; verifiedAt: string; revokedAt: string | null; valid: boolean; invalidReason: string | null; sourceAccount: { username: string } }>;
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
  const [linksUnavailable, setLinksUnavailable] = useState(false);
  const [campaignsTruncated, setCampaignsTruncated] = useState(false);
  const [loadingCampaigns, setLoadingCampaigns] = useState(true);
  const [campaignsError, setCampaignsError] = useState<string | null>(null);
  const [selectedCampaignId, setSelectedCampaignId] = useState<string | null>(null);
  const selectedCampaignIdRef = useRef<string | null>(null);
  selectedCampaignIdRef.current = selectedCampaignId;

  const loadCampaigns = useCallback(async () => {
    setLoadingCampaigns(true);
    setCampaignsError(null);
    try {
      const res = await fetch("/api/admin/campaigns/boosted");
      if (!res.ok) throw new Error("Failed to load boosted campaigns");
      const data = (await res.json()) as {
        unavailable: boolean;
        linksUnavailable?: boolean;
        truncated?: boolean;
        campaigns: BoostedCampaignListItem[];
      };
      setCampaignsUnavailable(data.unavailable);
      setLinksUnavailable(data.linksUnavailable === true);
      setCampaignsTruncated(data.truncated === true);
      setCampaigns(data.campaigns);
    } catch (err) {
      setCampaigns([]);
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
  const [scrapeDrafts, setScrapeDrafts] = useState<Record<string, { url: string; kind: "PAGE" | "PROFILE" }>>({});
  const detailRequestRef = useRef(0);

  const loadDetail = useCallback(async (campaignId: string) => {
    const requestId = ++detailRequestRef.current;
    setLoadingDetail(true);
    setDetailError(null);
    setDetail(null);
    try {
      const res = await fetch(`/api/admin/campaigns/${campaignId}/connected-accounts`);
      if (!res.ok) throw new Error("Failed to load this campaign's accounts");
      const next = (await res.json()) as CampaignDetail;
      if (requestId !== detailRequestRef.current || selectedCampaignIdRef.current !== campaignId) return;
      if (next.campaignId !== campaignId) throw new Error("Campaign details did not match the selected deal");
      setDetail(next);
      setScrapeDrafts(Object.fromEntries(next.creatorAccounts
        .filter(account => account.platform === "INSTAGRAM")
        .map(account => [account.id, { url: account.facebookScrapeUrl ?? "", kind: account.facebookResourceKind ?? "PAGE" }])));
    } catch (err) {
      if (requestId !== detailRequestRef.current || selectedCampaignIdRef.current !== campaignId) return;
      setDetailError(err instanceof Error ? err.message : "Failed to load");
      setDetail(null);
    } finally {
      if (requestId === detailRequestRef.current && selectedCampaignIdRef.current === campaignId) setLoadingDetail(false);
    }
  }, []);

  useEffect(() => {
    if (selectedCampaignId) void loadDetail(selectedCampaignId);
    else { ++detailRequestRef.current; setDetail(null); setLoadingDetail(false); }
  }, [selectedCampaignId, loadDetail]);

  // ── Attach ──────────────────────────────────────────────────────────────
  const [attachMode, setAttachMode] = useState<"existing" | "partner-handle">("existing");
  const [attachAccountId, setAttachAccountId] = useState("");
  // Instagram, TikTok and YouTube keep their own handles. Facebook uses
  // the attached Instagram identity and the crosspost preference below.
  const [partnerHandles, setPartnerHandles] = useState<Record<string, string>>({});
  /** Per-platform outcome of the last submit. One entry per row, never blended. */
  const [partnerRowMsg, setPartnerRowMsg] = useState<
    Record<string, { text: string; ok: boolean; warning?: boolean }>
  >({});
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
  const selectedCampaign = campaigns.find(c => c.id === selectedCampaignId);

  // Owner 2026-10-12: "make this grouped by creator becuase this is kinda
  // messy". One group per owner (keyed on email, then label), groups A-Z by
  // name; inside a group the API's order (boosted, needs review, archived)
  // is kept untouched — Array.prototype.sort is stable, and only groups sort.
  const ownerGroups = useMemo(() => {
    const groups = new Map<string, { key: string; label: string; email: string; deals: BoostedCampaignListItem[] }>();
    for (const c of campaigns) {
      const key = c.ownerEmail || c.ownerLabel || "unknown-owner";
      let group = groups.get(key);
      if (!group) {
        group = { key, label: c.ownerLabel || c.ownerEmail || "Unknown owner", email: c.ownerEmail, deals: [] };
        groups.set(key, group);
      }
      group.deals.push(c);
    }
    // Email breaks a name tie, so two same-name creators never swap on refresh.
    return [...groups.values()].sort(
      (a, b) =>
        a.label.localeCompare(b.label, undefined, { sensitivity: "base" }) ||
        (a.email ?? "").localeCompare(b.email ?? ""),
    );
  }, [campaigns]);

  // ⚠️ 2026-08-29, owner ruling (*"I shouldnt have to enter the handle 2x"*):
  // the confirm field is GONE. The typo it guarded against (a partner posting
  // to the wrong person's account) is now caught by showing the admin the
  // exact string that will be saved — the SAME `normalizePartnerHandle` the
  // server applies, so the echo can never disagree with what lands in the row.
  // This is an echo, not a second step: do not turn it back into a confirm
  // field or a modal.
  const partnerRows = useMemo(
    () =>
      PARTNER_HANDLE_PLATFORMS.filter((p) => p !== "FACEBOOK").map((p) => {
        const raw = (partnerHandles[p] ?? "").trim();
        return { platform: p, raw, echo: raw === "" ? null : normalizePartnerHandle(raw) };
      }),
    [partnerHandles],
  );
  const filledPartnerRows = partnerRows.filter((r) => r.raw !== "");
  const canSubmitPartner =
    filledPartnerRows.length > 0 && filledPartnerRows.every((r) => r.echo);

  /** POST one attach. Resolves to the message to show, never throws. */
  const postAttach = useCallback(
    async (
      campaignId: string,
      payload: Record<string, unknown>,
    ): Promise<{ ok: boolean; text: string; warning?: boolean }> => {
      try {
        const res = await fetch(`/api/admin/campaigns/${campaignId}/connected-accounts`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        });
        const body = (await res.json().catch(() => null)) as
          | { error?: string; account?: { username: string; platform: string }; readability?: { status?: string; message?: string } }
          | null;
        if (!res.ok) return { ok: false, text: body?.error ?? "Attach failed" };
        return {
          ok: true,
          warning: body?.readability?.status === "unknown",
          text: (body?.account
            ? `Attached @${body.account.username} (${body.account.platform.toLowerCase()}).`
            : "Attached.") + (body?.readability?.message ? ` ${body.readability.message}` : ""),
        };
      } catch (err) {
        return { ok: false, text: err instanceof Error ? err.message : "Attach failed" };
      }
    },
    [],
  );

  const handleAttach = useCallback(async () => {
    if (!selectedCampaignId || attaching || !attachAccountId) return;
    setAttaching(true);
    setAttachMsg(null);
    const result = await postAttach(selectedCampaignId, {
      accountId: attachAccountId,
      note: attachNote.trim() === "" ? undefined : attachNote.trim(),
    });
    setAttachMsg({ text: result.text, ok: result.ok });
    if (result.ok) {
      setAttachAccountId("");
      setAttachNote("");
    }
    // ⚠️ RELOAD ON FAILURE TOO, not only on success. A CONFLICT (or any
    // other) refusal means the world moved since this screen last loaded —
    // showing the OLD detail next to a "this changed" message would be
    // exactly the staleness this refusal exists to catch. `loadDetail`
    // already catches its own errors internally (sets `detailError`), so
    // nothing more is needed here.
    await loadDetail(selectedCampaignId);
    setAttaching(false);
  }, [selectedCampaignId, attachAccountId, attachNote, attaching, loadDetail, postAttach]);

  /**
   * Each filled row is an independent attach: Instagram can land while TikTok is refused
   * because that slot already holds a partner handle. So:
   *   · rows are posted ONE AT A TIME and each keeps its OWN outcome — a
   *     refusal never reports the run as failed, a success never hides one;
   *   · NOTHING is rolled back. An attach that landed stays landed;
   *   · a REFUSED row keeps the handle that was typed, so it can be corrected
   *     without retyping the ones that worked. A row that succeeded is
   *     cleared, so re-submitting cannot double-attach it.
   * Empty rows are skipped, they are not errors.
   */
  const handleAddPartnerHandles = useCallback(async () => {
    if (!selectedCampaignId || attaching || !canSubmitPartner) return;
    setAttaching(true);
    setAttachMsg(null);
    setPartnerRowMsg({});
    const note = attachNote.trim() === "" ? undefined : attachNote.trim();
    const rowMsgs: Record<string, { text: string; ok: boolean; warning?: boolean }> = {};
    const added: string[] = [];
    const refused: string[] = [];
    for (const row of filledPartnerRows) {
      const result = await postAttach(selectedCampaignId, {
        platform: row.platform,
        handle: row.raw,
        note,
      });
      rowMsgs[row.platform] = result;
      (result.ok ? added : refused).push(PARTNER_PLATFORM_LABEL[row.platform]);
      if (result.ok) {
        setPartnerHandles((prev) => ({ ...prev, [row.platform]: "" }));
      }
    }
    setPartnerRowMsg(rowMsgs);
    setAttachMsg({
      ok: refused.length === 0,
      text:
        refused.length === 0
          ? `Added ${added.join(", ")}.`
          : added.length === 0
            ? `Refused: ${refused.join(", ")}. Each row says why.`
            : `Added ${added.join(", ")}. Refused: ${refused.join(", ")}. Each row says why.`,
    });
    if (refused.length === 0) setAttachNote("");
    await loadDetail(selectedCampaignId);
    setAttaching(false);
  }, [
    selectedCampaignId,
    attaching,
    canSubmitPartner,
    filledPartnerRows,
    attachNote,
    loadDetail,
    postAttach,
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
    !!detail && detail.campaignId === selectedCampaignId && selectedCampaign?.boosted === true &&
    detail.connectMode === "ADMIN_CONTROLLED" && !detail.unavailable;
  const crosspostAccounts = (detail?.creatorAccounts ?? []).filter(account =>
    account.platform === "INSTAGRAM" && account.provider === PARTNER_PROVIDER &&
    account.campaignId === detail?.campaignId && !account.disconnectedAt);

  const [savingCrosspostId, setSavingCrosspostId] = useState<string | null>(null);
  const [savingScrapeId, setSavingScrapeId] = useState<string | null>(null);
  const [crosspostError, setCrosspostError] = useState<{ campaignId: string; text: string } | null>(null);
  const [scrapeMessage, setScrapeMessage] = useState<Record<string, { text: string; ok: boolean }>>({});
  const [analyticsDrafts, setAnalyticsDrafts] = useState<Record<string, string>>({});
  const [analyticsMessage, setAnalyticsMessage] = useState<Record<string, { text: string; ok: boolean }>>({});
  async function saveAnalyticsLink(target: CreatorAccountRow, metricPlatform: string, revoke = false) {
    if (!selectedCampaignId) return;
    const key = `${target.id}:${metricPlatform}`;
    const sourceId = analyticsDrafts[key];
    if (!revoke && !sourceId) return;
    const response = await fetch(`/api/admin/campaigns/${selectedCampaignId}/connected-accounts`, {
      method: "PATCH", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ analyticsTargetAccountId: target.id, metricPlatform, ...(revoke ? { revoke: true } : { analyticsSourceAccountId: sourceId }) }),
    });
    const result = await response.json().catch(() => ({}));
    setAnalyticsMessage(current => ({ ...current, [key]: { ok: response.ok, text: response.ok ? (revoke ? "Analytics link revoked." : "Analytics identity verified.") : result.error ?? "Could not save analytics identity." } }));
    await loadDetail(selectedCampaignId);
  }
  async function saveCrosspost(account: CreatorAccountRow) {
    if (!detail || !selectedCampaignId || detail.campaignId !== selectedCampaignId || !canAttach || savingCrosspostId) return;
    const campaignId = selectedCampaignId;
    const enabled = account.boostedFacebookCrosspost !== true;
    setSavingCrosspostId(account.id);
    setCrosspostError(null);
    try {
      const response = await fetch(`/api/admin/campaigns/${campaignId}/connected-accounts`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ connectedAccountId: account.id, boostedFacebookCrosspost: enabled }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error ?? "Could not save Facebook crossposting.");
      if (result.connectedAccountId !== account.id || typeof result.boostedFacebookCrosspost !== "boolean") {
        throw new Error("Could not confirm the saved Facebook setting. Refresh and try again.");
      }
      setDetail(current => current?.campaignId === campaignId ? {
        ...current,
        // The value is deal-wide: every partner Instagram row of this deal shows it.
        creatorAccounts: current.creatorAccounts.map(row => row.id === account.id || (row.campaignId === campaignId && row.provider === PARTNER_PROVIDER && row.platform === "INSTAGRAM") ? { ...row, boostedFacebookCrosspost: result.boostedFacebookCrosspost } : row),
      } : current);
    } catch (error) {
      setCrosspostError({ campaignId, text: error instanceof Error ? error.message : "Could not save Facebook crossposting." });
    } finally {
      setSavingCrosspostId(null);
    }
  }

  async function saveScrapeSource(account: CreatorAccountRow) {
    if (!detail || !selectedCampaignId || detail.campaignId !== selectedCampaignId || !canAttach || savingScrapeId) return;
    const campaignId = selectedCampaignId;
    const draft = scrapeDrafts[account.id] ?? { url: account.facebookScrapeUrl ?? "", kind: account.facebookResourceKind ?? "PAGE" };
    setSavingScrapeId(account.id);
    setScrapeMessage(current => ({ ...current, [account.id]: { text: "", ok: true } }));
    try {
      const response = await fetch(`/api/admin/campaigns/${campaignId}/connected-accounts`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ connectedAccountId: account.id, facebookScrapeUrl: draft.url.trim() || null, facebookResourceKind: draft.kind }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error ?? "Could not save the Facebook analytics URL.");
      if (result.connectedAccountId !== account.id || !(result.facebookScrapeUrl === null || typeof result.facebookScrapeUrl === "string")) {
        throw new Error("Could not confirm the saved Facebook analytics URL. Refresh and try again.");
      }
      setDetail(current => current?.campaignId === campaignId ? {
        ...current,
        creatorAccounts: current.creatorAccounts.map(row => row.id === account.id ? { ...row, facebookScrapeUrl: result.facebookScrapeUrl, facebookResourceKind: result.facebookResourceKind } : row),
      } : current);
      setScrapeDrafts(current => ({ ...current, [account.id]: { url: result.facebookScrapeUrl ?? "", kind: result.facebookResourceKind } }));
      setScrapeMessage(current => ({ ...current, [account.id]: { text: result.facebookScrapeUrl ? "Facebook analytics URL saved." : "Facebook analytics URL cleared.", ok: true } }));
    } catch (error) {
      setScrapeMessage(current => ({ ...current, [account.id]: { text: error instanceof Error ? error.message : "Could not save the Facebook analytics URL.", ok: false } }));
    } finally {
      setSavingScrapeId(null);
    }
  }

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

        {linksUnavailable && !campaignsUnavailable && (
          <p role="alert" className="mb-3 text-xs text-[var(--color-warning)]">
            Existing admin links could not be checked. Deals needing review may be missing from this list.
          </p>
        )}
        {campaignsTruncated && (
          <p role="alert" className="mb-3 text-xs text-[var(--color-warning)]">
            This list is capped at 500 Boosted deals and 500 deals with existing links. Some deals may be missing.
          </p>
        )}

        {!loadingCampaigns && campaigns.some(c => c.swelloSetup) && (
          <p
            role="alert"
            data-testid="boosted-swello-setup-count"
            className="mb-3 rounded-lg border border-[color-mix(in_srgb,var(--color-warning)_40%,transparent)] bg-[color-mix(in_srgb,var(--color-warning)_8%,var(--surface))] px-3 py-2 text-sm text-themed"
          >
            {(() => { const n = campaigns.filter(c => c.swelloSetup).length; return `${n} Boosted UGC ${n === 1 ? "Deal" : "Deals"} can't post yet.`; })()}{" "}
            Each is marked below. Open one to link it to its posting-service creator (ID from Benson), then adopt its accounts.
          </p>
        )}
        {loadingCampaigns ? (
          <p className="text-sm text-themed-dim">Loading…</p>
        ) : campaigns.length === 0 ? (
          !campaignsUnavailable && !campaignsError && !linksUnavailable && (
            <p className="text-sm text-themed-dim">
              No Boosted UGC Deals or existing admin links, live or archived. A UGC Deal becomes boosted from the creator&apos;s
              own boost flow, or from Costs → boosted UGC Deal usage.
            </p>
          )
        ) : (
          <div>
            {ownerGroups.map((group, groupIndex) => (
              <div
                key={group.key}
                role="group"
                aria-labelledby={`boosted-owner-${groupIndex}`}
                data-testid="boosted-campaign-owner-group"
                className="border-t border-themed py-3 first:border-t-0 first:pt-0 last:pb-0"
              >
                {/* WHO OWNS IT. The name alone is not enough to act on — two
                    creators can share a display name and neither is reachable
                    from one — so the email always rides with it. */}
                {/* One line at every width: the email gives way first (truncates), so
                    a separator can never be left dangling at a line end. */}
                <div className="mb-2 flex min-w-0 items-center gap-x-1.5 text-xs leading-tight">
                  <span id={`boosted-owner-${groupIndex}`} data-testid="boosted-campaign-owner" className="min-w-0 truncate font-medium text-themed">
                    {group.label}
                  </span>
                  {group.email && group.email !== group.label && (
                    <>
                      <span aria-hidden className="shrink-0 text-themed-dim">·</span>
                      <span className="min-w-0 shrink-[999] truncate text-themed-dim">{group.email}</span>
                    </>
                  )}
                  <span aria-hidden className="shrink-0 text-themed-dim">·</span>
                  <span data-testid="boosted-campaign-owner-count" className="shrink-0 text-themed-dim">
                    {group.deals.length} {group.deals.length === 1 ? "deal" : "deals"}
                  </span>
                  {group.deals.some((d) => d.swelloSetup) && (
                    <AlertTriangle
                      data-testid="boosted-campaign-owner-swello-setup"
                      role="img"
                      aria-label="Has a deal that can't post yet"
                      className="h-3.5 w-3.5 shrink-0 text-[var(--color-warning)]"
                    >
                      <title>Has a deal that can&apos;t post yet</title>
                    </AlertTriangle>
                  )}
                </div>
                <div className="flex flex-wrap gap-2">
                  {group.deals.map((c) => (
                    <button
                      key={c.id}
                      type="button"
                      onClick={() => setSelectedCampaignId(c.id)}
                      className={`inline-flex w-full sm:w-auto max-w-full min-w-0 flex-wrap sm:flex-nowrap items-center gap-2 rounded-lg border px-3 py-1.5 text-left text-sm transition-colors ${
                        selectedCampaignId === c.id
                          ? c.boosted
                            ? "glass-button-primary border-transparent"
                            : "border-[color-mix(in_srgb,var(--color-warning)_45%,transparent)] bg-[color-mix(in_srgb,var(--color-warning)_8%,var(--surface))] text-themed"
                          : "border-themed bg-[var(--surface)] text-themed hover:bg-black/[0.03] dark:hover:bg-white/[0.03]"
                      }`}
                    >
                      <span className="min-w-0 truncate max-w-[160px]">{c.name}</span>
                      {!c.boosted && (
                        <span className="rounded border border-[color-mix(in_srgb,var(--color-warning)_40%,transparent)] px-1.5 py-0.5 text-micro text-[var(--color-warning)] whitespace-normal text-left">
                          Not boosted / needs review{!c.hasLivePartnerAccount && c.hasAdminBinding ? " · audit record" : ""}
                        </span>
                      )}
                      {/* ⛳ ARCHIVED, SAID OUT LOUD (owner ruling 2026-09-06). An
                          archived boosted UGC deal is no longer charged and no longer
                          eats a plan-included slot, but its partner-run accounts are
                          still attached until staff detach them — so it stays on this
                          list, badged, sorted last, and never counted as live. */}
                      {c.archived && (
                        <span
                          data-testid="boosted-campaign-archived"
                          title="Archived. No longer charged, but its partner-run accounts are still attached."
                          className="shrink-0 rounded border border-themed px-1.5 py-0.5 text-micro uppercase tracking-wide text-themed-dim"
                        >
                          Archived
                        </span>
                      )}
                      {/* ⛔ NOT ON AN ARCHIVED ROW. "Needs an account attached" is an
                          instruction to go and attach one; on a torn-down deal that is
                          the opposite of what staff should do. Absence of accounts on
                          an archived deal is the finished state, not a backlog item. */}
                      {c.swelloSetup && (
                        <span
                          data-testid="boosted-campaign-swello-setup"
                          title={SWELLO_SETUP_COPY[c.swelloSetup]}
                          className={`shrink-0 rounded border px-1.5 py-0.5 text-micro ${selectedCampaignId === c.id && c.boosted ? "border-current text-current" : "border-[color-mix(in_srgb,var(--color-warning)_40%,transparent)] text-[var(--color-warning)]"}`}
                        >
                          Can&apos;t post yet
                        </span>
                      )}
                      {c.boosted && c.needsAttach === true && !c.archived && (
                        <span
                          title="Boosted with no account attached yet"
                          className="w-1.5 h-1.5 rounded-full bg-[var(--color-warning)] shrink-0"
                        />
                      )}
                      {c.boosted && c.needsAttach === null && (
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
              </div>
            ))}
          </div>
        )}
      </Card>

      {/* ── Selected campaign's detail ───────────────────────────────────── */}
      {/* First thing in the detail: a blocked Boosted deal names its missing step. */}
      {selectedCampaign?.swelloSetup && (
        <p role="alert" data-testid="boosted-swello-setup-warning" className="rounded-lg border border-[color-mix(in_srgb,var(--color-warning)_40%,transparent)] bg-[color-mix(in_srgb,var(--color-warning)_8%,var(--surface))] px-4 py-3 text-sm text-themed">
          {SWELLO_SETUP_COPY[selectedCampaign.swelloSetup]}
        </p>
      )}
      {selectedCampaignId && (
        <Card className="p-5">
          {loadingDetail ? (
            <p className="text-sm text-themed-dim">Loading…</p>
          ) : detailError ? (
            <div className="rounded-xl border border-[color-mix(in_srgb,var(--color-danger)_40%,transparent)] bg-[color-mix(in_srgb,var(--color-danger)_5%,transparent)] p-4 text-sm text-[var(--color-danger)]">
              {detailError}
            </div>
          ) : detail && detail.campaignId === selectedCampaignId ? (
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
                    This UGC deal has an admin connection record but is no longer
                    boosted. Check the account list and audit trail to confirm whether
                    the account is still linked. This view is read-only until the deal is boosted.
                  </p>
                </div>
              )}

              {(detail.creatorAccountsUnavailable || detail.connectionsUnavailable || detail.campaignUnavailable) && (
                <div role="alert" className="rounded-lg border border-[color-mix(in_srgb,var(--color-warning)_40%,transparent)] p-3 text-xs text-themed">
                  Account details could not be fully checked. A blank list here does not mean there are no links. Refresh and review again.
                </div>
              )}

              {selectedCampaign?.boosted === false && (
                <div className="rounded-lg border border-themed p-3 text-sm text-themed">
                  <p className="font-medium">Not boosted / needs review</p>
                  <p className="mt-1 text-xs text-themed-muted">Current partner account links on this deal:</p>
                  {detail.creatorAccounts.some(a => a.provider === PARTNER_PROVIDER && a.campaignId === detail.campaignId && !a.disconnectedAt) ? (
                    <ul className="mt-2 flex flex-wrap gap-2">
                      {detail.creatorAccounts.filter(a => a.provider === PARTNER_PROVIDER && a.campaignId === detail.campaignId && !a.disconnectedAt).map(a => (
                        <li key={a.id} className="rounded border border-themed px-2 py-1 text-xs break-all">{platformDisplayName(a.platform)} · @{a.username}{a.platform === "INSTAGRAM" ? ` · Trial reels: ${trialReelState(a.swelloTrialReelEligible)}` : ""}</li>
                      ))}
                    </ul>
                  ) : detail.creatorAccountsUnavailable || detail.campaignUnavailable ? (
                    <p className="mt-2 text-xs text-[var(--color-warning)]">Partner account links could not be checked.</p>
                  ) : (
                    <p className="mt-2 text-xs text-themed-dim">No current partner account link found. Review the audit record below.</p>
                  )}
                </div>
              )}

              {/* Attach */}
              {selectedCampaign?.boosted !== false && <div className="border-t border-themed pt-4">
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
                    . Type each handle the partner runs next to its platform,
                    and leave a row empty when they do not run that one. Check
                    every preview before you add them. Never a password: the
                    login handover happens on the call.
                  </p>
                )}
                {attachMode === "existing" ? (
                  <div className="mb-2 flex flex-wrap items-end gap-2">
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
                          {platformDisplayName(a.platform)} · @{a.username}
                          {youtubeRouteLabel(a)}
                          {a.provider === PARTNER_PROVIDER ? " · partner" : ""}
                          {a.campaignId ? " (currently on another campaign)" : ""}
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>
                ) : (
                  /* Independent handle rows; Facebook crossposts from Instagram. */
                  <div className="mb-2 space-y-2" data-testid="partner-handle-rows">
                    {partnerRows.map((row) => {
                      const label = PARTNER_PLATFORM_LABEL[row.platform];
                      const msg = partnerRowMsg[row.platform];
                      return (
                        <div
                          key={row.platform}
                          className="flex flex-wrap items-center gap-2"
                        >
                          <label
                            htmlFor={`partner-handle-${row.platform}`}
                            className="w-24 shrink-0 text-sm text-themed"
                          >
                            {label}
                          </label>
                          <div className="min-w-[180px] flex-1">
                            <input
                              id={`partner-handle-${row.platform}`}
                              aria-label={`${label} handle`}
                              value={partnerHandles[row.platform] ?? ""}
                              onChange={(e) => {
                                const next = e.target.value;
                                setPartnerHandles((prev) => ({
                                  ...prev,
                                  [row.platform]: next,
                                }));
                                // The last submit's verdict is about the OLD
                                // text; retyping makes it stale, so drop it.
                                setPartnerRowMsg((prev) => {
                                  if (!prev[row.platform]) return prev;
                                  const copy = { ...prev };
                                  delete copy[row.platform];
                                  return copy;
                                });
                              }}
                              placeholder="Handle (no @)"
                              autoComplete="off"
                              disabled={!canAttach}
                              className={inputCls("disabled:opacity-40")}
                            />
                          </div>
                          {(msg || row.raw !== "") && (
                            <p
                              role="status"
                              data-testid={`partner-row-msg-${row.platform}`}
                              className={`basis-full ps-[6.5rem] text-xs ${
                                msg
                                  ? msg.warning
                                    ? "text-[var(--color-warning)]"
                                    : msg.ok
                                    ? "text-[var(--color-success)]"
                                    : "text-[var(--color-danger)]"
                                  : row.echo
                                    ? "text-themed-muted"
                                    : "text-[var(--color-danger)]"
                              }`}
                            >
                              {msg ? (
                                msg.text
                              ) : row.echo ? (
                                <>
                                  Will be saved as{" "}
                                  <span className="font-medium text-themed">
                                    @{row.echo}
                                  </span>{" "}
                                  on {label}. Check it against the call notes
                                  before you add it.
                                </>
                              ) : (
                                "That is not a usable handle. Public username only, no spaces, no login details."
                              )}
                            </p>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
                <div className="flex flex-wrap items-end gap-2">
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
                    onClick={() =>
                      void (attachMode === "partner-handle"
                        ? handleAddPartnerHandles()
                        : handleAttach())
                    }
                    disabled={
                      !canAttach ||
                      attaching ||
                      (attachMode === "existing" ? !attachAccountId : !canSubmitPartner)
                    }
                    className="px-3.5 py-1.5 rounded-lg glass-button-primary text-sm font-medium disabled:opacity-40"
                  >
                    {attaching
                      ? attachMode === "partner-handle"
                        ? "Adding…"
                        : "Attaching…"
                      : attachMode === "partner-handle"
                        ? "Add handles"
                        : "Attach"}
                  </button>
                </div>
                {attachMsg && (
                  <p
                    className={`mt-2 text-xs ${attachMsg.ok ? "text-[var(--color-success)]" : "text-[var(--color-danger)]"}`}
                    role="status"
                  >
                    {attachMsg.text}
                  </p>
                )}
              </div>}

              {canAttach && (
                <div className="border-t border-themed pt-4 space-y-3">
                  <p className={labelCls}>Verified analytics identity</p>
                  <p className="text-xs text-themed-muted">Choose the exact live Post for Me account that represents each partner account. This is audited and rechecked on every refresh.</p>
                  {(detail?.creatorAccounts ?? []).filter(a => a.provider === PARTNER_PROVIDER && a.platform !== "FACEBOOK" && a.platform !== "SNAPCHAT" && a.campaignId === detail.campaignId).flatMap(target => {
                    const platforms = target.platform === "INSTAGRAM" ? ["INSTAGRAM", ...(target.swelloFacebookLinked === true ? ["FACEBOOK"] : [])] : [target.platform];
                    return platforms.map(metricPlatform => {
                      const key = `${target.id}:${metricPlatform}`;
                      const recorded = detail.analyticsAccountLinks?.find(link => link.targetAccountId === target.id && link.metricPlatform === metricPlatform);
                      const current = recorded?.valid ? recorded : null;
                      const sources = detail.creatorAccounts.filter(a => a.provider === "POST_FOR_ME" && a.platform === metricPlatform && !a.disconnectedAt);
                      return <div key={key} className="rounded-lg border border-themed p-3 space-y-2">
                        <p className="text-sm text-themed">@{target.username} · {platformDisplayName(metricPlatform)}</p>
                        {current && <p className="text-xs text-themed-muted">Verified source: @{current.sourceAccount.username}</p>}
                        {recorded && !recorded.valid && <p className="text-xs text-[var(--color-warning)]">Recorded source @{recorded.sourceAccount.username} is {recorded.invalidReason === "REVOKED" ? "revoked" : "stale"} and is not used.</p>}
                        <div className="flex flex-wrap gap-2">
                          <select aria-label={`Analytics source for @${target.username} ${metricPlatform}`} value={analyticsDrafts[key] ?? ""} onChange={e => setAnalyticsDrafts(d => ({ ...d, [key]: e.target.value }))} className={inputCls("min-w-[220px]")}>
                            <option value="">Select exact source…</option>
                            {sources.map(source => <option key={source.id} value={source.id}>@{source.username}</option>)}
                          </select>
                          <button type="button" disabled={!analyticsDrafts[key]} onClick={() => void saveAnalyticsLink(target, metricPlatform)} className="px-3.5 py-1.5 rounded-lg glass-button-secondary text-sm disabled:opacity-40">Verify link</button>
                          {current && <button type="button" onClick={() => void saveAnalyticsLink(target, metricPlatform, true)} className="px-3.5 py-1.5 rounded-lg glass-button-secondary text-sm">Revoke</button>}
                        </div>
                        {analyticsMessage[key] && <p role={analyticsMessage[key].ok ? "status" : "alert"} className={`text-xs ${analyticsMessage[key].ok ? "text-[var(--color-success)]" : "text-[var(--color-danger)]"}`}>{analyticsMessage[key].text}</p>}
                      </div>;
                    });
                  })}
                  {/* Snapchat has no views source, so it is never offered here; say so. */}
                  {(detail?.creatorAccounts ?? []).filter(a => a.provider === PARTNER_PROVIDER && a.platform === "SNAPCHAT" && a.campaignId === detail.campaignId && !a.disconnectedAt).map(a => (
                    <p key={a.id} data-testid="analytics-snapchat-note" className="text-xs text-themed-dim">@{a.username} · Snapchat: Snapchat views are not tracked yet.</p>
                  ))}
                </div>
              )}

              {canAttach && (
                <div className="border-t border-themed pt-4 space-y-3">
                  <div className="flex items-center justify-between gap-3">
                    <p className={labelCls}>Instagram → Facebook</p>
                    <button type="button" onClick={() => void loadDetail(detail.campaignId)} disabled={savingCrosspostId !== null} className="text-xs text-themed-muted hover:text-themed disabled:opacity-40">Refresh Facebook status</button>
                  </div>
                  <p className="text-xs text-themed-muted">Facebook uses the same Instagram account. Attach Instagram first, then choose whether its Boosted posts also go to its linked Facebook page.</p>
                  {crosspostAccounts.length === 0 && (
                    <div className="rounded-lg border border-themed p-3 space-y-1">
                      <label className="flex items-center justify-between gap-3 text-sm text-themed">
                        <span>Crosspost to Facebook</span>
                        <Switch aria-label="Crosspost to Facebook" aria-describedby="facebook-crosspost-unavailable" checked={false} disabled className="shrink-0" />
                      </label>
                      <p id="facebook-crosspost-unavailable" className="text-xs text-themed-muted">Crossposting not connected. Attach a Boosted Instagram account first, then confirm its Facebook connection with the posting provider.</p>
                    </div>
                  )}
                  {crosspostAccounts.map(account => (
                    <div key={account.id} className="rounded-lg border border-themed p-3 space-y-1">
                      <label className="flex items-center justify-between gap-3 text-sm text-themed">
                        <span className="min-w-0 break-words">Crosspost @{account.username} to Facebook</span>
                        <Switch aria-label={`Crosspost @${account.username} to Facebook`} checked={account.boostedFacebookCrosspost === true}
                          disabled={savingCrosspostId !== null}
                          onCheckedChange={() => void saveCrosspost(account)} className="shrink-0" />
                      </label>
                      <p className="text-xs text-themed-muted">{account.swelloFacebookLinked === true ? "Facebook page linked." : account.swelloFacebookLinked === false ? "No linked Facebook page." : "Facebook page link not confirmed. Refresh after checking the posting provider."} This setting does not connect a page.</p>
                      {account.boostedFacebookCrosspost === true && account.swelloFacebookLinked !== true && <p className="text-xs text-themed-muted">Waiting for the Facebook link in Swello. Posts go to Instagram only.</p>}
                      <div className="pt-3 mt-3 border-t border-themed space-y-2">
                        <div className="grid gap-2 sm:grid-cols-[9rem_minmax(0,1fr)_auto] sm:items-end">
                          <label className="text-xs text-themed-muted">
                            Public account type
                            <select
                              aria-label={`Facebook public account type for @${account.username}`}
                              value={scrapeDrafts[account.id]?.kind ?? account.facebookResourceKind ?? "PAGE"}
                              onChange={event => setScrapeDrafts(current => ({ ...current, [account.id]: { url: current[account.id]?.url ?? account.facebookScrapeUrl ?? "", kind: event.target.value as "PAGE" | "PROFILE" } }))}
                              disabled={savingScrapeId === account.id}
                              className={inputCls("mt-1 disabled:opacity-40")}
                            >
                              <option value="PAGE">Page</option>
                              <option value="PROFILE">Public profile</option>
                            </select>
                          </label>
                          <label className="text-xs text-themed-muted">
                            Facebook URL (optional)
                            <input
                              type="url"
                              aria-label={`Facebook Page or public-profile URL for @${account.username}`}
                              value={scrapeDrafts[account.id]?.url ?? account.facebookScrapeUrl ?? ""}
                              onChange={event => setScrapeDrafts(current => ({ ...current, [account.id]: { url: event.target.value, kind: current[account.id]?.kind ?? account.facebookResourceKind ?? "PAGE" } }))}
                              placeholder="https://www.facebook.com/username"
                              disabled={savingScrapeId === account.id}
                              className={inputCls("mt-1 disabled:opacity-40")}
                            />
                          </label>
                          <button
                            type="button"
                            aria-label={`${(scrapeDrafts[account.id]?.url ?? account.facebookScrapeUrl ?? "").trim() ? "Save" : "Clear"} Facebook analytics URL for @${account.username}`}
                            onClick={() => void saveScrapeSource(account)}
                            disabled={savingScrapeId === account.id}
                            className="px-3.5 py-1.5 rounded-lg glass-button-secondary text-sm font-medium disabled:opacity-40"
                          >
                            {savingScrapeId === account.id ? "Saving…" : (scrapeDrafts[account.id]?.url ?? account.facebookScrapeUrl ?? "").trim() ? "Save URL" : "Clear URL"}
                          </button>
                        </div>
                        <p className="text-xs text-themed-muted">Used to find public Facebook posts for analytics. Does not connect or enable posting; Boosted publishing still uses Instagram cross-posting.</p>
                        {scrapeMessage[account.id]?.text && <p role={scrapeMessage[account.id].ok ? "status" : "alert"} className={`text-xs ${scrapeMessage[account.id].ok ? "text-[var(--color-success)]" : "text-[var(--color-danger)]"}`}>{scrapeMessage[account.id].text}</p>}
                      </div>
                    </div>
                  ))}
                  {crosspostError?.campaignId === detail.campaignId && <p role="alert" className="text-xs text-[var(--color-danger)]">{crosspostError.text}</p>}
                  {detail.creatorAccounts.filter(account => account.platform === "FACEBOOK" && account.provider === PARTNER_PROVIDER && account.campaignId === detail.campaignId).map(account => <p key={account.id} className="text-xs text-themed-dim">Legacy Facebook account: @{account.username}. Existing account retained.</p>)}
                </div>
              )}

              {/* Every live partner account on this deal, including ones the
                  posting-service sync imported (those have no audit row). */}
              {selectedCampaign?.boosted !== false && (
                <div className="border-t border-themed pt-4" data-testid="deal-partner-accounts">
                  <p className={labelCls}>Accounts on this deal</p>
                  {detail.creatorAccounts.some(a => a.provider === PARTNER_PROVIDER && a.campaignId === detail.campaignId && !a.disconnectedAt) ? (
                    <ul className="space-y-1.5">
                      {detail.creatorAccounts.filter(a => a.provider === PARTNER_PROVIDER && a.campaignId === detail.campaignId && !a.disconnectedAt).map(a => (
                        <li key={a.id} className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5 rounded-lg border border-themed px-3 py-2 text-sm text-themed">
                          <span className="min-w-0 break-all">{platformDisplayName(a.platform)} · @{a.username}</span>
                          {a.platform === "INSTAGRAM" && <span className="text-xs text-themed-muted">Trial reels: {trialReelState(a.swelloTrialReelEligible)}</span>}
                          {a.platform === "SNAPCHAT" && <span className="text-xs text-themed-muted">Views not tracked yet</span>}
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <p className="text-sm text-themed-dim">{detail.creatorAccountsUnavailable || detail.campaignUnavailable ? "Partner accounts could not be checked." : "No partner accounts on this deal yet."}</p>
                  )}
                </div>
              )}

              {/* Audit trail */}
              <div className="border-t border-themed pt-4">
                <p className={labelCls}>
                  Audit trail ({detail.connectionsUnavailable ? "unknown" : detail.connections.length})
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
                      : detail.connectionsUnavailable
                      ? "Admin connection records could not be checked. Refresh and review again."
                      : "No admin connections yet."}
                  </p>
                ) : (
                  <div>
                    <div className="space-y-2 sm:hidden">
                      {detail.connections.map(c => {
                        const account = detail.creatorAccounts.find(a => a.id === c.connectedAccountId);
                        const label = account ? `${platformDisplayName(account.platform)} · @${account.username}` : c.connectedAccountId;
                        const live = c.detachedAt === null;
                        return <div key={c.id} className="rounded-lg border border-themed p-3 text-xs space-y-1 text-themed-muted">
                          <p className="break-all text-sm text-themed">{label}</p>
                          <p>{live && detail.creatorAccountsUnavailable ? "Account link could not be checked" : live && account?.campaignId !== detail.campaignId ? "Record only · account not linked" : live ? "Live" : `Detached ${formatWhen(c.detachedAt!)}`}</p>
                          <p>Connected by {c.connectedByAdminId} · {formatWhen(c.connectedAt)}</p>
                          {c.note && <p className="break-words">{c.note}</p>}
                          {live && selectedCampaign?.boosted === true && <button type="button" onClick={() => void handleDetach(c.connectedAccountId, label)} disabled={detachingAccountId === c.connectedAccountId} className="inline-flex items-center gap-1 text-[var(--color-danger)] disabled:opacity-40"><Unlink className="w-3 h-3" />{detachingAccountId === c.connectedAccountId ? "Detaching…" : "Detach"}</button>}
                        </div>;
                      })}
                    </div>
                    <div className="hidden sm:block overflow-x-auto"><table className="w-full text-sm">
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
                            ? `${platformDisplayName(account.platform)} · @${account.username}`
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
                                  {live && detail.creatorAccountsUnavailable
                                    ? "Account link could not be checked"
                                    : live && account?.campaignId !== detail.campaignId
                                    ? "Record only · account not linked"
                                    : live ? "Live" : `Detached ${formatWhen(c.detachedAt!)}`}
                                </span>
                              </td>
                              <td className="py-1.5">
                                {live && selectedCampaign?.boosted === true && (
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
                    </table></div>
                  </div>
                )}
              </div>
            </div>
          ) : null}
        </Card>
      )}
      {selectedCampaignId && selectedCampaign?.boosted === true && detail?.campaignId === selectedCampaignId && detail.connectMode === "ADMIN_CONTROLLED" && !detail.unavailable ? <AdminSwelloMapping key={selectedCampaignId} campaignId={selectedCampaignId} /> : null}
    </div>
  );
}
