"use client";

import { useEffect, useRef, useState } from "react";
import { motion } from "framer-motion";
import { Check, RotateCcw, X } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";

interface OverrideEditPopoverProps {
  initialAmount: number;
  isManualOverride: boolean;
  onApply: (amount: number) => Promise<void>;
  onReset: () => Promise<void>;
  onClose: () => void;
}

export function OverrideEditPopover({
  initialAmount,
  isManualOverride,
  onApply,
  onReset,
  onClose,
}: OverrideEditPopoverProps) {
  const [value, setValue] = useState<string>(initialAmount.toFixed(2));
  const [isApplying, setIsApplying] = useState(false);
  const [isResetting, setIsResetting] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    inputRef.current?.focus();
    inputRef.current?.select();
  }, []);

  // Close on outside click
  useEffect(() => {
    const handler = (ev: MouseEvent) => {
      if (
        containerRef.current &&
        !containerRef.current.contains(ev.target as Node)
      ) {
        onClose();
      }
    };
    document.addEventListener("mousedown", handler);
    return () => document.removeEventListener("mousedown", handler);
  }, [onClose]);

  // Close on escape
  useEffect(() => {
    const handler = (ev: KeyboardEvent) => {
      if (ev.key === "Escape") onClose();
    };
    document.addEventListener("keydown", handler);
    return () => document.removeEventListener("keydown", handler);
  }, [onClose]);

  const handleApply = async () => {
    const parsed = parseFloat(value);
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

  const handleKey = (ev: React.KeyboardEvent<HTMLInputElement>) => {
    if (ev.key === "Enter") {
      ev.preventDefault();
      handleApply();
    }
  };

  const isDisabled = isApplying || isResetting;

  return (
    <motion.div
      ref={containerRef}
      initial={{ opacity: 0, y: -4, scale: 0.98 }}
      animate={{ opacity: 1, y: 0, scale: 1 }}
      exit={{ opacity: 0, y: -4, scale: 0.98 }}
      transition={{ type: "spring", stiffness: 320, damping: 26 }}
      onClick={(ev) => ev.stopPropagation()}
      className="absolute right-0 top-full mt-2 z-30 w-64 rounded-xl glass-panel border border-themed shadow-xl p-3"
    >
      <div className="flex items-center justify-between mb-2">
        <span className="text-xs font-medium text-themed-muted">
          Override earnings
        </span>
        <button
          type="button"
          onClick={onClose}
          className="text-themed-dim hover:text-themed transition-colors"
          aria-label="Close"
        >
          <X className="w-3.5 h-3.5" />
        </button>
      </div>
      <div className="flex items-center gap-1.5">
        <span className="text-themed-muted text-sm">$</span>
        <Input
          ref={inputRef}
          type="number"
          min={0}
          step={0.01}
          value={value}
          onChange={(ev) => setValue(ev.target.value)}
          onKeyDown={handleKey}
          disabled={isDisabled}
          placeholder="0.00"
          className="flex-1 h-8 text-sm"
        />
      </div>
      <div className="flex items-center gap-2 mt-2.5">
        <Button
          size="sm"
          variant="primary"
          onClick={handleApply}
          isLoading={isApplying}
          disabled={isDisabled}
          className="flex-1"
        >
          <Check className="w-3.5 h-3.5 mr-1" />
          Apply
        </Button>
        <Button
          size="sm"
          variant="ghost"
          onClick={handleReset}
          isLoading={isResetting}
          disabled={isDisabled || !isManualOverride}
          title={
            isManualOverride
              ? "Reset to automatic calculation"
              : "Already automatic"
          }
        >
          <RotateCcw className="w-3.5 h-3.5 mr-1" />
          Auto
        </Button>
      </div>
    </motion.div>
  );
}
