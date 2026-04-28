"use client";

import { useState } from "react";
import { motion } from "framer-motion";
import { Check, RotateCcw, X } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";

interface BulkOverrideBarProps {
  selectedCount: number;
  maxSelection: number;
  onApply: (amount: number) => Promise<void>;
  onReset: () => Promise<void>;
  onCancel: () => void;
}

export function BulkOverrideBar({
  selectedCount,
  maxSelection,
  onApply,
  onReset,
  onCancel,
}: BulkOverrideBarProps) {
  const [amount, setAmount] = useState<string>("");
  const [isApplying, setIsApplying] = useState(false);
  const [isResetting, setIsResetting] = useState(false);

  const isDisabled = isApplying || isResetting || selectedCount === 0;
  const overLimit = selectedCount > maxSelection;

  const handleApply = async () => {
    const parsed = parseFloat(amount);
    if (Number.isNaN(parsed) || parsed < 0) return;
    setIsApplying(true);
    try {
      await onApply(parsed);
    } finally {
      setIsApplying(false);
    }
  };

  const handleReset = async () => {
    setIsResetting(true);
    try {
      await onReset();
    } finally {
      setIsResetting(false);
    }
  };

  return (
    <motion.div
      initial={{ y: 80, opacity: 0 }}
      animate={{ y: 0, opacity: 1 }}
      exit={{ y: 80, opacity: 0 }}
      transition={{ type: "spring", stiffness: 280, damping: 26 }}
      className="fixed bottom-6 left-1/2 -translate-x-1/2 z-40"
    >
      <div className="glass-panel border border-themed shadow-2xl rounded-2xl px-4 py-3 flex items-center gap-3 flex-wrap max-w-[min(96vw,860px)]">
        <div className="flex items-center gap-2 min-w-0">
          <span className="text-sm font-semibold text-themed">
            {selectedCount} selected
          </span>
          {overLimit && (
            <span className="text-xs text-amber-500 dark:text-amber-400">
              Max {maxSelection} at a time
            </span>
          )}
        </div>

        <div className="h-5 w-px bg-[var(--glass-border)] hidden sm:block" />

        <div className="flex items-center gap-1.5">
          <span className="text-themed-muted text-sm">$</span>
          <Input
            type="number"
            min={0}
            step={0.01}
            value={amount}
            onChange={(ev) => setAmount(ev.target.value)}
            placeholder="Set earned amount"
            disabled={isDisabled || overLimit}
            className="w-44 h-9 text-sm"
          />
        </div>

        <div className="flex items-center gap-2 ml-auto">
          <Button
            size="sm"
            variant="primary"
            onClick={handleApply}
            isLoading={isApplying}
            disabled={
              isDisabled ||
              overLimit ||
              amount === "" ||
              Number.isNaN(parseFloat(amount))
            }
          >
            <Check className="w-3.5 h-3.5 mr-1" />
            Apply
          </Button>
          <Button
            size="sm"
            variant="secondary"
            onClick={handleReset}
            isLoading={isResetting}
            disabled={isDisabled || overLimit}
            title="Reset selected rows to automatic calculation"
          >
            <RotateCcw className="w-3.5 h-3.5 mr-1" />
            Reset to auto
          </Button>
          <Button
            size="sm"
            variant="ghost"
            onClick={onCancel}
            disabled={isApplying || isResetting}
          >
            <X className="w-3.5 h-3.5 mr-1" />
            Cancel
          </Button>
        </div>
      </div>
    </motion.div>
  );
}
