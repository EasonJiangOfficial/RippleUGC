"use client";

/**
 * /editor/onboarding — THE EDITOR ONBOARDING PAGE.
 *
 * Owner, 2026-08-27, verbatim: *"right now theres not really an editor
 * onboaridng, when they sign up to ripple just make them join the discrod"*,
 * *"as an onboaridng step"*, and *"there should be an onboaridng page for
 * editors too"*.
 *
 * ═══ TWO THINGS LIVE HERE, AND THEY ARE NOT THE SAME THING ═════════════════
 *
 *  1. THE BRIEF (top). The four read-and-confirm cards from
 *     `app/editor/onboarding/steps.ts` — how work arrives, the round trip,
 *     revisions, the bar. Real editor education, kept verbatim, NOT deleted.
 *     Its button is the ONE write that clears `requireEditor`'s gate: that gate
 *     403s an APPROVED editor whose `onboardingCompletedAt` is null, so until
 *     it is pressed EVERY other /api/editor route is refused — including the
 *     two the roadmap's own PayPal and tax cards call. That is why the brief is
 *     ABOVE the roadmap and why the button is still here.
 *
 *  2. THE ROADMAP (below) — `EditorOnboardingView`, which was written for this
 *     page and then never mounted by one. Discord → PayPal → tax, each step
 *     built from a LIVE PREDICATE (`buildEditorOnboardingRoadmap`), never a
 *     stored flag. It is the fact `claimEditRequest` refuses on and the fact
 *     `app/editor/layout.tsx` locks the workspace on.
 *
 * The brief is now NON-BLOCKING MATERIAL: it stops being the completion
 * predicate (that is `roadmap.complete`) while remaining the acknowledgement
 * `requireEditor` reads. Two different gates, honestly separated.
 *
 * ⚠️ Discord is step ONE of the roadmap and stays step one — owner: *"when they
 * sign up to ripple just make them join the discrod"*.
 *
 * ═══ PUT AWAY MEANS GONE, NOT A PLACEHOLDER (owner, 2026-08-29) ═══════════
 * *"After the editor completes the onboarding they should be able to dismiss
 * the page and it should disappear"*. A dismissed editor is REDIRECTED to
 * /editor/dashboard, exactly as `app/roadmap/page.tsx` does for a creator.
 *
 * ⚠️ THE REDIRECT ALSO REQUIRES `complete`, WHICH THE CREATOR'S DOES NOT, AND
 * THAT IS NOT A STYLE DIFFERENCE. `app/editor/layout.tsx` bounces an editor
 * with an INCOMPLETE roadmap TO this page. A dismissal that redirected away
 * regardless of completeness would make those two redirects chase each other
 * forever. So a dismissed editor whose live setup later regresses is bounced
 * here and finds the real, unfinished checklist — the same behaviour the
 * creator page documents, arrived at from the opposite direction.
 *
 * ⛔ AND IT IS STILL A DISPLAY PREFERENCE. It reads `display.dismissed`, which
 * `GET /api/editor/onboarding` hangs on AFTER the build; nothing about what an
 * editor may DO changes. The undo lives in editor Settings.
 *
 * The Discord OAuth callback lands editors HERE with `?discord=<status>`;
 * `EditorOnboardingView` consumes all eleven statuses and strips the param.
 */
import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { CheckCircle2 } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { RippleLoader } from "@/components/shadcn/ripple-loader";
import { EditorOnboardingView } from "@/components/editor/EditorOnboardingView";
import {
  EDITOR_ONBOARDING_STEPS,
  EDITOR_ONBOARDING_STEP_KEYS,
  type EditorOnboardingStep,
} from "@/app/editor/onboarding/steps";
import { useEditorT } from "@/lib/i18n/useEditorLocale";
import type { Translator } from "@/lib/i18n/catalogue";

/**
 * The card's words in the reader's language, or the step's own English if this
 * step has no keys yet. `steps.ts` stays the authority on the LIST; this only
 * decides which words render.
 */
function stepText(
  step: EditorOnboardingStep,
  field: "title" | "body",
  t: Translator<"workspace">,
): string {
  const keys = EDITOR_ONBOARDING_STEP_KEYS[step.id];
  return keys ? t(keys[field]) : step[field];
}

export default function EditorOnboardingPage() {
  const t = useEditorT("workspace");
  const router = useRouter();
  /** Put away AND finished ⇒ the page is not here. See the docblock. */
  const [putAway, setPutAway] = useState(false);
  /** `null` while unknown — never assume "already acknowledged". */
  const [acknowledged, setAcknowledged] = useState<boolean | null>(null);
  const [working, setWorking] = useState(false);
  const [error, setError] = useState("");
  /**
   * Bumped on a successful acknowledgement so `EditorOnboardingView` REMOUNTS
   * and re-fetches. Its PayPal and tax cards call `requireEditor()` routes that
   * were 403ing until this very moment, so without the remount the editor sits
   * on two permanently empty cards after clearing the gate.
   */
  const [roadmapKey, setRoadmapKey] = useState(0);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch("/api/editor/onboarding", { cache: "no-store" });
        const body = (await res.json()) as {
          acknowledged?: boolean;
          complete?: boolean;
          display?: { dismissed?: boolean };
        };
        if (cancelled) return;
        setAcknowledged(body.acknowledged === true);
        if (body.display?.dismissed === true && body.complete === true) {
          setPutAway(true);
          router.replace("/editor/dashboard");
        }
      } catch {
        // Unknown resolves to "not acknowledged": showing the button to
        // somebody who does not need it costs one wasted click; hiding it from
        // somebody who does costs them every /api/editor route.
        if (!cancelled) setAcknowledged(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [router]);

  const acknowledge = useCallback(async () => {
    if (working) return;
    setWorking(true);
    setError("");
    try {
      const res = await fetch("/api/editor/onboarding", { method: "POST" });
      if (!res.ok) {
        const body = (await res.json().catch(() => null)) as { error?: string } | null;
        setError(body?.error ?? t("onboarding.page.error"));
        setWorking(false);
        return;
      }
      setAcknowledged(true);
      setRoadmapKey((k) => k + 1);
    } catch {
      setError(t("onboarding.page.error"));
    }
    setWorking(false);
  }, [working, t]);

  // ⛔ NO "YOU PUT THIS AWAY" SCREEN. A placeholder explaining its own absence
  // IS the page still showing up — the ruling the creator page carries verbatim.
  if (putAway) return null;

  return (
    <div className="mx-auto w-full max-w-2xl space-y-6 px-4 py-10">
      <div>
        <h1 className="text-heading-2 text-themed">
          {t("onboarding.page.title")}
        </h1>
        <p className="mt-2 text-body-sm text-themed-muted">
          {t("onboarding.page.intro")}
        </p>
      </div>

      <section aria-label={t("onboarding.page.stepsLabel")} className="space-y-3">
        <ol className="space-y-3">
          {EDITOR_ONBOARDING_STEPS.map((step: EditorOnboardingStep, index) => (
            <li key={step.id} className="surface-card p-5">
              <div className="flex items-start gap-3">
                <span
                  aria-hidden="true"
                  className="mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-[var(--surface-secondary)] font-mono text-micro tabular-nums text-themed-muted"
                >
                  {index + 1}
                </span>
                <div className="min-w-0">
                  <h2 className="text-caption text-themed">
                    {stepText(step, "title", t)}
                  </h2>
                  <p className="mt-1 text-body-sm leading-relaxed text-themed-muted">
                    {stepText(step, "body", t)}
                  </p>
                </div>
              </div>
            </li>
          ))}
        </ol>

        {acknowledged === null ? (
          <div className="flex justify-center py-4">
            <RippleLoader
              variant="inline"
              label={t("onboarding.page.loading")}
              size={20}
            />
          </div>
        ) : acknowledged ? (
          <p
            data-testid="editor-onboarding-acknowledged"
            className="flex items-center gap-2 text-body-sm text-themed-muted"
          >
            <CheckCircle2
              className="h-4 w-4 shrink-0 text-[var(--color-success)]"
              aria-hidden="true"
            />
            {t("onboarding.page.acknowledged")}
          </p>
        ) : (
          <>
            {error ? (
              <p role="alert" className="text-body-sm text-[var(--color-danger)]">
                {error}
              </p>
            ) : null}
            <Button
              className="w-full sm:w-auto"
              onClick={acknowledge}
              isLoading={working}
              data-testid="editor-onboarding-finish"
            >
              {t("onboarding.page.acknowledge")}
            </Button>
          </>
        )}
      </section>

      <EditorOnboardingView key={roadmapKey} />
    </div>
  );
}
