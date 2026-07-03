"use client";

/**
 * VA workspace dashboard — the assigned creators (up to 3) a VA manages, with
 * the posting + warmup info they need. Data comes from GET /api/va/creators,
 * which is assignment-scoped server-side (a VA only ever sees their own
 * assigned creators). MONEY-FREE by construction: the endpoint returns no
 * earnings/pay/payout fields, so nothing money-related can render here.
 */
import { useEffect, useState } from "react";
import Link from "next/link";
import { CalendarClock, Flame, Link2Off, Users } from "lucide-react";
import { GlassCard } from "@/components/ui/GlassCard";
import { Spinner } from "@/components/ui/Spinner";
import {
  InstagramIcon,
  TikTokIcon,
  YouTubeIcon,
  FacebookIcon,
} from "@/components/ui/PlatformIcon";

// ─── API response shape (mirrors app/api/va/creators/route.ts) ───────────────

interface VaAccount {
  id: string;
  platform: "INSTAGRAM" | "TIKTOK" | "YOUTUBE" | "FACEBOOK";
  username: string;
  followersCount: number | null;
  autoWarmup: boolean;
  cookieLinked: boolean;
  cookieExpiresAt: string | null;
}

interface VaPost {
  id: string;
  description: string;
  scheduledAt: string;
  status: string;
  warmupScheduled: boolean;
  recordWarmup: boolean;
  campaign: { id: string; name: string; color: string | null } | null;
}

interface VaCreator {
  id: string;
  name: string | null;
  email: string;
  image: string | null;
  accounts: VaAccount[];
  upcomingPosts: VaPost[];
  upcomingCount: number;
}

// ─── Small presentational helpers ────────────────────────────────────────────

function PlatformGlyph({ platform }: { platform: VaAccount["platform"] }) {
  const cls = "h-4 w-4";
  switch (platform) {
    case "INSTAGRAM":
      return <InstagramIcon className={`${cls} text-[var(--color-instagram)]`} />;
    case "TIKTOK":
      return <TikTokIcon className={`${cls} text-themed`} />;
    case "YOUTUBE":
      return <YouTubeIcon className={`${cls} text-red-500`} />;
    case "FACEBOOK":
      return <FacebookIcon className={`${cls} text-blue-500`} />;
  }
}

function initials(name: string | null, email: string): string {
  const base = (name ?? email).trim();
  const parts = base.split(/\s+/).filter(Boolean);
  if (parts.length >= 2) return (parts[0][0] + parts[1][0]).toUpperCase();
  return base.slice(0, 2).toUpperCase();
}

function formatWhen(iso: string): string {
  const d = new Date(iso);
  const today = new Date();
  const sameDay =
    d.getFullYear() === today.getFullYear() &&
    d.getMonth() === today.getMonth() &&
    d.getDate() === today.getDate();
  const time = d.toLocaleTimeString(undefined, {
    hour: "numeric",
    minute: "2-digit",
  });
  if (sameDay) return `Today, ${time}`;
  return `${d.toLocaleDateString(undefined, { month: "short", day: "numeric" })}, ${time}`;
}

function StatusPill({ status }: { status: string }) {
  const label = status.replace(/_/g, " ").toLowerCase();
  const tone =
    status === "SCHEDULED"
      ? "text-[var(--color-primary)]"
      : status === "PENDING_APPROVAL"
        ? "text-amber-500"
        : "text-[var(--glass-text-muted)]";
  return (
    <span className={`text-[11px] font-medium capitalize ${tone}`}>{label}</span>
  );
}

// ─── Page ────────────────────────────────────────────────────────────────────

export default function VaDashboardPage() {
  const [creators, setCreators] = useState<VaCreator[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    fetch("/api/va/creators")
      .then(async (res) => {
        if (!res.ok) throw new Error(`Failed to load (${res.status})`);
        return res.json();
      })
      .then((data) => {
        if (active) setCreators(data.creators ?? []);
      })
      .catch((e) => {
        if (active) setError(e.message ?? "Something went wrong");
      });
    return () => {
      active = false;
    };
  }, []);

  if (error) {
    return (
      <GlassCard className="text-center">
        <p className="text-sm text-[var(--color-danger)]">{error}</p>
      </GlassCard>
    );
  }

  if (creators === null) {
    return (
      <div className="flex min-h-[40vh] items-center justify-center">
        <Spinner />
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-themed">Your creators</h1>
          <p className="mt-1 text-sm text-[var(--glass-text-muted)]">
            Manage the posting &amp; warmup schedules for the creators assigned
            to you.
          </p>
        </div>
        <Link
          href="/va/warmup"
          className="flex shrink-0 items-center gap-1.5 rounded-xl bg-[var(--color-warning)]/10 px-3 py-2 text-sm font-medium text-[var(--color-warning)] transition-colors hover:bg-[var(--color-warning)]/20"
        >
          <Flame className="h-4 w-4" />
          Today&apos;s warmup queue
        </Link>
      </div>

      {creators.length === 0 ? (
        <GlassCard className="flex flex-col items-center gap-3 py-12 text-center">
          <Users className="h-8 w-8 text-[var(--glass-text-dim)]" />
          <div>
            <p className="text-base font-semibold text-themed">
              No creators assigned yet
            </p>
            <p className="mt-1 text-sm text-[var(--glass-text-muted)]">
              Once a creator is assigned to you, they&apos;ll show up here.
            </p>
          </div>
        </GlassCard>
      ) : (
        <div className="space-y-5">
          {creators.map((creator) => (
            <CreatorCard key={creator.id} creator={creator} />
          ))}
        </div>
      )}
    </div>
  );
}

function CreatorCard({ creator }: { creator: VaCreator }) {
  const warmupOn = creator.accounts.filter((a) => a.autoWarmup).length;
  return (
    <GlassCard className="space-y-5">
      {/* Header */}
      <div className="flex items-center gap-3">
        <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-[var(--surface-secondary)] text-sm font-semibold text-themed">
          {initials(creator.name, creator.email)}
        </div>
        <div className="min-w-0">
          <p className="truncate text-base font-semibold text-themed">
            {creator.name ?? creator.email}
          </p>
          <p className="truncate text-xs text-[var(--glass-text-muted)]">
            {creator.email}
          </p>
        </div>
      </div>

      <div className="grid gap-5 md:grid-cols-2">
        {/* Connected accounts */}
        <section>
          <h3 className="mb-2 text-sm font-semibold text-themed">
            Connected accounts
          </h3>
          {creator.accounts.length === 0 ? (
            <p className="text-xs text-[var(--glass-text-muted)]">
              No connected social accounts.
            </p>
          ) : (
            <ul className="space-y-2">
              {creator.accounts.map((a) => (
                <li
                  key={a.id}
                  className="flex items-center gap-2 rounded-lg bg-[var(--surface-secondary)] px-3 py-2"
                >
                  <PlatformGlyph platform={a.platform} />
                  <span className="truncate text-sm text-themed">
                    @{a.username}
                  </span>
                  {typeof a.followersCount === "number" && (
                    <span className="text-xs text-[var(--glass-text-dim)]">
                      {a.followersCount.toLocaleString()} followers
                    </span>
                  )}
                  <span className="ml-auto flex items-center gap-1.5">
                    {a.autoWarmup && (
                      <span
                        title="Auto-warmup on"
                        className="flex items-center gap-0.5 text-[11px] font-medium text-[var(--color-warning)]"
                      >
                        <Flame className="h-3 w-3" />
                      </span>
                    )}
                    {!a.cookieLinked && (
                      <span
                        title="Warmup cookies not linked"
                        className="flex items-center gap-0.5 text-[11px] font-medium text-[var(--glass-text-dim)]"
                      >
                        <Link2Off className="h-3 w-3" />
                      </span>
                    )}
                  </span>
                </li>
              ))}
            </ul>
          )}
          {warmupOn > 0 && (
            <p className="mt-2 flex items-center gap-1 text-[11px] text-[var(--glass-text-muted)]">
              <Flame className="h-3 w-3 text-[var(--color-warning)]" />
              {warmupOn} account{warmupOn > 1 ? "s" : ""} on auto-warmup
            </p>
          )}
        </section>

        {/* Upcoming posts */}
        <section>
          <h3 className="mb-2 flex items-center gap-1.5 text-sm font-semibold text-themed">
            <CalendarClock className="h-4 w-4 text-[var(--glass-text-muted)]" />
            Upcoming posts
            {creator.upcomingCount > 0 && (
              <span className="text-xs font-normal text-[var(--glass-text-dim)]">
                ({creator.upcomingCount})
              </span>
            )}
          </h3>
          {creator.upcomingPosts.length === 0 ? (
            <p className="text-xs text-[var(--glass-text-muted)]">
              Nothing scheduled.
            </p>
          ) : (
            <ul className="space-y-2">
              {creator.upcomingPosts.map((p) => (
                <li
                  key={p.id}
                  className="rounded-lg bg-[var(--surface-secondary)] px-3 py-2"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-medium text-themed">
                      {formatWhen(p.scheduledAt)}
                    </span>
                    <StatusPill status={p.status} />
                  </div>
                  <p className="mt-0.5 truncate text-xs text-[var(--glass-text-muted)]">
                    {p.description || "Untitled post"}
                  </p>
                  <div className="mt-1 flex items-center gap-2">
                    {p.campaign && (
                      <span className="truncate text-[11px] text-[var(--glass-text-dim)]">
                        {p.campaign.name}
                      </span>
                    )}
                    {p.warmupScheduled && (
                      <span className="flex items-center gap-0.5 text-[11px] text-[var(--color-warning)]">
                        <Flame className="h-3 w-3" /> warmup
                      </span>
                    )}
                  </div>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>
    </GlassCard>
  );
}
