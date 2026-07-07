"use client";

import { useState } from "react";
import { Modal } from "@/components/ui/Modal";
import { Sparkles } from "lucide-react";
import {
  UltraApplicationFormFields,
  UltraApplicationSuccess,
  type UltraApplicationFormValues,
} from "@/components/ultra/UltraApplicationFormFields";

export function UltraApplyButton({
  className,
  label = "Apply for Ultra",
}: {
  className?: string;
  label?: string;
}) {
  const [open, setOpen] = useState(false);
  const [values, setValues] = useState<UltraApplicationFormValues>({
    email: "",
    monthlyRevenue: "",
    deals: "",
    videosPerDay: "",
  });
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<{ qualified: boolean } | null>(null);

  const reset = () => {
    setOpen(false);
    setTimeout(() => {
      setResult(null);
      setError(null);
    }, 200);
  };

  const submit = async () => {
    if (submitting) return;
    setSubmitting(true);
    setError(null);
    try {
      const res = await fetch("/api/ultra-lead", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          email: values.email.trim(),
          monthlyRevenue: Math.round(Number(values.monthlyRevenue) || 0),
          deals: Math.round(Number(values.deals) || 0),
          videosPerDay: Math.round(Number(values.videosPerDay) || 0),
        }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        qualified?: boolean;
        error?: unknown;
      };
      if (!res.ok) {
        throw new Error(
          typeof data.error === "string" ? data.error : "Please check your answers and try again.",
        );
      }
      setResult({ qualified: !!data.qualified });
    } catch (e) {
      setError(e instanceof Error ? e.message : "Something went wrong.");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <>
      <button type="button" onClick={() => setOpen(true)} className={className}>
        {label}
      </button>

      <Modal isOpen={open} onClose={reset} title="Apply for Ripple Ultra" size="lg">
        {result ? (
          <div className="text-center py-4">
            <div className="mx-auto mb-4 flex h-12 w-12 items-center justify-center rounded-full bg-[var(--color-primary)]/15">
              <Sparkles className="h-6 w-6 text-[var(--color-primary)]" />
            </div>
            <UltraApplicationSuccess qualified={result.qualified} />
          </div>
        ) : (
          <UltraApplicationFormFields
            values={values}
            onChange={(patch) => setValues((prev) => ({ ...prev, ...patch }))}
            error={error}
            submitting={submitting}
            onSubmit={() => void submit()}
          />
        )}
      </Modal>
    </>
  );
}
