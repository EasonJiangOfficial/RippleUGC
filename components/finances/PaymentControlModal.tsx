"use client";

import { useEffect, useRef, useState } from "react";
import { motion } from "framer-motion";
import { Check, RotateCcw, EyeOff, DollarSign } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";

/**
 * Per-post payment control modal.
 *
 * Opened by clicking a post's payment amount in the finances table. Replaces
 * the old "Select"/checkbox-column mechanism. Lets the creator:
 *   1. Set a custom payment amount for this one post (override computed pay).
 *   2. Ignore the post entirely (exclude from payment totals).
 *   3. Reset to the campaign's computed amount (clear override + un-ignore).
 *
 * The component is presentational — all persistence is delegated to `onSave`,
 * which patches /api/finances/post-payment. State changes are computed and
 * passed up immutably; this component never mutates the incoming row.
 */

export interface PaymentControlState {
  /** true = post excluded from payment totals */
  ignorePayment: boolean;
  /** custom dollar amount, or null when using the computed amount */
  paymentOverride: number | null;
}

interface PaymentControlModalProps {
  /** Short label for the post being edited (caption / title). */
  postLabel: string;
  /** The campaign-computed payment for this post (the default). */
  computedAmount: number;
  /** Current persisted state for this post. */
  current: PaymentControlState;
  /**
   * Persist a new state. Should resolve once the change is committed; the
   * modal stays open and shows a spinner until it settles.
   */
  onSave: (next: PaymentControlState) => Promise<void>;
  onClose: () => void;
}

function formatMoney(n: number): string {
  return n.toLocaleString("en-US", { style: "currency", currency: "USD" });
}

export function PaymentControlModal({
  postLabel,
  computedAmount,
  current,
  onSave,
  onClose,
}: PaymentControlModalProps) {
  const [ignore, setIgnore] = useState(current.ignorePayment);
  const [amountText, setAmountText] = useState(
    current.paymentOverride !== null
      ? current.paymentOverride.toFixed(2)
      : "",
  );
  const [isSaving, setIsSaving] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const cardRef = useRef<HTMLDivElement>(null);

  // Lock body scroll while the modal is open.
  useEffect(() => {
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = prev;
    };
  }, []);

  // Close on Escape.
  useEffect(() => {
    const handler = (ev: KeyboardEvent) => {
      if (ev.key === "Escape" && !isSaving) onClose();
    };
    document.addEventListener("keydown", handler);
    return () => document.removeEventListener("keydown", handler);
  }, [onClose, isSaving]);

  // Focus the amount input on open (unless the post is ignored).
  useEffect(() => {
    if (!current.ignorePayment) {
      inputRef.current?.focus();
      inputRef.current?.select();
    }
  }, [current.ignorePayment]);

  const hasOverride = amountText.trim() !== "";

  const parsedOverride = (): number | null => {
    if (!hasOverride) return null;
    const n = parseFloat(amountText);
    if (Number.isNaN(n) || !Number.isFinite(n) || n < 0) return Number.NaN;
    return Math.round(n * 100) / 100;
  };

  const isDirty =
    ignore !== current.ignorePayment ||
    parsedOverride() !== current.paymentOverride;

  const hasAnyCustom = current.ignorePayment || current.paymentOverride !== null;

  const commit = async (next: PaymentControlState): Promise<void> => {
    setErrorMsg(null);
    setIsSaving(true);
    try {
      await onSave(next);
      onClose();
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : "Failed to save. Try again.",
      );
    } finally {
      setIsSaving(false);
    }
  };

  const handleSave = async () => {
    const override = parsedOverride();
    if (Number.isNaN(override)) {
      setErrorMsg("Enter a valid non-negative amount.");
      return;
    }
    await commit({ ignorePayment: ignore, paymentOverride: override });
  };

  const handleReset = async () => {
    await commit({ ignorePayment: false, paymentOverride: null });
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 sm:p-6">
      <motion.div
        initial={{ opacity: 0 }}
        animate={{ opacity: 1 }}
        exit={{ opacity: 0 }}
        onClick={() => !isSaving && onClose()}
        className="absolute inset-0 bg-black/60 backdrop-blur-sm"
      />

      <motion.div
        ref={cardRef}
        role="dialog"
        aria-modal="true"
        aria-label="Edit post payment"
        initial={{ opacity: 0, scale: 0.96, y: 16 }}
        animate={{ opacity: 1, scale: 1, y: 0 }}
        exit={{ opacity: 0, scale: 0.96, y: 16 }}
        transition={{ type: "spring", stiffness: 380, damping: 28 }}
        onClick={(ev) => ev.stopPropagation()}
        className="relative w-full max-w-sm glass-panel overflow-hidden shadow-2xl rounded-2xl"
      >
        <div className="absolute top-0 right-0 -mr-16 -mt-16 w-32 h-32 rounded-full bg-emerald-500/20 blur-3xl pointer-events-none" />

        <div className="relative z-10 p-5">
          {/* Header */}
          <div className="flex items-start gap-3 mb-4">
            <div className="p-2 rounded-xl surface-secondary text-emerald-400 shrink-0">
              <DollarSign className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <h3 className="text-base font-semibold text-themed leading-tight">
                Post payment
              </h3>
              <p className="text-xs text-themed-muted truncate mt-0.5">
                {postLabel}
              </p>
            </div>
          </div>

          {/* Computed default reference */}
          <div className="flex items-center justify-between rounded-xl surface-secondary px-3 py-2 mb-4">
            <span className="text-xs text-themed-muted">Campaign default</span>
            <span className="text-sm font-semibold text-themed">
              {formatMoney(computedAmount)}
            </span>
          </div>

          {/* Set custom payment amount */}
          <label className="block text-xs font-medium text-themed-muted mb-1.5">
            Set payment amount
          </label>
          <div className="flex items-center gap-1.5 mb-1">
            <span className="text-themed-muted text-sm">$</span>
            <Input
              ref={inputRef}
              type="number"
              min={0}
              step={0.01}
              value={amountText}
              onChange={(ev) => {
                setAmountText(ev.target.value);
                setErrorMsg(null);
              }}
              onKeyDown={(ev) => {
                if (ev.key === "Enter") {
                  ev.preventDefault();
                  handleSave();
                }
              }}
              disabled={isSaving || ignore}
              placeholder={`Default (${formatMoney(computedAmount)})`}
              className="flex-1 h-9 text-sm"
            />
          </div>
          <p className="text-[11px] text-themed-dim mb-4">
            Leave blank to use the campaign-computed amount.
          </p>

          {/* Ignore payment toggle */}
          <button
            type="button"
            onClick={() => setIgnore((v) => !v)}
            disabled={isSaving}
            aria-pressed={ignore}
            className={`w-full flex items-center justify-between gap-3 rounded-xl border px-3 py-2.5 mb-4 transition-colors ${
              ignore
                ? "border-amber-500/40 bg-amber-500/10"
                : "border-themed surface-secondary hover:border-amber-500/30"
            } disabled:opacity-60`}
          >
            <span className="flex items-center gap-2 min-w-0">
              <EyeOff
                className={`w-3.5 h-3.5 shrink-0 ${
                  ignore ? "text-amber-500" : "text-themed-dim"
                }`}
              />
              <span className="text-left min-w-0">
                <span className="block text-sm text-themed">
                  Ignore payment
                </span>
                <span className="block text-[11px] text-themed-dim">
                  Exclude this post from payment totals
                </span>
              </span>
            </span>
            {/*
             * Visual switch only — the outer <button aria-pressed> is the
             * actual interactive control (the whole row is the hit target),
             * so we render the switch as a decorative inline-flex pill that
             * matches the canonical Toggle geometry (20x36 track, 16x16
             * thumb, symmetric 2px gutters). This stays in sync with
             * components/ui/Toggle.tsx's `sm` size.
             */}
            <span
              aria-hidden
              className={`relative inline-flex items-center w-9 h-5 rounded-full shrink-0 transition-colors ${
                ignore ? "bg-amber-500" : "bg-themed-dim/40"
              }`}
            >
              <span
                className={`inline-block w-4 h-4 rounded-full bg-white shadow-sm transition-transform ${
                  ignore ? "translate-x-[18px]" : "translate-x-[2px]"
                }`}
              />
            </span>
          </button>

          {errorMsg && (
            <p className="text-xs text-red-500 mb-3" role="alert">
              {errorMsg}
            </p>
          )}

          {/* Actions */}
          <div className="flex items-center gap-2">
            <Button
              size="sm"
              variant="primary"
              onClick={handleSave}
              isLoading={isSaving}
              disabled={isSaving || !isDirty}
              className="flex-1"
            >
              <Check className="w-3.5 h-3.5 mr-1" />
              Save
            </Button>
            <Button
              size="sm"
              variant="ghost"
              onClick={handleReset}
              disabled={isSaving || !hasAnyCustom}
              title={
                hasAnyCustom
                  ? "Clear override and un-ignore — revert to campaign default"
                  : "Already using the campaign default"
              }
            >
              <RotateCcw className="w-3.5 h-3.5 mr-1" />
              Reset to default
            </Button>
          </div>
        </div>
      </motion.div>
    </div>
  );
}
