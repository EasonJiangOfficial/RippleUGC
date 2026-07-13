"use client";

import { Loader2 } from "lucide-react";

export interface UltraApplicationFormValues {
  email: string;
  monthlyRevenue: string;
  deals: string;
  videosPerDay: string;
}

export const ULTRA_FORM_INPUT_CLS =
  "w-full rounded-xl border border-themed bg-transparent px-3 py-2.5 text-sm text-themed placeholder:text-themed-dim focus:outline-none focus:ring-2 focus:ring-[var(--color-primary)]/40";

export const ULTRA_FORM_LABEL_CLS = "block text-xs font-medium text-themed-muted mb-1.5";

interface UltraApplicationFormFieldsProps {
  values: UltraApplicationFormValues;
  onChange: (patch: Partial<UltraApplicationFormValues>) => void;
  emailReadOnly?: boolean;
  intro?: string;
  error?: string | null;
  submitting?: boolean;
  onSubmit: () => void;
  submitLabel?: string;
}

export function UltraApplicationFormFields({
  values,
  onChange,
  emailReadOnly = false,
  intro = "Ultra is our managed, done-for-you service — dedicated VA, auto editing, scripting and posting. Tell us about your operation so we can see if it's a fit.",
  error,
  submitting = false,
  onSubmit,
  submitLabel = "Submit application",
}: UltraApplicationFormFieldsProps) {
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        onSubmit();
      }}
      className="space-y-4"
    >
      <p className="text-sm text-themed-muted">{intro}</p>
      <div>
        <label className={ULTRA_FORM_LABEL_CLS}>Your email</label>
        <input
          type="email"
          required
          readOnly={emailReadOnly}
          value={values.email}
          onChange={(e) => onChange({ email: e.target.value })}
          placeholder="you@example.com"
          className={ULTRA_FORM_INPUT_CLS}
        />
      </div>
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <div>
          <label className={ULTRA_FORM_LABEL_CLS}>Monthly UGC revenue ($)</label>
          <input
            type="number"
            min="0"
            required
            value={values.monthlyRevenue}
            onChange={(e) => onChange({ monthlyRevenue: e.target.value })}
            placeholder="5000"
            className={ULTRA_FORM_INPUT_CLS}
          />
        </div>
        <div>
          <label className={ULTRA_FORM_LABEL_CLS}>Brand deals you&apos;re in</label>
          <input
            type="number"
            min="0"
            required
            value={values.deals}
            onChange={(e) => onChange({ deals: e.target.value })}
            placeholder="3"
            className={ULTRA_FORM_INPUT_CLS}
          />
        </div>
      </div>
      <div>
        <label className={ULTRA_FORM_LABEL_CLS}>Videos you post per day</label>
        <input
          type="number"
          min="0"
          required
          value={values.videosPerDay}
          onChange={(e) => onChange({ videosPerDay: e.target.value })}
          placeholder="5"
          className={ULTRA_FORM_INPUT_CLS}
        />
      </div>
      {error && <p className="text-sm text-red-500">{error}</p>}
      <button
        type="submit"
        disabled={submitting}
        className="w-full rounded-xl bg-[var(--color-primary)] px-4 py-3 text-sm font-semibold text-[var(--color-primary-foreground)] transition-opacity hover:opacity-90 disabled:opacity-60 inline-flex items-center justify-center gap-2"
      >
        {submitting && <Loader2 className="h-4 w-4 animate-spin" />}
        {submitting ? "Submitting…" : submitLabel}
      </button>
    </form>
  );
}

export function UltraApplicationSuccess({ qualified }: { qualified: boolean }) {
  return (
    <div className="text-center py-4">
      {qualified ? (
        <>
          <h4 className="text-lg font-bold text-themed">You&apos;re on the Ultra waitlist</h4>
          <p className="mt-2 text-sm text-themed-muted">
            You&apos;re a great fit for Ultra. We&apos;ve added you to the waitlist and our team
            will reach out to book your onboarding call as spots open up. Keep an eye on your inbox.
          </p>
        </>
      ) : (
        <>
          <h4 className="text-lg font-bold text-themed">Thanks for applying</h4>
          <p className="mt-2 text-sm text-themed-muted">
            Ultra is built for high-volume creators, and you&apos;re just below our current
            threshold. We&apos;ve saved your details and our team will reach out as you scale.
          </p>
        </>
      )}
    </div>
  );
}
