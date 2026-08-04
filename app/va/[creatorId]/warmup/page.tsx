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
import { Avatar } from "@/components/ui/Avatar";
import { EmptyState } from "@/components/ui/EmptyState";
import { PageHeader } from "@/components/ui/PageHeader";
import { Spinner } from "@/components/ui/Spinner";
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
      className="mb-2 inline-flex items-center gap-1 font-mono text-micro uppercase text-themed-muted transition-colors duration-state ease-state hover:text-themed"
    >
      <ArrowLeft className="h-3.5 w-3.5" />
      Back to planner
    </Link>
  );

  if (error) {
    return (
      <div className="space-y-4">
        {backLink}
        <div className="surface-card p-5 text-center">
          <p className="text-body-sm text-[var(--color-danger)]">{error}</p>
        </div>
      </div>
    );
  }

  if (data === null) {
    return (
      <div className="flex min-h-[40vh] items-center justify-center">
        <Spinner />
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
        <PageHeader
          title={
            <span className="flex min-w-0 items-center gap-3">
              <Avatar name={creator.name} fallback={creator.email} size={40} />
              <span className="min-w-0 truncate">
                {creator.name ?? creator.email}
              </span>
            </span>
          }
          description={
            <>
              <span className="block font-mono text-mono-data text-themed-dim">
                {creator.email}
              </span>
              <span className="mt-1 block">
                {`Warm up each of this creator's accounts, then mark it done. ${remaining} task${
                  remaining === 1 ? "" : "s"
                } left today.`}
              </span>
            </>
          }
        />
      </div>

      {tasks.length === 0 ? (
        <EmptyState
          icon={Flame}
          title="Nothing to warm up today"
          description="Once this creator has connected Instagram or TikTok accounts, the day's warmup tasks show up here."
        />
      ) : (
        <div className="surface-card p-5">
          <ul className="space-y-2">
            {tasks.map((t) => (
              <WarmupTaskRow key={t.id} task={t} onChanged={load} />
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
