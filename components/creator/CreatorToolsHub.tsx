"use client";

/**
 * ⚠️ UNMOUNTED (UI cleanup batch 2) — the Tools page (/tools) is now a thin
 * redirect to the Auto Poster's accounts modal, so nothing renders this hub
 * anymore. It still COMPILES, though, so it is kept in step with its imports.
 *
 * The Portfolio and AI Video Feedback tab wiring below is COMMENTED OUT, not
 * deleted: both features are temporarily disabled in the UI and will come
 * back. Their API routes and the portfolio worker keep running for existing
 * jobs — only the UI entry points are closed (their pages redirect to
 * /posts/create). Re-enabling = uncomment the marked blocks here and restore
 * the disabled pages/nav entries.
 *
 * Accounts management moved AGAIN in the Auto Poster redesign: it is no
 * longer a tab either, but a modal on the Auto Poster
 * (components/posts/AccountsModal.tsx). This hub still imports the shared
 * AccountsContent body from its new home in components/accounts/.
 */
import { useCallback, useMemo } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { Share2, Lock } from "lucide-react";
// import { Globe, Brain } from "lucide-react"; // (disabled: Portfolio / AI Video Feedback tabs)
import Link from "next/link";
import { AccountsContent } from "@/components/accounts/AccountsContent";
import { ACCOUNTS_SURFACE_PATH } from "@/lib/accounts-surface";
// import { PortfolioContent } from "@/app/dashboard/portfolio/page"; // (disabled: Portfolio tab)
// import { VideoFeedback } from "@/components/sapient/VideoFeedback"; // (disabled: AI Video Feedback tab)
import { useCreatorOnboardingRoadmap } from "@/components/creator/useCreatorOnboardingRoadmap";
import { isNavUnlocked } from "@/lib/creator/onboarding-roadmap-shared";

type ToolTab = "accounts" | "portfolio" | "feedback";

const TAB_UNLOCK_HREF: Record<ToolTab, string> = {
  accounts: ACCOUNTS_SURFACE_PATH,
  portfolio: "/dashboard/portfolio",
  feedback: "/video-feedback",
};

// const sapientEnabled = process.env.NEXT_PUBLIC_SAPIENT_FEEDBACK_ENABLED === "true"; // (disabled: AI Video Feedback tab)

const TABS: { id: ToolTab; label: string; icon: typeof Share2 }[] = [
  { id: "accounts", label: "Accounts", icon: Share2 },
  // ── Disabled pending re-enable (do NOT delete) ────────────────────────────
  // { id: "portfolio", label: "Portfolio", icon: Globe },
  // ...(sapientEnabled ? [{ id: "feedback" as const, label: "AI Video Feedback", icon: Brain }] : []),
];

function LockedToolPanel({
  title,
  description,
  nextHref,
  nextLabel,
}: {
  title: string;
  description: string;
  nextHref: string;
  nextLabel: string;
}) {
  return (
    <div className="rounded-2xl surface-card p-8 text-center">
      <Lock className="mx-auto mb-3 h-8 w-8 text-themed-dim" />
      <h3 className="text-sm font-semibold text-themed">{title}</h3>
      <p className="mt-2 text-sm text-themed-muted">{description}</p>
      <Link
        href={nextHref}
        className="mt-4 inline-flex text-sm font-medium text-[var(--color-primary)] hover:opacity-80"
      >
        {nextLabel} →
      </Link>
    </div>
  );
}

export function CreatorToolsHub() {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const { roadmap } = useCreatorOnboardingRoadmap();

  const tabParam = searchParams.get("tab");
  const tab: ToolTab =
    tabParam === "portfolio" || tabParam === "feedback" ? tabParam : "accounts";

  const setTab = useCallback(
    (next: ToolTab) => {
      const params = new URLSearchParams(searchParams.toString());
      params.set("tab", next);
      router.replace(`${pathname}?${params.toString()}`, { scroll: false });
    },
    [pathname, router, searchParams],
  );

  const tabUnlocked = useMemo(() => {
    const steps = roadmap?.steps ?? [];
    // The EFFECTIVE table (code rules + the admin's route gating). Undefined
    // while the roadmap loads ⇒ the code rules, the same fail-safe direction
    // the empty `steps` above already takes.
    const rules = roadmap?.navRules;
    return {
      accounts: isNavUnlocked(TAB_UNLOCK_HREF.accounts, steps, rules),
      portfolio: isNavUnlocked(TAB_UNLOCK_HREF.portfolio, steps, rules),
      feedback: isNavUnlocked(TAB_UNLOCK_HREF.feedback, steps, rules),
    };
  }, [roadmap?.steps, roadmap?.navRules]);

  const nextStep = roadmap?.nextStep;

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-themed">Tools</h1>
        <p className="mt-1 text-sm text-themed-muted">
          Connect accounts, manage your portfolio, and run AI video feedback.
        </p>
      </div>

      <div className="rounded-2xl surface-card p-0 overflow-hidden">
        <nav className="flex gap-1 border-b border-themed px-2 pt-2 overflow-x-auto" aria-label="Creator tools">
          {TABS.map(({ id, label, icon: Icon }) => {
            const locked = !tabUnlocked[id];
            return (
              <button
                key={id}
                type="button"
                onClick={() => setTab(id)}
                className={`inline-flex shrink-0 items-center gap-1.5 border-b-2 px-4 py-2.5 text-sm font-medium transition ${
                  tab === id
                    ? "border-[var(--color-primary)] text-themed"
                    : "border-transparent text-themed-muted hover:text-themed"
                }`}
              >
                <Icon className="h-4 w-4" />
                {label}
                {locked && <Lock className="h-3 w-3 text-themed-dim" />}
              </button>
            );
          })}
        </nav>

        <div className="p-5">
          {tab === "accounts" &&
            (tabUnlocked.accounts ? (
              <AccountsContent />
            ) : (
              <LockedToolPanel
                title="Connect accounts after your UGC deal"
                description="Set up a UGC deal first, then link Instagram, TikTok, or YouTube here."
                nextHref={nextStep?.href ?? "/campaigns"}
                nextLabel={nextStep?.title ?? "Continue setup"}
              />
            ))}

          {/* ── Disabled pending re-enable (do NOT delete) ──────────────────
          {tab === "portfolio" &&
            (tabUnlocked.portfolio ? (
              <PortfolioContent />
            ) : (
              <LockedToolPanel
                title="Portfolio unlocks after you plan your first week"
                description="Plan your first week in the planner to unlock portfolio tools."
                nextHref={nextStep?.href ?? "/posts/create"}
                nextLabel={nextStep?.title ?? "Continue setup"}
              />
            ))}

          {tab === "feedback" &&
            (tabUnlocked.feedback ? (
              <VideoFeedback />
            ) : (
              <LockedToolPanel
                title="AI feedback unlocks after you plan your first week"
                description="Plan your first week in the planner to unlock AI video feedback."
                nextHref={nextStep?.href ?? "/posts/create"}
                nextLabel={nextStep?.title ?? "Continue setup"}
              />
            ))}
          ─────────────────────────────────────────────────────────────────── */}
        </div>
      </div>
    </div>
  );
}
