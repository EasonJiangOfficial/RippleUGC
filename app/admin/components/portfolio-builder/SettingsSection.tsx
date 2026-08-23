"use client";
import { RippleLoader } from "@/components/shadcn/ripple-loader";

import { useCallback, useEffect, useState } from "react";
import { motion } from "framer-motion";
import { CheckCircle2, Save, Settings } from "lucide-react";
import { Toggle } from "@/components/ui/Toggle";
import type { PfBuilderSettings } from "./types";

/** Settings panel — admin-editable Portfolio Maker config. */
export default function SettingsSection() {
  const [form, setForm] = useState<PfBuilderSettings | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch("/api/admin/portfolio-builder/settings");
      if (res.ok) setForm((await res.json()) as PfBuilderSettings);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const save = async (): Promise<void> => {
    if (!form) return;
    setSaving(true);
    setSaved(false);
    try {
      const res = await fetch("/api/admin/portfolio-builder/settings", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          priceUsd: form.priceUsd,
          trialPreviewDays: form.trialPreviewDays,
          generationEnabled: form.generationEnabled,
          apiFallbackEnabled: form.apiFallbackEnabled,
          maxGenerationsPerDay: form.maxGenerationsPerDay,
          defaultRegenLimit: form.defaultRegenLimit,
        }),
      });
      if (res.ok) {
        setForm((await res.json()) as PfBuilderSettings);
        setSaved(true);
        setTimeout(() => setSaved(false), 3000);
      }
    } finally {
      setSaving(false);
    }
  };

  if (loading || !form) {
    return (
      <div className="flex justify-center py-20">
        <RippleLoader variant="inline" hideLabel color="current" label="Loading" size={24} className="text-themed-muted" />
      </div>
    );
  }

  return (
    <div className="max-w-2xl rounded-xl border border-themed bg-[var(--surface)] p-6">
      <h2 className="mb-6 flex items-center gap-2 text-lg font-semibold text-themed">
        <Settings className="h-5 w-5 text-themed-muted" />
        Portfolio Maker settings
      </h2>

      <div className="space-y-6">
        {/* Pricing + trial */}
        <div className="space-y-3">
          <h3 className="text-sm font-medium uppercase tracking-wide text-themed-muted">
            Pricing &amp; trial
          </h3>
          <div className="grid grid-cols-2 gap-4">
            <NumberField
              label="Price (USD)"
              value={form.priceUsd}
              min={0}
              step={1}
              onChange={(v) => setForm({ ...form, priceUsd: v })}
            />
            <NumberField
              label="Trial preview (days)"
              value={form.trialPreviewDays}
              min={1}
              max={90}
              onChange={(v) => setForm({ ...form, trialPreviewDays: v })}
            />
          </div>
        </div>

        {/* Generation controls */}
        <div className="space-y-3">
          <h3 className="text-sm font-medium uppercase tracking-wide text-themed-muted">
            Generation
          </h3>
          <Toggle
            label="Generation enabled"
            description={
              form.generationEnabled
                ? undefined
                : "New portfolio submissions are refused"
            }
            checked={form.generationEnabled}
            tone="emerald"
            onChange={(next) =>
              setForm({ ...form, generationEnabled: next })
            }
          />
          <Toggle
            label="API fallback (PORTFOLIO_API_FALLBACK)"
            description="Allow the metered ANTHROPIC_API_KEY when the subscription is rate-limited"
            checked={form.apiFallbackEnabled}
            tone="amber"
            onChange={(next) =>
              setForm({
                ...form,
                apiFallbackEnabled: next,
              })
            }
          />
        </div>

        {/* Caps */}
        <div className="space-y-3">
          <h3 className="text-sm font-medium uppercase tracking-wide text-themed-muted">
            Per-run caps
          </h3>
          <div className="grid grid-cols-2 gap-4">
            <NumberField
              label="Max generations / day"
              value={form.maxGenerationsPerDay}
              min={1}
              max={1000}
              onChange={(v) =>
                setForm({ ...form, maxGenerationsPerDay: v })
              }
            />
            <NumberField
              label="Default regen limit (per user)"
              value={form.defaultRegenLimit}
              min={0}
              max={100}
              onChange={(v) => setForm({ ...form, defaultRegenLimit: v })}
            />
          </div>
          <p className="text-xs text-themed-dim">
            Admin-initiated regenerations are always unlimited. This cap only
            applies to creator self-serve regenerations on new portfolios.
          </p>
        </div>
      </div>

      <div className="mt-8 flex items-center gap-3">
        <button
          type="button"
          onClick={save}
          disabled={saving}
          className="flex items-center gap-2 rounded-xl bg-[var(--color-primary)] px-6 py-2.5 text-sm font-medium text-[var(--color-primary-foreground)] transition-colors hover:bg-[var(--color-primary-hover)] disabled:opacity-50"
        >
          <Save className="h-4 w-4" />
          {saving ? "Saving..." : "Save settings"}
        </button>
        {saved && (
          <motion.span
            initial={{ opacity: 0, x: -10 }}
            animate={{ opacity: 1, x: 0 }}
            className="flex items-center gap-1 text-sm text-[var(--color-success)]"
          >
            <CheckCircle2 className="h-4 w-4" />
            Saved
          </motion.span>
        )}
      </div>
    </div>
  );
}

function NumberField({
  label,
  value,
  onChange,
  min,
  max,
  step,
}: {
  label: string;
  value: number;
  onChange: (v: number) => void;
  min?: number;
  max?: number;
  step?: number;
}) {
  return (
    <div>
      <label className="mb-1.5 block text-xs text-themed-muted">{label}</label>
      <input
        type="number"
        value={value}
        min={min}
        max={max}
        step={step ?? 1}
        onChange={(e) => {
          const n = Number(e.target.value);
          if (!Number.isNaN(n)) onChange(n);
        }}
        className="h-10 w-full rounded-lg border border-themed bg-[var(--surface-secondary)] px-3 py-2 text-sm text-themed font-mono tabular-nums"
      />
    </div>
  );
}

