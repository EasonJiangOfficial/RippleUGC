"use client";

import React from "react";
import { cn } from "@/lib/utils";
import { Eye, EyeOff, LucideIcon } from "lucide-react";

export interface InputProps extends React.InputHTMLAttributes<HTMLInputElement> {
  icon?: LucideIcon;
  error?: string;
  /** Renders a visible <label> above the field (also its accessible name). */
  label?: string;
  /** For type="password": adds a show/hide toggle on the right. */
  revealable?: boolean;
}

export const Input = React.forwardRef<HTMLInputElement, InputProps>(
  ({ className, type, icon: Icon, error, label, revealable, id, ...props }, ref) => {
    const autoId = React.useId();
    const inputId = id ?? (label ? autoId : undefined);
    const [revealed, setRevealed] = React.useState(false);
    const hasToggle = revealable && type === "password";
    const effectiveType = hasToggle && revealed ? "text" : type;

    return (
      <div className="w-full">
        {label && (
          <label
            htmlFor={inputId}
            className="mb-1.5 block text-left text-sm font-medium text-themed"
          >
            {label}
          </label>
        )}
        <div className="relative w-full">
          {Icon && (
            <div className="absolute left-4 top-1/2 -translate-y-1/2 text-themed-muted pointer-events-none">
              <Icon size={18} />
            </div>
          )}
          <input
            id={inputId}
            type={effectiveType}
            className={cn(
              "glass-input flex h-12 w-full px-4 py-2 text-sm",
              Icon && "pl-11",
              hasToggle && "pr-11",
              // The red EDGE is the error signal. The focus RING stays blue — a
              // non-blue focus ring is a second focus idiom in a language whose
              // one rule is that blue owns action (.glass-input:focus paints it).
              error && "border-[color-mix(in_srgb,var(--color-danger)_50%,transparent)] focus:border-[color-mix(in_srgb,var(--color-danger)_80%,transparent)]",
              className
            )}
            ref={ref}
            {...props}
          />
          {hasToggle && (
            <button
              type="button"
              aria-label={revealed ? "Hide password" : "Show password"}
              onClick={() => setRevealed((s) => !s)}
              className="absolute right-3.5 top-1/2 -translate-y-1/2 text-themed-muted transition-colors hover:text-themed"
            >
              {revealed ? <EyeOff size={18} /> : <Eye size={18} />}
            </button>
          )}
        </div>
        {error && (
          <p className="mt-1.5 text-xs text-[var(--color-danger)] font-medium pl-1">{error}</p>
        )}
      </div>
    );
  }
);

Input.displayName = "Input";
