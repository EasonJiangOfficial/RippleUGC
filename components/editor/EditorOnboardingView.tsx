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
import { Suspense, useCallback, useEffect, useRef, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { Map as MapIcon, CheckCircle2 } from "lucide-react";
import { Card } from "@/components/shadcn/card";
import { DiscordLinkCallbackNotice } from "@/components/settings/DiscordConnectionCard";
import {
  DISCORD_LINK_START_PATH,
  describeDiscordLinkStatus,
  parseDiscordLinkStatus,
  type DiscordLinkNotice,
} from "@/lib/discord/link-status";
import { RippleLoader } from "@/components/shadcn/ripple-loader";
import { RoadmapJourneyTrack } from "@/components/community/RoadmapJourneyTrack";
import { AutoEditGateNoticeBody } from "@/components/discord/AutoEditGateNotice";
import { EditorPayoutDestinationCard } from "./EditorPayoutDestinationCard";
import { EditorTaxFormCard, type EditorTaxFormStatusDto } from "./EditorTaxFormCard";
import { useEditorOnboardingRoadmap } from "./useEditorOnboardingRoadmap";
import { useEditorT } from "@/lib/i18n/useEditorLocale";

/** The subset of `EditorWithdrawalSummaryDto` this page's cards need. Not the
 *  whole DTO on purpose — this page never shows a balance or a withdraw form,
 *  so importing the full withdrawal type would suggest it does. */
interface EditorPayoutSummaryForOnboarding {
  hasDestination: boolean;
  paypalEmailMasked: string | null;
}

export function EditorOnboardingView() {
  const t = useEditorT("workspace");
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
      // `taxDto`, not `t`: `t` is the translator in this component's scope now.
      const [w, taxDto] = await Promise.all([
        wRes.ok ? (wRes.json() as Promise<EditorPayoutSummaryForOnboarding>) : null,
        tRes.ok ? (tRes.json() as Promise<EditorTaxFormStatusDto>) : null,
      ]);
      if (isStale()) return;
      if (w) setPayout(w);
      if (taxDto) setTax(taxDto);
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
        <RippleLoader
          variant="inline"
          label={t("onboarding.loading")}
          size={22}
        />
      </div>
    );
  }

  if (status === "error" || !roadmap) {
    return (
      <Card className="p-6">
        <p className="text-body-sm text-themed-muted">
          {t("onboarding.error.body")}
        </p>
        <button
          type="button"
          onClick={refresh}
          className="mt-3 inline-flex h-9 items-center rounded-lg border border-themed px-3 text-control font-medium text-themed-muted transition-colors duration-state ease-state hover:text-themed"
        >
          {t("onboarding.error.retry")}
        </button>
      </Card>
    );
  }

  // ⚠️ ONE MEANING FOR "SKIPPED", ON BOTH HALVES OF THIS PAGE — and it is now
  // a meaning nothing on the server produces.
  //
  // `not_configured` (no bot token / no guild id) used to map to `not_required`
  // and SKIP this step, so the card vanished. On 2026-08-29 the owner ruled the
  // other way: an unset Discord config does not waive the payout rule, it means
  // WE CANNOT VERIFY. So it maps to `indeterminate` ⇒ `optional`, the same as a
  // bot outage, and the step RENDERS — unchecked, carrying the gate's own
  // "this is on our side, your balance is untouched" sentence, with no Join
  // button to click. That is deliberate, because the earnings card now refuses
  // the withdrawal for the same reason: both surfaces say the Discord step is
  // PENDING ON US, and neither says it is done.
  //
  // The header can still read 100% / "you're all set", and that stays honest:
  // its sentence is about CLAIMING JOBS, which an optional step genuinely does
  // not block (fail open on infrastructure — see the roadmap's docblock, where
  // enforcing it locked every editor out of earning).
  //
  // The branch below is kept because `skipped` is still the builder's contract
  // for a step that does not apply at all; it simply has no live producer now.
  const discordSkipped =
    roadmap.steps.find((s) => s.id === "discord")?.skipped === true;

  return (
    <div className="space-y-6">
      {banner && (
        <div
          role="alert"
          className="surface-card px-4 py-3 text-body-sm font-medium text-[var(--color-success)] shadow-[inset_2px_0_0_var(--color-success)]"
        >
          {banner}
        </div>
      )}

      {/* ⚠️ THE OUTCOME OF THE LINK THEY JUST FINISHED (2026-08-14).
          The OAuth callback lands an EDITOR here (it used to send everyone to
          /settings, which an editor is bounced off — see the callback's
          `linkRedirect`). Without this the editor got the live gate state and
          nothing else: a cancelled consent screen, an expired request and a
          Discord account already claimed by another Ripple user ALL read as
          the same flat "connect your Discord account". Creators have had the
          specific sentence since link-status.ts shipped; this gives the
          editor the identical nine-status copy from the identical source.

          It sits OUTSIDE the Discord step card on purpose: the card is not
          rendered when the step is skipped, and an outcome the editor just
          lived through must not be swallowed by that. */}
      {/* `useSearchParams()` forces a client bailout at build time unless it
          sits under a Suspense boundary — the same wrapper
          DiscordConnectionCard uses for the same reason. */}
      <Suspense fallback={null}>
        <DiscordLinkOutcome />
      </Suspense>

      <Card className="p-6">
        <div className="mb-4 flex items-center justify-between gap-3">
          <div className="flex min-w-0 items-center gap-2">
            <MapIcon className="h-4 w-4 shrink-0 text-[var(--color-primary)]" />
            {/* h2: /editor/onboarding owns the page h1. */}
            <h2 className="truncate text-heading-3 text-themed">
              {t("onboarding.checklist.title")}
            </h2>
          </div>
          <span
            data-testid="editor-onboarding-pct"
            className="shrink-0 font-mono text-body-sm font-semibold tabular-nums text-themed"
          >
            {roadmap.pct}%
          </span>
        </div>

        <RoadmapJourneyTrack trail={roadmap.trail} />

        {roadmap.complete ? (
          <p className="mt-4 text-body-sm font-medium text-[var(--color-success)]">
            {t("onboarding.checklist.complete")}
          </p>
        ) : (
          <p className="mt-4 text-body-sm text-themed-muted">
            {t("onboarding.checklist.incomplete")}
          </p>
        )}
      </Card>

      {/* ── STEP 1: DISCORD (absent when the step does not apply — see above) ── */}
      {!discordSkipped && (
        <Card className="p-6 space-y-3" data-testid="editor-onboarding-step-discord">
          <StepHeading
            title={t("onboarding.discord.title")}
            done={roadmap.discord.allowed}
          />
          {roadmap.discord.allowed ? (
            <p className="text-body-sm text-themed-muted">
              {t("onboarding.discord.done")}
            </p>
          ) : (
            <AutoEditGateNoticeBody gate={roadmap.discord} onRetry={refresh} />
          )}
        </Card>
      )}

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

/**
 * The `?discord=<status>` outcome of a just-finished link, rendered with the
 * SAME nine-status copy the creator settings card uses.
 *
 * ═══ NOTHING HERE IS NEW COPY ══════════════════════════════════════════════
 * `parseDiscordLinkStatus` + `describeDiscordLinkStatus` (lib/discord/link-status.ts)
 * and `DiscordLinkCallbackNotice` (the settings card's presentational half) are
 * reused verbatim. An editor and a creator now read the identical sentence for
 * the identical outcome, which is the only way they stay identical.
 *
 * The param is read ONCE and the URL is then cleaned, so a refresh does not
 * re-announce an outcome the editor has already dealt with — the same rule the
 * settings card documents. Retrying restarts the flow at the link route; the
 * callback will send them back here.
 */
function DiscordLinkOutcome() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const [notice, setNotice] = useState<DiscordLinkNotice | null>(null);
  const consumed = useRef(false);

  useEffect(() => {
    if (consumed.current) return;
    const parsed = parseDiscordLinkStatus(searchParams?.get("discord"));
    consumed.current = true;
    if (parsed === null) return;
    setNotice(describeDiscordLinkStatus(parsed));
    // Strip only OUR param; anything else the page carries survives.
    const next = new URLSearchParams(searchParams?.toString() ?? "");
    next.delete("discord");
    const qs = next.toString();
    router.replace(qs ? `/editor/onboarding?${qs}` : "/editor/onboarding", {
      scroll: false,
    });
  }, [router, searchParams]);

  if (notice === null) return null;
  return (
    <DiscordLinkCallbackNotice
      notice={notice}
      onRetry={() => {
        // A full navigation, not a fetch: the route answers with a 302 to
        // discord.com, which fetch() would follow into an opaque CORS failure.
        window.location.href = DISCORD_LINK_START_PATH;
      }}
    />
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
      <h3 className={`text-heading-3 ${done ? "text-themed-dim line-through" : "text-themed"}`}>
        {title}
      </h3>
    </div>
  );
}
