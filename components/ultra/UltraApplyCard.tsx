"use client";

import { useEffect, useState } from "react";
import { useSession } from "next-auth/react";
import { GlassCard } from "@/components/ui/GlassCard";
import { Sparkles } from "lucide-react";
import {
  UltraApplicationFormFields,
  UltraApplicationSuccess,
  type UltraApplicationFormValues,
} from "@/components/ultra/UltraApplicationFormFields";

export function UltraApplyCard({ onApplied }: { onApplied?: () => void }) {
  const { data: session } = useSession();
  const [values, setValues] = useState<UltraApplicationFormValues>({
    email: "",
    monthlyRevenue: "",
    deals: "",
    videosPerDay: "",
  });
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<{ qualified: boolean } | null>(null);

  useEffect(() => {
    const email = session?.user?.email ?? "";
    if (email) setValues((prev) => ({ ...prev, email }));
  }, [session?.user?.email]);

  const submit = async () => {
    if (submitting) return;
    setSubmitting(true);
    setError(null);
    try {
      const res = await fetch("/api/ultra/apply", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          email: values.email.trim(),
          monthlyRevenue: Math.round(Number(values.monthlyRevenue) || 0),
          deals: Math.round(Number(values.deals) || 0),
          videosPerDay: Math.round(Number(values.videosPerDay) || 0),
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(typeof data.error === "string" ? data.error : "Could not submit application");
        return;
      }
      setResult({ qualified: !!data.qualified });
      onApplied?.();
    } catch {
      setError("Could not submit application");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <GlassCard className="max-w-lg mx-auto">
      <div className="flex items-center gap-3 mb-4">
        <div className="flex h-11 w-11 items-center justify-center rounded-xl bg-indigo-500/15">
          <Sparkles className="h-5 w-5 text-indigo-500" />
        </div>
        <div>
          <h2 className="text-xl font-bold text-themed">Apply for Ripple Ultra</h2>
          <p className="text-sm text-themed-muted">Managed posting, daily scripts, and a dedicated VA.</p>
        </div>
      </div>

      {result ? (
        <UltraApplicationSuccess qualified={result.qualified} />
      ) : (
        <UltraApplicationFormFields
          values={values}
          onChange={(patch) => setValues((prev) => ({ ...prev, ...patch }))}
          emailReadOnly={!!session?.user?.email}
          error={error}
          submitting={submitting}
          onSubmit={() => void submit()}
        />
      )}
    </GlassCard>
  );
}
