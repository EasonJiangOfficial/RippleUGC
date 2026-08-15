"use client";

/**
 * components/editor/EditorOnboardingView.tsx — THE EDITOR ONBOARDING ROADMAP.
 *
 * Owner, verbatim (2026-08-14): *"Also joining the Discord should be in the
 * editor onboarding flow. When an editor makes an account there should be an
 * onboarding flow for them. Joining the discord, adding their paypal email,
 * signing whatever document (tax document), and uploading it, and whatever
 * else they have to do before they're able to accept jobs."* And: *"the
 * discord agent shouldnt tell them how to onboard I mean triggering the join
 * discord flow should be apart of the onboarding roadmap"* — so this page
 * IS the roadmap, and each step's control lives HERE, not behind a link to
 * another page (unlike the creator roadmap card, whose steps link OUT to
 * where the control already lives — the editor's controls have nowhere else
 * to safely live once `app/editor/layout.tsx` locks every other page behind
 * this one).
 *
 * ═══ NOTHING HERE IS REBUILT ════════════════════════════════════════════
 * - The step list's header (%, journey trail) reuses
 *   `RoadmapJourneyTrack` — the exact component the creator roadmap card uses.
 * - The Discord step reuses `AutoEditGateNoticeBody`
 *   (components/discord/AutoEditGateNotice.tsx) — its `not_linked` vs
 *   `not_in_guild` vs "our bot, not your fault" CTA logic is EXACTLY the
 *   shape `lib/discord/payout-gate.ts`'s `EditorPayoutDiscordGate` already
 *   produces (allowed/reason/message/joinUrl/actionLabel/userActionable — a
 *   structural match, verified against `AutoEditGatePayload`), so no new
 *   notice component was written for it.
 * - The PayPal step reuses `EditorPayoutDestinationCard`.
 * - The tax step reuses `EditorTaxFormCard`.
 * Both cards were EXTRACTED from `EditorEarningsView.tsx` onto their own
 * files for exactly this reuse (v2/editor-discord-join) — Earnings imports
 * them too, unchanged in behaviour.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { Map as MapIcon, CheckCircle2 } from "lucide-react";
import { Card } from "@/components/shadcn/card";
import { RippleLoader } from "@/components/shadcn/ripple-loader";
import { RoadmapJourneyTrack } from "@/components/community/RoadmapJourneyTrack";
import { AutoEditGateNoticeBody } from "@/components/discord/AutoEditGateNotice";
import { EditorPayoutDestinationCard } from "./EditorPayoutDestinationCard";
import { EditorTaxFormCard, type EditorTaxFormStatusDto } from "./EditorTaxFormCard";
import { useEditorOnboardingRoadmap } from "./useEditorOnboardingRoadmap";

/** The subset of `EditorWithdrawalSummaryDto` this page's cards need. Not the
 *  whole DTO on purpose — this page never shows a balance or a withdraw form,
 *  so importing the full withdrawal type would suggest it does. */
interface EditorPayoutSummaryForOnboarding {
  hasDestination: boolean;
  paypalEmailMasked: string | null;
}

export function EditorOnboardingView() {
  const { status, roadmap, refresh } = useEditorOnboardingRoadmap();
  const [payout, setPayout] = useState<EditorPayoutSummaryForOnboarding | null>(null);
  const [tax, setTax] = useState<EditorTaxFormStatusDto | null>(null);
  const [banner, setBanner] = useState<string | null>(null);

  // Same monotonic-token unmount guard as EditorEarningsView.tsx — see that
  // file's docblock for why a plain boolean flag is the wrong fix here.
  const loadToken = useRef(0);
  useEffect(
    () => () => {
      loadToken.current += 1;
    },
    [],
  );

  const load = useCallback(async () => {
    const token = ++loadToken.current;
    const isStale = () => token !== loadToken.current;
    try {
      const [wRes, tRes] = await Promise.all([
        fetch("/api/editor/withdrawals", { cache: "no-store" }),
        fetch("/api/editor/tax-form", { cache: "no-store" }),
      ]);
      const [w, t] = await Promise.all([
        wRes.ok ? (wRes.json() as Promise<EditorPayoutSummaryForOnboarding>) : null,
        tRes.ok ? (tRes.json() as Promise<EditorTaxFormStatusDto>) : null,
      ]);
      if (isStale()) return;
      if (w) setPayout(w);
      if (t) setTax(t);
    } catch {
      // leave whatever was there (or the loading state) in place
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  function showBanner(message: string) {
    setBanner(message);
  }

  const onChanged = useCallback(async () => {
    await Promise.all([load(), Promise.resolve(refresh())]);
  }, [load, refresh]);

  if (status === "loading" || status === "idle") {
    return (
      <div className="flex justify-center py-16">
        <RippleLoader variant="inline" label="Loading your onboarding checklist" size={22} />
      </div>
    );
  }

  if (status === "error" || !roadmap) {
    return (
      <Card className="p-6">
        <p className="text-sm text-themed-muted">
          Could not load your onboarding checklist. Refresh to try again.
        </p>
        <button
          type="button"
          onClick={refresh}
          className="mt-3 inline-flex h-9 items-center rounded-lg border border-themed px-3 text-sm font-medium text-themed-muted hover:text-themed"
        >
          Try again
        </button>
      </Card>
    );
  }

  return (
    <div className="space-y-6">
      {banner && (
        <div
          role="alert"
          className="rounded-xl bg-[color-mix(in_srgb,var(--color-success)_15%,transparent)] px-4 py-3 text-sm font-medium text-[var(--color-success)]"
        >
          {banner}
        </div>
      )}

      <Card className="p-6">
        <div className="mb-4 flex items-center justify-between gap-3">
          <div className="flex min-w-0 items-center gap-2">
            <MapIcon className="h-4 w-4 shrink-0 text-[var(--color-primary)]" />
            <h1 className="truncate text-lg font-semibold text-themed">
              Get set up as a Ripple editor
            </h1>
          </div>
          <span
            data-testid="editor-onboarding-pct"
            className="shrink-0 text-sm font-bold tabular-nums text-themed"
          >
            {roadmap.pct}%
          </span>
        </div>

        <RoadmapJourneyTrack trail={roadmap.trail} />

        {roadmap.complete ? (
          <p className="mt-4 text-sm font-medium text-[var(--color-success)]">
            You&apos;re all set: you can claim jobs from the marketplace.
          </p>
        ) : (
          <p className="mt-4 text-sm text-themed-muted">
            Finish everything below before you can claim a job from the marketplace.
          </p>
        )}
      </Card>

      {/* ── STEP 1: DISCORD ── */}
      <Card className="p-6 space-y-3" data-testid="editor-onboarding-step-discord">
        <StepHeading title="Join the Ripple Discord" done={roadmap.discord.allowed} />
        {roadmap.discord.allowed ? (
          <p className="text-sm text-themed-muted">
            You&apos;re in the Ripple Discord. Your editor role and private
            channel are set up.
          </p>
        ) : (
          <AutoEditGateNoticeBody gate={roadmap.discord} onRetry={refresh} />
        )}
      </Card>

      {/* ── STEP 2: PAYPAL ── */}
      <div data-testid="editor-onboarding-step-paypal">
        <EditorPayoutDestinationCard
          masked={payout?.paypalEmailMasked ?? null}
          onChanged={onChanged}
          onBanner={showBanner}
        />
      </div>

      {/* ── STEP 3: TAX FORM ── */}
      <div data-testid="editor-onboarding-step-tax">
        <EditorTaxFormCard
          tax={tax}
          hasDestination={payout?.hasDestination ?? false}
          onChanged={onChanged}
          onBanner={showBanner}
        />
      </div>
    </div>
  );
}

function StepHeading({ title, done }: { title: string; done: boolean }) {
  return (
    <div className="flex items-center gap-2">
      {done ? (
        <CheckCircle2 className="h-4 w-4 shrink-0 text-[var(--color-success)]" />
      ) : (
        <span className="h-4 w-4 shrink-0 rounded-full border border-themed" />
      )}
      <h2 className={`text-lg font-semibold ${done ? "text-themed-dim line-through" : "text-themed"}`}>
        {title}
      </h2>
    </div>
  );
}
