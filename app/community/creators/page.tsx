"use client";

/**
 * Community LEADER members page — full cross-brand member list. Mirrors
 * `app/brand/creators/page.tsx` but aggregates each member across ALL their
 * campaigns/brands and adds a per-row "View as" read-only entry. Metrics-only:
 * earnings shown read-only, no payment actions. See docs/plans/community-feature.md.
 */
import { useCallback, useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { motion } from "framer-motion";
import {
  Users,
  Eye,
  Video,
  DollarSign,
  Building2,
  ArrowUpDown,
  Eye as EyeIcon,
  Trash2,
} from "lucide-react";
import { GlassCard } from "@/components/ui/GlassCard";
import { Button } from "@/components/ui/Button";
import { Spinner } from "@/components/ui/Spinner";
import { useToast } from "@/lib/toast-context";
import { useImpersonation } from "@/components/ImpersonationBanner";
import { RemoveCreatorDialog } from "@/components/brand/RemoveCreatorDialog";
import { CommunityInviteCard } from "@/components/community/CommunityInviteCard";
import { ViewProfileButton } from "@/components/marketplace/ViewProfileButton";
import type { CommunityMemberRowWithEarnings } from "@/lib/community/types";

interface CreatorRow extends CommunityMemberRowWithEarnings {
  platforms: string[];
  connectedAccountCount: number;
  publicProfileUrl: string | null;
}

type SortKey = "name" | "videoCount" | "totalViews" | "brandCount" | "totalEarnings";
type SortDir = "asc" | "desc";

function formatNumber(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`;
  return String(n);
}

function formatMoney(n: number): string {
  return n.toLocaleString("en-US", { style: "currency", currency: "USD" });
}

export default function CommunityCreatorsPage() {
  const router = useRouter();
  const toast = useToast();
  const { readOnly } = useImpersonation();
  const [creators, setCreators] = useState<CreatorRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [sortKey, setSortKey] = useState<SortKey>("totalViews");
  const [sortDir, setSortDir] = useState<SortDir>("desc");
  const [viewingAs, setViewingAs] = useState<string | null>(null);
  // Remove-member flow: pending-confirmation row (or null) + the row whose
  // DELETE is in flight (drives the spinner).
  const [pendingRemove, setPendingRemove] = useState<CreatorRow | null>(null);
  const [removingId, setRemovingId] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch("/api/community/creators");
      if (!res.ok) throw new Error("load-failed");
      const data: { creators: CreatorRow[] } = await res.json();
      setCreators(data.creators);
    } catch {
      toast.error("Failed to load creators");
    } finally {
      setLoading(false);
    }
  }, [toast]);

  useEffect(() => {
    load();
  }, [load]);

  const viewAs = useCallback(
    async (creatorId: string) => {
      setViewingAs(creatorId);
      try {
        const res = await fetch(`/api/community/impersonate/${creatorId}`, {
          method: "POST",
        });
        if (!res.ok) {
          const body = await res
            .json()
            .catch(() => ({ error: "Could not start view-as session" }));
          throw new Error(body.error ?? `HTTP ${res.status}`);
        }
        const body: { redirect?: string } = await res.json();
        router.push(body.redirect ?? "/dashboard");
      } catch (err: unknown) {
        toast.error(
          err instanceof Error ? err.message : "Could not start view-as session",
        );
        setViewingAs(null);
      }
    },
    [router, toast],
  );

  // Confirm + execute removal of a member. Optimistically drops the row, DELETEs
  // the membership, then refetches. Rolls back the prior roster on failure.
  const confirmRemove = useCallback(async () => {
    if (!pendingRemove) return;
    if (removingId) return; // a removal is already in flight — ignore re-entry
    const member = pendingRemove;
    const prev = creators;
    setRemovingId(member.creatorId);
    setCreators((cur) => cur.filter((c) => c.creatorId !== member.creatorId));
    try {
      const res = await fetch(`/api/community/creators/${member.creatorId}`, {
        method: "DELETE",
      });
      // 404 = already removed (idempotent — duplicate/concurrent confirm). Treat
      // as success: keep the optimistic removal, never roll back. Only a real
      // error rolls back.
      if (!res.ok && res.status !== 404) {
        const body = await res
          .json()
          .catch(() => ({ error: "Could not remove member" }));
        throw new Error(body.error ?? `HTTP ${res.status}`);
      }
      toast.success(`${member.name ?? "Member"} removed from your community`);
      setPendingRemove(null);
      await load();
    } catch (err: unknown) {
      setCreators(prev);
      toast.error(
        err instanceof Error ? err.message : "Could not remove member",
      );
    } finally {
      setRemovingId(null);
    }
  }, [pendingRemove, removingId, creators, toast, load]);

  const sorted = useMemo(() => {
    return [...creators].sort((a, b) => {
      let cmp = 0;
      switch (sortKey) {
        case "name":
          cmp = (a.name ?? "").localeCompare(b.name ?? "");
          break;
        case "videoCount":
          cmp = a.videoCount - b.videoCount;
          break;
        case "totalViews":
          cmp = a.totalViews - b.totalViews;
          break;
        case "brandCount":
          cmp = a.brandCount - b.brandCount;
          break;
        case "totalEarnings":
          cmp = a.totalEarnings - b.totalEarnings;
          break;
      }
      return sortDir === "asc" ? cmp : -cmp;
    });
  }, [creators, sortKey, sortDir]);

  const toggleSort = (key: SortKey) => {
    if (key === sortKey) {
      setSortDir((prev) => (prev === "asc" ? "desc" : "asc"));
    } else {
      setSortKey(key);
      setSortDir("desc");
    }
  };

  const stats = [
    { label: "Creators", value: String(creators.length), icon: Users, color: "text-blue-500" },
    {
      label: "Total Videos",
      value: formatNumber(creators.reduce((s, c) => s + c.videoCount, 0)),
      icon: Video,
      color: "text-violet-500",
    },
    {
      label: "Total Views",
      value: formatNumber(creators.reduce((s, c) => s + c.totalViews, 0)),
      icon: Eye,
      color: "text-cyan-500",
    },
    {
      label: "Total Earnings",
      value: formatMoney(creators.reduce((s, c) => s + c.totalEarnings, 0)),
      icon: DollarSign,
      color: "text-emerald-500",
    },
  ];

  if (loading) {
    return (
      <div className="flex h-[50vh] items-center justify-center">
        <Spinner size="lg" />
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold tracking-tight text-themed">
          Your{" "}
          <span className="font-display italic text-blue-600 dark:text-blue-400">
            creators
          </span>
        </h1>
        <p className="mt-1 text-sm text-themed-muted">
          Every creator in your community, aggregated across all their brands.
        </p>
      </div>

      {/* Invite creators — code + link + email, plus the sent-invites list.
          Moved here from the team page (which now manages only the leadership
          team) so inviting creators lives with the creators roster. Hidden
          while "viewing as" a member: the acting session is the member's, so
          the leader-guarded invites API isn't theirs to call. */}
      {!readOnly && <CommunityInviteCard onInvited={load} />}

      <div className="surface-card p-0 overflow-hidden">
        <div className="grid grid-cols-2 lg:grid-cols-4 divide-x divide-[var(--glass-border)]">
          {stats.map((stat, i) => {
            const Icon = stat.icon;
            return (
              <motion.div
                key={stat.label}
                className="flex items-center gap-3 p-4"
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                transition={{ delay: i * 0.04 }}
              >
                <Icon className={`h-4 w-4 shrink-0 ${stat.color}`} />
                <div className="min-w-0">
                  <p className="text-xs text-themed-dim truncate">{stat.label}</p>
                  <p className="text-lg font-semibold text-themed tabular-nums">
                    {stat.value}
                  </p>
                </div>
              </motion.div>
            );
          })}
        </div>
      </div>

      <GlassCard>
        {sorted.length === 0 ? (
          <div className="flex flex-col items-center justify-center py-12 text-center">
            <Users className="h-10 w-10 text-themed-dim mb-3" />
            <h2 className="text-base font-semibold text-themed mb-1">
              No creators yet
            </h2>
            <p className="text-sm text-themed-muted max-w-md">
              Creators with a campaign under this community appear here
              automatically, no approval needed.
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto -mx-6">
            <table className="w-full min-w-[820px]">
              <thead>
                <tr className="border-b border-themed">
                  <SortableHeader label="Creator" sortKey="name" currentKey={sortKey} currentDir={sortDir} onClick={toggleSort} />
                  <SortableHeader label="Videos" sortKey="videoCount" currentKey={sortKey} currentDir={sortDir} onClick={toggleSort} />
                  <SortableHeader label="Views" sortKey="totalViews" currentKey={sortKey} currentDir={sortDir} onClick={toggleSort} />
                  <th className="px-4 py-3 text-left text-xs font-medium text-themed-dim uppercase tracking-wide">
                    Platforms
                  </th>
                  <SortableHeader label="Campaigns" sortKey="brandCount" currentKey={sortKey} currentDir={sortDir} onClick={toggleSort} />
                  <SortableHeader label="Earnings" sortKey="totalEarnings" currentKey={sortKey} currentDir={sortDir} onClick={toggleSort} />
                  <th className="px-4 py-3 text-right text-xs font-medium text-themed-dim uppercase tracking-wide">
                    Actions
                  </th>
                </tr>
              </thead>
              <tbody>
                {sorted.map((m) => (
                  // Clicking anywhere on the row (except the action buttons, see
                  // the stopPropagation wrapper on the Actions cell) opens this
                  // member's analytics detail page. Keyboard-accessible: Enter /
                  // Space activate the same navigation.
                  <tr
                    key={m.creatorId}
                    role="link"
                    tabIndex={0}
                    aria-label={`View ${m.name ?? "member"} analytics`}
                    onClick={() =>
                      router.push(`/community/creators/${m.creatorId}`)
                    }
                    onKeyDown={(e) => {
                      if (e.key === "Enter" || e.key === " ") {
                        e.preventDefault();
                        router.push(`/community/creators/${m.creatorId}`);
                      }
                    }}
                    className="cursor-pointer border-b border-themed last:border-0 hover:bg-[var(--surface-hover)] transition-colors"
                  >
                    <td className="px-4 py-3 text-sm">
                      <div className="flex items-center gap-3">
                        {m.image ? (
                          // eslint-disable-next-line @next/next/no-img-element
                          <img
                            src={m.image}
                            alt={m.name ?? "Member"}
                            className="w-8 h-8 rounded-full object-cover"
                          />
                        ) : (
                          <div className="w-8 h-8 rounded-full surface-secondary flex items-center justify-center text-xs font-bold text-themed-muted">
                            {(m.name ?? "?")[0]?.toUpperCase()}
                          </div>
                        )}
                        <span className="font-medium text-themed">
                          {m.name ?? "Unknown Member"}
                        </span>
                      </div>
                    </td>
                    <td className="px-4 py-3 text-sm text-themed-muted tabular-nums">
                      {m.videoCount.toLocaleString()}
                    </td>
                    <td className="px-4 py-3 text-sm text-themed-muted tabular-nums">
                      {m.totalViews.toLocaleString()}
                    </td>
                    <td className="px-4 py-3 text-sm text-themed-muted">
                      {m.platforms.length > 0 ? (
                        <div className="flex flex-wrap gap-1">
                          {m.platforms.map((p) => (
                            <span
                              key={p}
                              className="text-xs px-1.5 py-0.5 rounded surface-secondary text-themed-muted"
                            >
                              {p.charAt(0) + p.slice(1).toLowerCase()}
                            </span>
                          ))}
                        </div>
                      ) : (
                        <span className="text-themed-dim">-</span>
                      )}
                    </td>
                    <td className="px-4 py-3 text-sm text-themed-muted">
                      <span
                        className="inline-flex items-center gap-1.5"
                        title={m.brands.join(", ")}
                      >
                        <Building2 className="h-3.5 w-3.5 text-themed-dim" />
                        {m.brandCount}
                      </span>
                    </td>
                    <td className="px-4 py-3 text-sm font-medium text-themed tabular-nums">
                      {formatMoney(m.totalEarnings)}
                    </td>
                    <td className="px-4 py-3 text-right">
                      {/* stopPropagation: the row is a navigable link, so a
                          click on any action ("View as" / "Remove" / "View
                          profile") must NOT also fire the row navigation.
                          Mirrors the brand creators leaderboard pattern. */}
                      <div
                        className="inline-flex items-center justify-end gap-2"
                        onClick={(e) => e.stopPropagation()}
                      >
                        <ViewProfileButton href={m.publicProfileUrl} />
                        <Button
                          variant="ghost"
                          size="sm"
                          className="border border-themed"
                          isLoading={viewingAs === m.creatorId}
                          disabled={viewingAs !== null || removingId !== null}
                          onClick={() => viewAs(m.creatorId)}
                        >
                          <EyeIcon className="h-3.5 w-3.5 mr-1.5" />
                          View as
                        </Button>
                        {/* Hide the destructive Remove entirely while
                            impersonating (read-only) — not just disabled. */}
                        {!readOnly && (
                          <Button
                            variant="danger"
                            size="sm"
                            aria-label={`Remove ${m.name ?? "member"}`}
                            isLoading={removingId === m.creatorId}
                            disabled={viewingAs !== null || removingId !== null}
                            onClick={() => setPendingRemove(m)}
                          >
                            <Trash2 className="h-3.5 w-3.5 mr-1.5" />
                            Remove
                          </Button>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </GlassCard>

      {/* Remove-member confirm dialog (shared with the brand creators page). */}
      <RemoveCreatorDialog
        open={pendingRemove !== null}
        creatorName={pendingRemove?.name ?? "this member"}
        noun="member"
        isRemoving={removingId !== null}
        onConfirm={confirmRemove}
        onClose={() => setPendingRemove(null)}
      />
    </div>
  );
}

interface SortableHeaderProps {
  label: string;
  sortKey: SortKey;
  currentKey: SortKey;
  currentDir: SortDir;
  onClick: (key: SortKey) => void;
}

function SortableHeader({
  label,
  sortKey,
  currentKey,
  currentDir,
  onClick,
}: SortableHeaderProps) {
  const active = sortKey === currentKey;
  return (
    <th className="px-4 py-3 text-left text-xs font-medium text-themed-dim uppercase tracking-wide">
      <button
        type="button"
        onClick={() => onClick(sortKey)}
        className={`inline-flex items-center gap-1 transition-colors hover:text-themed ${
          active ? "text-themed" : ""
        }`}
      >
        {label}
        <ArrowUpDown
          className={`h-3 w-3 ${active ? "opacity-100" : "opacity-40"}`}
          style={{
            transform: active && currentDir === "asc" ? "scaleY(-1)" : undefined,
          }}
        />
      </button>
    </th>
  );
}
