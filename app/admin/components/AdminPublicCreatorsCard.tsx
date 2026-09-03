"use client";

import { useCallback, useEffect, useState } from "react";
import {
  Activity,
  AlertTriangle,
  BarChart3,
  CheckCircle2,
  Instagram,
  Plus,
  RefreshCw,
  Sparkles,
  Users,
  Youtube,
} from "lucide-react";
import { RippleLoader } from "@/components/shadcn/ripple-loader";
import { StatCard, type InspirationStats } from "./AdminUI";
import {
  readAdminApiResponse,
  describeAdminApiError,
} from "@/lib/admin/api-fetch";
import { formatHandle } from "@/lib/platform-display";

/**
 * Public-creator corpus tools: the add-creator form, the bulk refresh, and the
 * seven corpus counters.
 *
 * MOVED here from the admin STATS tab (owner ask 2026-08-20: "why is this on
 * stats page on admin panel it should be combined into the inspiration page").
 * Stats is a read-only platform dashboard; this block is inspiration
 * AUTHORING — it adds creators to the corpus and re-scrapes them — so it
 * belongs next to the corpus tools it feeds (Niches, Popular Creators, To
 * review, All Creators).
 *
 * It is SELF-CONTAINED on purpose. On the stats tab it was eight props
 * (`inspirationStats`, `refreshingCreators`, `refreshResult`,
 * `addCreatorPlatform`, `addCreatorUsername`, `addingCreator`,
 * `onBulkRefresh`, `onAddCreator`) plus the matching state and two handlers in
 * app/admin/page.tsx, threaded through a component that used none of it for
 * anything else. Owning its own fetch — the same shape
 * `components/inspiration/AllCreatorsSection.tsx` already uses — deletes all
 * of that rather than re-threading it into a second parent.
 *
 * It renders ABOVE the sub-view switcher, not as a sixth sub-view: the
 * counters describe the whole corpus that every sub-view slices, and the
 * add-creator form is the one action that has no home in any single slice.
 */
export function AdminPublicCreatorsCard() {
  const [data, setData] = useState<InspirationStats | null>(null);
  const [platform, setPlatform] = useState<"INSTAGRAM" | "TIKTOK">("INSTAGRAM");
  const [username, setUsername] = useState("");
  const [adding, setAdding] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await fetch("/api/admin/inspiration");
      if (res.ok) setData(await res.json());
    } catch {
      // A failed counters fetch leaves the tiles in their loading state; the
      // add/refresh actions below still work and report their own errors.
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const bulkRefresh = async () => {
    setRefreshing(true);
    setNotice(null);
    try {
      const res = await fetch("/api/admin/inspiration", { method: "POST" });
      const body = await readAdminApiResponse<{ message?: string }>(res);
      setNotice(body?.message ?? "Refresh queued");
      load();
    } catch (err) {
      setNotice(`Refresh failed: ${describeAdminApiError(err)}`);
    } finally {
      setRefreshing(false);
      setTimeout(() => setNotice(null), 8000);
    }
  };

  const addCreator = async () => {
    const trimmed = username.toLowerCase().trim().replace(/^@/, "");
    if (!trimmed) return;
    setAdding(true);
    setNotice(null);
    try {
      const res = await fetch("/api/admin/inspiration", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ platform, username: trimmed }),
      });
      // PUT ENQUEUES a scrape job, it does not scrape synchronously — the copy
      // says "queued" for exactly that reason.
      const body = await readAdminApiResponse<{
        creator?: { username?: string; platform?: string };
        queued?: boolean;
        note?: string;
      }>(res);
      const handle = body?.creator?.username ?? trimmed;
      const plat = body?.creator?.platform ?? platform;
      const note = body?.note ? ` Note: ${body.note}` : "";
      setNotice(
        body?.queued
          ? `Queued scrape for ${formatHandle(handle)} (${plat}). Videos will appear in a couple of minutes.${note}`
          : `Saved ${formatHandle(handle)} (${plat}).${note}`,
      );
      setUsername("");
      load();
    } catch (err) {
      setNotice(`Failed to add creator: ${describeAdminApiError(err)}`);
    } finally {
      setAdding(false);
      setTimeout(() => setNotice(null), 8000);
    }
  };

  return (
    <div data-testid="admin-public-creators">
      <div className="mb-3 flex items-center justify-between gap-3">
        <h2 className="text-body-sm text-themed flex items-center gap-2">
          <Sparkles className="h-4 w-4 text-themed-dim" />
          Public Creators
        </h2>
        <button
          onClick={bulkRefresh}
          disabled={refreshing}
          className="flex items-center gap-1.5 rounded-lg bg-[color-mix(in_srgb,var(--color-warning)_12%,transparent)] px-3 py-1.5 text-xs font-medium text-[var(--color-warning)] transition-colors hover:bg-[color-mix(in_srgb,var(--color-warning)_20%,transparent)] disabled:opacity-50"
        >
          {refreshing ? (
            <RippleLoader variant="inline" hideLabel color="current" label="Loading" size={14} />
          ) : (
            <RefreshCw className="h-3.5 w-3.5" />
          )}
          Refresh All Creators
        </button>
      </div>

      {notice && (
        <div className="mb-4 rounded-lg bg-[color-mix(in_srgb,var(--color-success)_12%,transparent)] px-3 py-2 text-sm text-[var(--color-success)]">
          {notice}
        </div>
      )}

      <div className="mb-4 rounded-xl border border-themed bg-[var(--surface)] p-6">
        <h3 className="text-caption text-themed-muted mb-3">Add Public Creator</h3>
        <div className="flex items-center gap-3">
          <div className="flex overflow-hidden rounded-lg border border-themed">
            <button
              type="button"
              onClick={() => setPlatform("INSTAGRAM")}
              className={`flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium transition-colors ${
                platform === "INSTAGRAM"
                  ? "bg-[color-mix(in_srgb,var(--color-primary)_12%,transparent)] text-[var(--color-primary)]"
                  : "bg-[var(--surface-secondary)] text-themed-muted hover:text-themed"
              }`}
            >
              <Instagram className="h-3.5 w-3.5" />
              IG
            </button>
            <button
              type="button"
              onClick={() => setPlatform("TIKTOK")}
              className={`flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium transition-colors ${
                platform === "TIKTOK"
                  ? "bg-[var(--surface-hover)] text-themed"
                  : "bg-[var(--surface-secondary)] text-themed-muted hover:text-themed"
              }`}
            >
              <Activity className="h-3.5 w-3.5" />
              TT
            </button>
          </div>
          <input
            type="text"
            placeholder="username"
            value={username}
            onChange={(e) => setUsername(e.target.value.toLowerCase())}
            onKeyDown={(e) => {
              if (e.key === "Enter") addCreator();
            }}
            className="flex-1 rounded-lg border border-themed bg-[var(--surface-secondary)] px-3 py-1.5 text-sm text-themed placeholder:text-themed-dim focus:border-[color-mix(in_srgb,var(--color-primary)_30%,transparent)] focus:outline-none"
          />
          <button
            onClick={addCreator}
            disabled={adding || !username.trim()}
            className="flex items-center gap-1.5 rounded-lg bg-[color-mix(in_srgb,var(--color-success)_12%,transparent)] px-3 py-1.5 text-xs font-medium text-[var(--color-success)] transition-colors hover:bg-[color-mix(in_srgb,var(--color-success)_20%,transparent)] disabled:opacity-50"
          >
            {adding ? (
              <RippleLoader variant="inline" hideLabel color="current" label="Loading" size={14} />
            ) : (
              <Plus className="h-3.5 w-3.5" />
            )}
            Add
          </button>
        </div>
      </div>

      {data ? (
        <>
          <div className="grid grid-cols-2 gap-4 md:grid-cols-4">
            <StatCard label="Total Creators" value={data.stats.totalCreators} icon={Users} color="amber" />
            <StatCard label="Total Videos" value={data.stats.totalVideos} icon={Sparkles} color="blue" />
            <StatCard label="Scraped (24h)" value={data.stats.recentlyScraped} icon={CheckCircle2} color="green" />
            <StatCard label="With Errors" value={data.stats.withErrors} icon={AlertTriangle} color="red" />
          </div>
          <div className="mt-4 grid grid-cols-3 gap-4">
            <StatCard label="Instagram Creators" value={data.stats.igCreators} icon={Instagram} color="secondary" />
            <StatCard label="TikTok Creators" value={data.stats.ttCreators} icon={Activity} color="primary" />
            <StatCard label="YouTube Creators" value={data.stats.ytCreators} icon={Youtube} color="red" />
            <StatCard label="UGC Deals Using" value={data.stats.campaignsUsingInspiration} icon={BarChart3} color="green" />
          </div>
        </>
      ) : (
        <div className="text-sm text-themed-muted">Loading inspiration stats...</div>
      )}
    </div>
  );
}
