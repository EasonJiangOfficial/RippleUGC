"use client";

import { cn } from "@/lib/utils";
import { Input } from "@/components/ui/Input";

/**
 * Shared fields for the portfolio form (Ripple V2.1 · Signal · Grid · Klein).
 *
 * `TextField` is a thin wrapper over the `ui/Input` primitive now — the
 * hand-rolled `<input class="rounded-lg border …">` it used to carry is gone,
 * which also means the label is finally associated with the control (Input
 * mints an id via useId; the old bare `<label>` had no htmlFor).
 *
 * The error MESSAGE is rendered here rather than via Input's own `error` prop:
 * the primitive prints it in `text-red-400`, which measures ~2.4:1 on the Day
 * ground and fails the spec's 4.5:1 body floor. `--color-danger` (#BE123C) is
 * 6.02:1. The border state is still driven through the primitive's className.
 */

interface TextFieldProps {
  label: string;
  value: string;
  onChange: (v: string) => void;
  placeholder?: string;
  error?: string;
  type?: "text" | "email" | "url";
  hint?: string;
  maxLength?: number;
  /** Render read-only (edit flow locks the email + subdomain). */
  disabled?: boolean;
}

/** Danger border on the flat input skin. Shared by both text controls. */
const ERROR_BORDER =
  "border-[var(--color-danger)] focus:border-[var(--color-danger)] focus:shadow-[0_0_0_1px_var(--color-danger)]";

export function TextField({
  label,
  value,
  onChange,
  placeholder,
  error,
  type = "text",
  hint,
  maxLength,
  disabled = false,
}: TextFieldProps) {
  return (
    <div>
      <Input
        label={label}
        type={type}
        value={value}
        maxLength={maxLength}
        disabled={disabled}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        className={cn(
          disabled && "cursor-not-allowed opacity-60",
          error && ERROR_BORDER,
        )}
      />
      {hint && !error && (
        <p className="mt-1.5 text-body-sm text-themed-dim">{hint}</p>
      )}
      {error && (
        <p className="mt-1.5 text-body-sm text-[var(--color-danger)]">{error}</p>
      )}
    </div>
  );
}

interface TextAreaFieldProps {
  label: string;
  value: string;
  onChange: (v: string) => void;
  placeholder?: string;
  error?: string;
  rows?: number;
  maxLength?: number;
}

/**
 * There is no textarea primitive, so this wears `.glass-input` — the same flat
 * skin `ui/Input` renders (raised bg, 1px load-bearing border, radius 0, accent
 * focus ring) — rather than re-deriving one.
 */
export function TextAreaField({
  label,
  value,
  onChange,
  placeholder,
  error,
  rows = 4,
  maxLength,
}: TextAreaFieldProps) {
  return (
    <div>
      <label className="mb-1.5 block text-sm font-medium text-themed">
        {label}
      </label>
      <textarea
        value={value}
        rows={rows}
        maxLength={maxLength}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        className={cn(
          "glass-input w-full resize-y px-4 py-2.5 text-sm outline-none",
          error && ERROR_BORDER,
        )}
      />
      {maxLength && (
        <p className="mt-1 text-right font-mono text-mono-data tabular-nums text-themed-dim">
          {value.length}/{maxLength}
        </p>
      )}
      {error && (
        <p className="mt-1.5 text-body-sm text-[var(--color-danger)]">{error}</p>
      )}
    </div>
  );
}

interface TagInputProps {
  label: string;
  values: string[];
  onChange: (next: string[]) => void;
  placeholder?: string;
  max: number;
  error?: string;
}

/**
 * Comma/Enter-separated tag input — used for niches. Tags follow the spec's
 * tag variant: 1px current-colour border, 2px radius, transparent fill (never
 * a filled pill).
 */
export function TagInput({
  label,
  values,
  onChange,
  placeholder,
  max,
  error,
}: TagInputProps) {
  const add = (raw: string): void => {
    const tag = raw.trim();
    if (!tag || values.includes(tag) || values.length >= max) return;
    onChange([...values, tag.slice(0, 48)]);
  };

  return (
    <div>
      <label className="mb-1.5 block text-sm font-medium text-themed">
        {label}
      </label>
      <div
        className={cn(
          "glass-input flex flex-wrap gap-2 p-2",
          "focus-within:border-[var(--input-focus-border)] focus-within:shadow-[0_0_0_1px_var(--input-focus-border)]",
          error && ERROR_BORDER,
        )}
      >
        {values.map((tag) => (
          <span
            key={tag}
            className="inline-flex h-6 items-center gap-1.5 rounded-[2px] border border-current px-2 text-xs font-medium text-themed-muted"
          >
            <span className="text-themed">{tag}</span>
            <button
              type="button"
              aria-label={`Remove ${tag}`}
              onClick={() => onChange(values.filter((t) => t !== tag))}
              className="transition-colors duration-state ease-state hover:text-[var(--color-danger)]"
            >
              ×
            </button>
          </span>
        ))}
        {values.length < max && (
          <input
            type="text"
            aria-label={label}
            placeholder={placeholder}
            className="min-w-[120px] flex-1 bg-transparent text-sm text-themed outline-none placeholder:text-[var(--input-placeholder)]"
            onKeyDown={(e) => {
              if (e.key === "Enter" || e.key === ",") {
                e.preventDefault();
                add(e.currentTarget.value);
                e.currentTarget.value = "";
              }
            }}
            onBlur={(e) => {
              add(e.currentTarget.value);
              e.currentTarget.value = "";
            }}
          />
        )}
      </div>
      <p className="mt-1.5 text-body-sm text-themed-dim">
        <span className="font-mono tabular-nums">
          {values.length}/{max}
        </span>{" "}
        · Press Enter or comma to add
      </p>
      {error && (
        <p className="mt-1.5 text-body-sm text-[var(--color-danger)]">{error}</p>
      )}
    </div>
  );
}
