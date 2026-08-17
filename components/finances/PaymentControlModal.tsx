"use client";

import { useEffect, useRef, useState } from "react";
import { motion } from "framer-motion";
import { Check, RotateCcw, EyeOff, DollarSign } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { Toggle } from "@/components/ui/Toggle";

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
  /**
   * True when the brand set this post's payout amount. The creator may NOT
   * clear/overwrite it OR exclude the post (the /api/finances/post-payment
   * route 403s both), so the modal renders every control disabled with an
   * explanatory note. Single-row only; ignored in bulk mode.
   */
  brandLocked?: boolean;
  /**
   * When provided, the modal renders in BULK mode: it sets a single custom
   * price across every id in `bulkSelection` instead of editing one row.
   * The ignore toggle and reset button are hidden — bulk mode is exclusively
   * for stamping a custom amount. Pair with `onBulkSave`.
   */
  bulkSelection?: readonly string[];
  /**
   * Called instead of `onSave` when `bulkSelection` is non-empty. The parent
   * is responsible for fanning out the amount across `ids` (typically via
   * `applyBulkAction` with action="setCustomPrice"). Promise should reject
   * with an Error if the whole batch fails so the modal can surface it.
   */
  onBulkSave?: (amount: number, ids: readonly string[]) => Promise<void>;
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
  brandLocked = false,
  bulkSelection,
  onBulkSave,
}: PaymentControlModalProps) {
  // Bulk mode is engaged only when the caller passes a non-empty selection
  // AND a corresponding save callback. We avoid implicit fallbacks — the
  // single-row path stays exactly the same as before.
  const isBulkMode =
    Array.isArray(bulkSelection) &&
    bulkSelection.length > 0 &&
    typeof onBulkSave === "function";
  const bulkCount = isBulkMode ? bulkSelection!.length : 0;
  // Brand-locked rows are read-only (single-row only). Every control is
  // disabled and a note explains why; the server enforces the same 403.
  const locked = !isBulkMode && brandLocked;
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

  // Focus the amount input on open (unless the post is ignored — but in
  // bulk mode there's no "ignored" state, the input is always the primary
  // affordance).
  useEffect(() => {
    if (isBulkMode || !current.ignorePayment) {
      inputRef.current?.focus();
      inputRef.current?.select();
    }
  }, [current.ignorePayment, isBulkMode]);

  const hasOverride = amountText.trim() !== "";

  const parsedOverride = (): number | null => {
    if (!hasOverride) return null;
    const n = parseFloat(amountText);
    if (Number.isNaN(n) || !Number.isFinite(n) || n < 0) return Number.NaN;
    return Math.round(n * 100) / 100;
  };

  // In bulk mode the "dirty" concept changes: the user is stamping a NEW
  // amount across many rows, so we require a numeric entry (no clearing).
  // In single-row mode we keep the original behavior — dirty when any field
  // diverges from the current persisted state.
  const isDirty = isBulkMode
    ? hasOverride && parsedOverride() !== null && !Number.isNaN(parsedOverride())
    : ignore !== current.ignorePayment ||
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
    if (isBulkMode) {
      // Bulk path: stamp the SAME custom amount across every selected id.
      // We require a number (not null) — setting a "blank" price across
      // many rows isn't a meaningful action; if the user wants the default
      // they should use "Use default pay" instead.
      if (override === null) {
        setErrorMsg("Enter an amount to apply to all selected posts.");
        return;
      }
      setErrorMsg(null);
      setIsSaving(true);
      try {
        await onBulkSave!(override, bulkSelection!);
        onClose();
      } catch (err) {
        setErrorMsg(
          err instanceof Error ? err.message : "Failed to save. Try again.",
        );
      } finally {
        setIsSaving(false);
      }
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
        className="absolute inset-0 bg-[var(--scrim)] backdrop-blur-sm"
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
        <div className="absolute top-0 right-0 -mr-16 -mt-16 w-32 h-32 rounded-full bg-[color-mix(in_srgb,var(--color-success)_20%,transparent)] blur-3xl pointer-events-none" />

        <div className="relative z-10 p-5">
          {/* Header */}
          <div className="flex items-start gap-3 mb-4">
            <div className="p-2 rounded-xl surface-secondary text-[var(--color-success)] shrink-0">
              <DollarSign className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <h3 className="text-base font-semibold text-themed leading-tight">
                {isBulkMode ? "Set custom price" : "Post payment"}
              </h3>
              <p className="text-xs text-themed-muted truncate mt-0.5">
                {isBulkMode
                  ? `Apply to ${bulkCount} selected post${bulkCount === 1 ? "" : "s"}`
                  : postLabel}
              </p>
            </div>
          </div>

          {/* Computed default reference — single-row only; in bulk mode each
              row has its own default, so showing one number would mislead. */}
          {!isBulkMode && (
            <div className="flex items-center justify-between rounded-xl surface-secondary px-3 py-2 mb-4">
              <span className="text-xs text-themed-muted">Campaign default</span>
              <span className="text-sm font-semibold text-themed">
                {formatMoney(computedAmount)}
              </span>
            </div>
          )}

          {/* Set custom payment amount */}
          <label className="block text-xs font-medium text-themed-muted mb-1.5">
            {isBulkMode
              ? `Set the same amount for all ${bulkCount} post${bulkCount === 1 ? "" : "s"}`
              : "Set payment amount"}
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
              disabled={isSaving || locked || (!isBulkMode && ignore)}
              placeholder={
                isBulkMode
                  ? "Enter amount in USD"
                  : `Default (${formatMoney(computedAmount)})`
              }
              className="flex-1 h-9 text-sm"
            />
          </div>
          <p className="text-[11px] text-themed-dim mb-4">
            {isBulkMode
              ? "Each selected post will be stamped with this exact amount."
              : "Leave blank to use the campaign-computed amount."}
          </p>

          {/* Brand-lock note — the creator can't change or exclude a payout
              the brand set; every control above/below is disabled to match. */}
          {locked && (
            <p
              className="text-[11px] text-[var(--color-warning)] mb-4 -mt-2"
              role="note"
            >
              Your brand set this payout amount — ask them to change it.
            </p>
          )}

          {/* Ignore payment toggle — single-row only. Bulk mode is purely
              for stamping a custom price; the ignore action has its own
              bulk button on the selection bar. */}
          {!isBulkMode && (
          <div
            className={`w-full flex items-center justify-between gap-3 rounded-xl border px-3 py-2.5 mb-4 transition-colors ${
              ignore
                ? "border-[color-mix(in_srgb,var(--color-warning)_40%,transparent)] bg-[color-mix(in_srgb,var(--color-warning)_10%,transparent)]"
                : "border-themed surface-secondary"
            } ${isSaving ? "opacity-60 pointer-events-none" : ""}`}
          >
            <span className="flex items-center gap-2 min-w-0">
              <EyeOff
                className={`w-3.5 h-3.5 shrink-0 ${
                  ignore ? "text-[var(--color-warning)]" : "text-themed-dim"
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
            <Toggle
              checked={ignore}
              onChange={(next) => setIgnore(next)}
              ariaLabel="Ignore payment"
              tone="amber"
              size="sm"
              disabled={isSaving || locked}
            />
          </div>
          )}

          {errorMsg && (
            <p className="text-xs text-[var(--color-danger)] mb-3" role="alert">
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
              disabled={isSaving || locked || !isDirty}
              className="flex-1"
            >
              <Check className="w-3.5 h-3.5 mr-1" />
              Save
            </Button>
            {!isBulkMode && (
              <Button
                size="sm"
                variant="ghost"
                onClick={handleReset}
                disabled={isSaving || locked || !hasAnyCustom}
                title={
                  hasAnyCustom
                    ? "Clear override and un-ignore: revert to campaign default"
                    : "Already using the campaign default"
                }
              >
                <RotateCcw className="w-3.5 h-3.5 mr-1" />
                Reset to default
              </Button>
            )}
          </div>
        </div>
      </motion.div>
    </div>
  );
}
