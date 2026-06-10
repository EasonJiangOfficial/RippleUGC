"use client";

import { useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { ChevronLeft, ChevronRight, Loader2 } from "lucide-react";
import { PortfolioFormSchema } from "@/lib/portfolio/schema";
import {
  usePortfolioDraft,
  type PortfolioDraft,
} from "@/components/portfolio/usePortfolioDraft";
import {
  IdentityStep,
  PhotosStep,
  NichesStep,
  HandlesStep,
  MetricsStep,
  ViralStep,
  BrandsStep,
  TestimonialsStep,
  AestheticStep,
  type StepProps,
} from "@/components/portfolio/FormSteps";

/** Ordered step definitions for the portfolio builder. */
const STEPS: {
  key: string;
  title: string;
  subtitle: string;
  Body: (p: StepProps) => React.ReactNode;
}[] = [
  {
    key: "identity",
    title: "Let's start",
    subtitle: "Your name, email and subdomain.",
    Body: IdentityStep,
  },
  {
    key: "photos",
    title: "Your photos",
    subtitle: "A profile photo makes your portfolio shine.",
    Body: PhotosStep,
  },
  {
    key: "niches",
    title: "Your niches",
    subtitle: "What kind of content do you create?",
    Body: NichesStep,
  },
  {
    key: "handles",
    title: "Your handles",
    subtitle: "Where can brands find you?",
    Body: HandlesStep,
  },
  {
    key: "metrics",
    title: "Your metrics",
    subtitle: "Show the numbers that matter.",
    Body: MetricsStep,
  },
  {
    key: "viral",
    title: "Example UGC",
    subtitle:
      "Screenshots of your best work — tag each one with the brand and view count.",
    Body: ViralStep,
  },
  {
    key: "brands",
    title: "Brand work",
    subtitle: "Brands you've partnered with.",
    Body: BrandsStep,
  },
  {
    key: "testimonials",
    title: "Testimonials",
    subtitle: "What brands say about working with you.",
    Body: TestimonialsStep,
  },
  {
    key: "aesthetic",
    title: "Your aesthetic",
    subtitle: "Set the look and feel.",
    Body: AestheticStep,
  },
];

/** Per-step required-field validation. Returns a field→message map. */
function validateStep(
  stepKey: string,
  draft: PortfolioDraft,
): Record<string, string> {
  const errors: Record<string, string> = {};
  if (stepKey === "identity") {
    if (!draft.email || !/^[^@]+@[^@]+\.[^@]+$/.test(draft.email))
      errors.email = "Enter a valid email";
    if (!draft.displayName?.trim())
      errors.displayName = "Name is required";
    if (!draft.preferredSlug || draft.preferredSlug.length < 3)
      errors.preferredSlug = "Subdomain must be at least 3 characters";
  }
  if (stepKey === "niches" && (draft.niches?.length ?? 0) < 1) {
    errors.niches = "Pick at least one niche";
  }
  if (stepKey === "handles") {
    const valid = (draft.handles ?? []).filter((h) => h.handle.trim());
    if (valid.length < 1) errors.handles = "Add at least one handle";
  }
  return errors;
}

/**
 * The multi-step portfolio builder. State persists to localStorage; final
 * submit validates against the shared zod schema and posts to
 * `/api/portfolio/submit`.
 */
export function FormStepper() {
  const router = useRouter();
  const { draft, update, clear, loaded } = usePortfolioDraft();
  const [stepIndex, setStepIndex] = useState(0);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);

  const step = STEPS[stepIndex];
  const isLast = stepIndex === STEPS.length - 1;
  const progress = useMemo(
    () => Math.round(((stepIndex + 1) / STEPS.length) * 100),
    [stepIndex],
  );

  const goNext = (): void => {
    const stepErrors = validateStep(step.key, draft);
    if (Object.keys(stepErrors).length > 0) {
      setErrors(stepErrors);
      return;
    }
    setErrors({});
    setStepIndex((i) => Math.min(i + 1, STEPS.length - 1));
  };

  const goBack = (): void => {
    setErrors({});
    setStepIndex((i) => Math.max(i - 1, 0));
  };

  const handleSubmit = async (): Promise<void> => {
    setSubmitError(null);
    // Drop empty optional values before validation.
    const cleaned: PortfolioDraft = {
      ...draft,
      handles: (draft.handles ?? []).filter((h) => h.handle.trim()),
      brands: (draft.brands ?? []).filter((b) => b.name.trim()),
      metrics: (draft.metrics ?? []).filter(
        (m) => m.label.trim() && m.value.trim(),
      ),
      testimonials: (draft.testimonials ?? []).filter(
        (t) => t.quote.trim() && t.name.trim(),
      ),
      // Connected-account selection: omit entirely when no account is
      // picked — the schema treats an empty selection as "feature unused".
      liveExamples: draft.liveExamples?.accountIds?.length
        ? { accountIds: draft.liveExamples.accountIds }
        : undefined,
    };

    const parsed = PortfolioFormSchema.safeParse(cleaned);
    if (!parsed.success) {
      const first = parsed.error.errors[0];
      setSubmitError(
        first ? `${first.path.join(".")}: ${first.message}` : "Please check your details",
      );
      return;
    }

    setSubmitting(true);
    try {
      const res = await fetch("/api/portfolio/submit", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(parsed.data),
      });
      const data = (await res.json().catch(() => ({}))) as {
        portfolioId?: string;
        error?: string;
      };
      if (!res.ok || !data.portfolioId) {
        setSubmitError(data.error ?? "Submission failed. Please try again.");
        return;
      }
      clear();
      router.push("/portfolio-maker/check-email");
    } catch {
      setSubmitError("Network error. Please try again.");
    } finally {
      setSubmitting(false);
    }
  };

  if (!loaded) {
    return (
      <div className="flex justify-center py-20">
        <Loader2 className="h-6 w-6 animate-spin text-[var(--glass-text-dim)]" />
      </div>
    );
  }

  const StepBody = step.Body;

  return (
    <div className="mx-auto max-w-xl px-6 py-12">
      {/* Progress */}
      <div className="mb-8">
        <div className="mb-2 flex items-center justify-between text-xs text-[var(--glass-text-dim)]">
          <span>
            Step {stepIndex + 1} of {STEPS.length}
          </span>
          <span>{progress}%</span>
        </div>
        <div className="h-1.5 overflow-hidden rounded-full bg-[var(--surface-secondary)]">
          <div
            className="h-full rounded-full bg-[var(--color-primary)] transition-all"
            style={{ width: `${progress}%` }}
          />
        </div>
      </div>

      <h1 className="text-2xl font-bold">{step.title}</h1>
      <p className="mb-6 mt-1 text-sm text-[var(--glass-text-muted)]">
        {step.subtitle}
      </p>

      <div className="rounded-2xl border border-[var(--input-border)] bg-[var(--surface)] p-6">
        <StepBody draft={draft} update={update} errors={errors} />
      </div>

      {submitError && (
        <p className="mt-4 rounded-lg bg-[var(--color-danger)]/10 px-4 py-2.5 text-sm text-[var(--color-danger)]">
          {submitError}
        </p>
      )}

      <div className="mt-6 flex items-center justify-between">
        <button
          type="button"
          onClick={goBack}
          disabled={stepIndex === 0}
          className="flex items-center gap-1.5 rounded-lg px-4 py-2.5 text-sm font-medium text-[var(--glass-text-muted)] transition hover:text-[var(--foreground)] disabled:opacity-40"
        >
          <ChevronLeft className="h-4 w-4" /> Back
        </button>

        {isLast ? (
          <button
            type="button"
            onClick={handleSubmit}
            disabled={submitting}
            className="flex items-center gap-2 rounded-lg bg-[var(--color-primary)] px-6 py-2.5 text-sm font-semibold text-white transition hover:bg-[var(--color-primary-hover)] disabled:opacity-60"
          >
            {submitting && <Loader2 className="h-4 w-4 animate-spin" />}
            {submitting ? "Submitting…" : "Build my portfolio"}
          </button>
        ) : (
          <button
            type="button"
            onClick={goNext}
            className="flex items-center gap-1.5 rounded-lg bg-[var(--color-primary)] px-6 py-2.5 text-sm font-semibold text-white transition hover:bg-[var(--color-primary-hover)]"
          >
            Next <ChevronRight className="h-4 w-4" />
          </button>
        )}
      </div>
    </div>
  );
}
