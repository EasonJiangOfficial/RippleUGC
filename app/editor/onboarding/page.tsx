"use client";

/**
 * /editor/onboarding — the one screen a newly approved self-serve editor sees
 * before their queue opens.
 *
 * `requireEditor` 403s an APPROVED editor whose `onboardingCompletedAt` is null,
 * so every other /api/editor/* call this account makes is refused until the
 * button below is pressed. This page reads and writes the ONE route that is
 * exempt (`/api/editor/onboarding`).
 *
 * ⚠️ AN EDITOR WITH NO `EditorProfile` — everyone seated by TeamInvite before
 * the table existed — is already complete. They can still open this page (it is
 * a plain /editor route) and it simply says so and offers the way back.
 */
import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { CheckCircle2, ArrowRight } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { RippleLoader } from "@/components/shadcn/ripple-loader";
import type { EditorOnboardingStep } from "@/app/editor/onboarding/steps";

const EDITOR_HOME = "/editor/dashboard";

interface OnboardingSnapshot {
  steps: EditorOnboardingStep[];
  complete: boolean;
}

export default function EditorOnboardingPage() {
  const router = useRouter();
  const [snapshot, setSnapshot] = useState<OnboardingSnapshot | null>(null);
  const [working, setWorking] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch("/api/editor/onboarding");
        const body = (await res.json()) as Partial<OnboardingSnapshot>;
        if (!cancelled) {
          setSnapshot({
            steps: body.steps ?? [],
            complete: body.complete === true,
          });
        }
      } catch {
        if (!cancelled) setSnapshot({ steps: [], complete: false });
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const finish = useCallback(async () => {
    if (working) return;
    setWorking(true);
    setError("");
    try {
      const res = await fetch("/api/editor/onboarding", { method: "POST" });
      if (!res.ok) {
        const body = (await res.json().catch(() => null)) as {
          error?: string;
        } | null;
        setError(body?.error ?? "Something went wrong. Try again.");
        setWorking(false);
        return;
      }
      router.replace(EDITOR_HOME);
    } catch {
      setError("Something went wrong. Try again.");
      setWorking(false);
    }
  }, [router, working]);

  if (!snapshot) {
    return (
      <div className="flex min-h-[60vh] items-center justify-center">
        <RippleLoader variant="drop" label="Loading" />
      </div>
    );
  }

  if (snapshot.complete) {
    return (
      <div className="mx-auto w-full max-w-2xl px-4 py-10">
        <div className="surface-card p-6 text-center">
          <CheckCircle2
            className="mx-auto mb-3 h-8 w-8 text-[var(--color-success)]"
            aria-hidden="true"
          />
          <h1 className="text-body-sm text-themed">
            You are all set
          </h1>
          <p className="mt-2 text-body-sm text-themed-muted">
            Your onboarding is finished. Your queue is open.
          </p>
          <Button className="mt-5" onClick={() => router.replace(EDITOR_HOME)}>
            Go to your dashboard
          </Button>
        </div>
      </div>
    );
  }

  return (
    <div className="mx-auto w-full max-w-2xl px-4 py-10">
      <h1 className="text-body-sm text-themed">
        Before your first job
      </h1>
      <p className="mt-2 text-body-sm text-themed-muted">
        Four short things. Read them once and your queue opens.
      </p>

      <ol className="mt-6 space-y-3">
        {snapshot.steps.map((step, index) => (
          <li key={step.id} className="surface-card p-5">
            <div className="flex items-start gap-3">
              <span
                aria-hidden="true"
                className="mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-[var(--surface-secondary)] font-mono text-micro tabular-nums text-themed-muted"
              >
                {index + 1}
              </span>
              <div>
                <h2 className="text-caption text-themed">{step.title}</h2>
                <p className="mt-1 text-body-sm leading-relaxed text-themed-muted">
                  {step.body}
                </p>
              </div>
            </div>
          </li>
        ))}
      </ol>

      {error ? (
        <p role="alert" className="mt-4 text-body-sm text-[var(--color-danger)]">
          {error}
        </p>
      ) : null}

      <Button
        className="mt-6 w-full sm:w-auto"
        onClick={finish}
        isLoading={working}
        data-testid="editor-onboarding-finish"
      >
        I have read this, open my queue
        <ArrowRight className="ml-2 h-4 w-4" aria-hidden="true" />
      </Button>
    </div>
  );
}
