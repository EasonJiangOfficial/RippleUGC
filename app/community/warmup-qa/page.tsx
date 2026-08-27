"use client";

/**
 * Community LEADER warmup QA workspace (VA product, #172).
 *
 * Lets an org OWNER/MANAGER review the daily warmup work their VAs finished:
 * list recent DONE/QA'd tasks per VA + account, and mark each PASS/FAIL. Also
 * surfaces the paid warmup add-on state (buy CTA when inactive; bot opt-in
 * toggle when active).
 *
 * DATA: GET /api/warmup-qa (org-scoped server-side via requireOrgLeader — a
 * leader only ever sees warmup for creators in their OWN org). Mutations:
 * POST /api/warmup-qa/[id] (verdict), POST /api/warmup-qa/bot-toggle,
 * POST /api/stripe/warmup-checkout (buy the add-on).
 *
 * MONEY-FREE by construction: the QA endpoint returns only account + task
 * fields (VA, creator, platform, status, notes, timestamps) — never earnings.
 */
import { useCallback, useEffect, useState } from "react";
import { Check, Flame, ShieldCheck, X } from "lucide-react";
import { GlassCard } from "@/components/ui/GlassCard";
import { Button } from "@/components/ui/Button";
import { RippleLoader } from "@/components/shadcn/ripple-loader";
import { useToast } from "@/lib/toast-context";
import { formatHandle } from "@/lib/platform-display";

type WarmupStatus = "DONE" | "QA_PASSED" | "QA_FAILED";

interface QaTask {
  id: string;
  status: WarmupStatus;
  day: number;
  completedAt: string | null;
  notes: string | null;
  va: { id: string; name: string | null; email: string };
  creator: { id: string; name: string | null; email: string };
  account: { id: string; platform: string; username: string | null };
}

interface Entitlement {
  active: boolean;
  botRunEnabled: boolean;
  currentPeriodEnd: string | null;
}

export default function WarmupQaPage() {
  const toast = useToast();
  const [loading, setLoading] = useState(true);
  const [tasks, setTasks] = useState<QaTask[]>([]);
  const [entitlement, setEntitlement] = useState<Entitlement | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [buying, setBuying] = useState(false);

  const load = useCallback(async () => {
    try {
      const res = await fetch("/api/warmup-qa");
      if (!res.ok) {
        setTasks([]);
        setEntitlement(null);
        return;
      }
      const json = await res.json();
      setTasks(json.tasks ?? []);
      setEntitlement(json.entitlement ?? null);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const review = useCallback(
    async (id: string, verdict: "QA_PASSED" | "QA_FAILED") => {
      setBusyId(id);
      try {
        const res = await fetch(`/api/warmup-qa/${id}`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ verdict }),
        });
        if (!res.ok) {
          const j = await res.json().catch(() => ({}));
          toast.error(j.error ?? "Couldn't save the review");
          return;
        }
        setTasks((prev) =>
          prev.map((t) => (t.id === id ? { ...t, status: verdict } : t)),
        );
      } finally {
        setBusyId(null);
      }
    },
    [toast],
  );

  const toggleBot = useCallback(
    async (enabled: boolean) => {
      const res = await fetch("/api/warmup-qa/bot-toggle", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ enabled }),
      });
      if (!res.ok) {
        const j = await res.json().catch(() => ({}));
        toast.error(j.error ?? "Couldn't update the bot setting");
        return;
      }
      setEntitlement((e) => (e ? { ...e, botRunEnabled: enabled } : e));
    },
    [toast],
  );

  const buyAddon = useCallback(async () => {
    setBuying(true);
    try {
      const res = await fetch("/api/stripe/warmup-checkout", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ interval: "monthly" }),
      });
      const j = await res.json().catch(() => ({}));
      if (!res.ok || !j.url) {
        toast.error(j.error ?? "Couldn't start checkout");
        return;
      }
      window.location.href = j.url;
    } finally {
      setBuying(false);
    }
  }, [toast]);

  if (loading) {
    return (
      <div className="flex justify-center py-24">
        <RippleLoader
          variant="inline"
          hideLabel
          color="current"
          label="Loading warmup QA"
          size={48}
          className="text-themed-dim"
        />
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-4xl space-y-6 p-4 md:p-8">
      <header className="flex items-center gap-3">
        <Flame className="mt-0.5 shrink-0 h-4 w-4 text-themed-dim" />
        <div>
          <h1 className="text-body-sm">Warmup QA</h1>
          <p className="text-sm text-[var(--muted-foreground)]">
            Review the daily warmup your VAs completed.
          </p>
        </div>
      </header>

      {/* Add-on state / bot opt-in */}
      <GlassCard className="p-5">
        {entitlement?.active ? (
          <div className="flex items-center justify-between gap-4">
            <div className="flex items-center gap-2">
              <ShieldCheck className="h-5 w-5 text-[var(--color-success)]" />
              <span className="text-sm font-medium">
                Warmup add-on active
              </span>
            </div>
            <label className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                checked={entitlement.botRunEnabled}
                onChange={(e) => void toggleBot(e.target.checked)}
              />
              Enable automated bot assist
            </label>
          </div>
        ) : (
          <div className="flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
            <p className="text-sm text-[var(--muted-foreground)]">
              The VA warmup add-on isn&apos;t active for your org yet.
            </p>
            <Button onClick={() => void buyAddon()} disabled={buying}>
              {buying ? "Starting…" : "Add VA Warmup"}
            </Button>
          </div>
        )}
      </GlassCard>

      {/* QA list */}
      {tasks.length === 0 ? (
        <GlassCard className="p-8 text-center text-sm text-[var(--muted-foreground)]">
          No completed warmup tasks to review yet.
        </GlassCard>
      ) : (
        <div className="space-y-3">
          {tasks.map((t) => (
            <GlassCard key={t.id} className="p-4">
              <div className="flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
                <div className="min-w-0">
                  <div className="flex items-center gap-2 text-sm font-medium">
                    <span className="uppercase text-xs text-[var(--muted-foreground)]">
                      {t.account.platform}
                    </span>
                    <span className="truncate">
                      {formatHandle(t.account.username ?? "account")}
                    </span>
                  </div>
                  <p className="mt-0.5 text-xs text-[var(--muted-foreground)]">
                    {t.creator.name ?? t.creator.email} · VA:{" "}
                    {t.va.name ?? t.va.email}
                  </p>
                  {t.notes ? (
                    <p className="mt-1 text-xs italic text-[var(--muted-foreground)]">
                      &ldquo;{t.notes}&rdquo;
                    </p>
                  ) : null}
                </div>

                <div className="flex items-center gap-2">
                  {t.status === "QA_PASSED" ? (
                    <span className="text-xs font-medium text-[var(--color-success)]">
                      Passed
                    </span>
                  ) : t.status === "QA_FAILED" ? (
                    <span className="text-xs font-medium text-[var(--color-danger)]">
                      Flagged
                    </span>
                  ) : (
                    <span className="text-xs text-[var(--muted-foreground)]">
                      Needs review
                    </span>
                  )}
                  <Button
                    variant="ghost"
                    size="sm"
                    disabled={busyId === t.id || t.status === "QA_PASSED"}
                    onClick={() => void review(t.id, "QA_PASSED")}
                    aria-label="Pass"
                  >
                    <Check className="h-4 w-4 text-[var(--color-success)]" />
                  </Button>
                  <Button
                    variant="ghost"
                    size="sm"
                    disabled={busyId === t.id || t.status === "QA_FAILED"}
                    onClick={() => void review(t.id, "QA_FAILED")}
                    aria-label="Flag"
                  >
                    <X className="h-4 w-4 text-[var(--color-danger)]" />
                  </Button>
                </div>
              </div>
            </GlassCard>
          ))}
        </div>
      )}
    </div>
  );
}
