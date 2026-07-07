"use client";

import { useState } from "react";
import { GlassCard } from "@/components/ui/GlassCard";
import { Button } from "@/components/ui/Button";
import { Loader2, Sparkles } from "lucide-react";
import { useToast } from "@/lib/toast-context";

export function UltraApplyCard({ onApplied }: { onApplied?: () => void }) {
  const toast = useToast();
  const [notes, setNotes] = useState("");
  const [submitting, setSubmitting] = useState(false);

  const submit = async () => {
    if (submitting) return;
    setSubmitting(true);
    try {
      const res = await fetch("/api/ultra/apply", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ notes: notes.trim() || undefined }),
      });
      const data = await res.json();
      if (!res.ok) {
        toast.error(data.error ?? "Could not submit application");
        return;
      }
      toast.success("Application submitted — we'll be in touch soon");
      onApplied?.();
    } catch {
      toast.error("Could not submit application");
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
      <p className="text-sm text-themed-muted mb-4">
        Tell us a bit about your operation. Our team reviews every application and emails you when there is an update.
      </p>
      <label className="block text-xs font-medium text-themed-muted mb-1.5">Why Ultra? (optional)</label>
      <textarea
        value={notes}
        onChange={(e) => setNotes(e.target.value)}
        rows={4}
        maxLength={5000}
        placeholder="Monthly revenue, volume, brands you work with…"
        className="w-full rounded-xl border border-themed bg-transparent px-3 py-2.5 text-sm text-themed placeholder:text-themed-dim focus:outline-none focus:ring-2 focus:ring-indigo-500/40 mb-4"
      />
      <Button onClick={() => void submit()} isLoading={submitting} className="w-full bg-indigo-600 hover:bg-indigo-500">
        Submit application
      </Button>
    </GlassCard>
  );
}
