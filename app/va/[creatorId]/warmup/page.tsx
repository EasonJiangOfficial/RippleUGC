"use client";

/**
 * VA per-creator warmup view — /va/[creatorId].
 *
 * The per-student click-through from the VA dashboard (/va): shows the warmups
 * the VA has to do for ONE assigned creator TODAY, and lets them work each one
 * (claim → run → mark done) via the shared WarmupTaskRow control reused from
 * the day's cross-creator queue.
 *
 * Data comes from GET /api/va/creators/[id]/warmup, which is assignment-scoped
 * server-side: a creator NOT assigned to this VA (another VA's creator, an
 * unassigned creator, a bogus id) returns 404 (IDOR guard, no existence leak).
 *
 * MONEY-FREE by construction: the endpoint returns only account + warmup-task
 * fields (platform, handle, followers, status, notes, timestamps) — never
 * earnings/pay/payout/tokens — and this page offers no post/submit/schedule
 * action, only warmup claim/complete.
 */
import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { ArrowLeft, Flame } from "lucide-react";
import { GlassCard } from "@/components/ui/GlassCard";
import { RippleLoader } from "@/components/shadcn/ripple-loader";
import { WarmupTaskRow, type WarmupTaskDto } from "@/components/va/WarmupTaskRow";

// ─── API response shape (mirrors app/api/va/creators/[id]/warmup/route.ts) ────

interface CreatorHead {
  id: string;
  name: string | null;
  email: string;
}

interface CreatorWarmupResponse {
  creator: CreatorHead;
  day: number;
  tasks: WarmupTaskDto[];
}

// ─── Small presentational helpers ────────────────────────────────────────────

function initials(name: string | null, email: string): string {
  const base = (name ?? email).trim();
  const parts = base.split(/\s+/).filter(Boolean);
  if (parts.length >= 2) return (parts[0][0] + parts[1][0]).toUpperCase();
  return base.slice(0, 2).toUpperCase();
}

function creatorLabel(c: CreatorHead): string {
  return c.name ?? c.email;
}

// ─── Page ────────────────────────────────────────────────────────────────────

export default function VaCreatorWarmupPage() {
  const params = useParams<{ creatorId: string }>();
  const creatorId = params?.creatorId;
  const [data, setData] = useState<CreatorWarmupResponse | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!creatorId) return;
    try {
      const res = await fetch(`/api/va/creators/${creatorId}/warmup`);
      if (res.status === 404) {
        throw new Error("This creator isn't assigned to you.");
      }
      if (!res.ok) throw new Error(`Failed to load (${res.status})`);
      const json = (await res.json()) as CreatorWarmupResponse;
      setData(json);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Something went wrong");
    }
  }, [creatorId]);

  useEffect(() => {
    void load();
  }, [load]);

  const backLink = (
    <Link
      href={`/va/${creatorId}`}
      className="mb-2 inline-flex items-center gap-1 text-xs text-[var(--glass-text-muted)] transition-colors hover:text-themed"
    >
      <ArrowLeft className="h-3.5 w-3.5" />
      Back to planner
    </Link>
  );

  if (error) {
    return (
      <div className="space-y-4">
        {backLink}
        <GlassCard className="text-center">
          <p className="text-sm text-[var(--color-danger)]">{error}</p>
        </GlassCard>
      </div>
    );
  }

  if (data === null) {
    return (
      <div className="flex min-h-[40vh] items-center justify-center">
        <RippleLoader variant="inline" label="Loading" size={28} />
      </div>
    );
  }

  const { creator, tasks } = data;
  const remaining = tasks.filter(
    (t) => t.status === "PENDING" || t.status === "CLAIMED",
  ).length;

  return (
    <div className="space-y-6">
      <div>
        {backLink}
        <div className="flex items-center gap-3">
          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-[var(--surface-secondary)] text-sm font-semibold text-themed">
            {initials(creator.name, creator.email)}
          </div>
          <div className="min-w-0">
            <h1 className="flex items-center gap-2 truncate text-heading-3 text-themed">
              <Flame className="h-6 w-6 shrink-0 text-themed-dim" />
              {creatorLabel(creator)}
            </h1>
            <p className="truncate text-xs text-[var(--glass-text-muted)]">
              {creator.email}
            </p>
          </div>
        </div>
        <p className="mt-2 text-sm text-[var(--glass-text-muted)]">
          Warm up each of this creator&apos;s accounts, then mark it done.{" "}
          {remaining} task{remaining === 1 ? "" : "s"} left today.
        </p>
      </div>

      {tasks.length === 0 ? (
        <GlassCard className="flex flex-col items-center gap-3 py-12 text-center">
          <Flame className="h-8 w-8 text-[var(--glass-text-dim)]" />
          <div>
            <p className="text-base font-semibold text-themed">
              Nothing to warm up today
            </p>
            <p className="mt-1 text-sm text-[var(--glass-text-muted)]">
              Once this creator has connected Instagram or TikTok accounts, the
              day&apos;s warmup tasks show up here.
            </p>
          </div>
        </GlassCard>
      ) : (
        <GlassCard>
          <ul className="space-y-2">
            {tasks.map((t) => (
              <WarmupTaskRow key={t.id} task={t} onChanged={load} />
            ))}
          </ul>
        </GlassCard>
      )}
    </div>
  );
}
