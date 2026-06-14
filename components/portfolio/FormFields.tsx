"use client";

import { cn } from "@/lib/utils";

/** Shared styled inputs for the portfolio form. */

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
      <label className="mb-1.5 block text-sm font-medium">{label}</label>
      <input
        type={type}
        value={value}
        maxLength={maxLength}
        disabled={disabled}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        className={cn(
          "w-full rounded-lg border bg-[var(--input-bg)] px-3.5 py-2.5 text-sm outline-none transition",
          "focus:border-[var(--color-primary)]",
          disabled && "cursor-not-allowed opacity-60",
          error ? "border-[var(--color-danger)]" : "border-[var(--input-border)]",
        )}
      />
      {hint && !error && (
        <p className="mt-1 text-xs text-[var(--glass-text-dim)]">{hint}</p>
      )}
      {error && (
        <p className="mt-1 text-xs text-[var(--color-danger)]">{error}</p>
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
      <label className="mb-1.5 block text-sm font-medium">{label}</label>
      <textarea
        value={value}
        rows={rows}
        maxLength={maxLength}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        className={cn(
          "w-full resize-y rounded-lg border bg-[var(--input-bg)] px-3.5 py-2.5 text-sm outline-none transition",
          "focus:border-[var(--color-primary)]",
          error ? "border-[var(--color-danger)]" : "border-[var(--input-border)]",
        )}
      />
      {maxLength && (
        <p className="mt-1 text-right text-xs text-[var(--glass-text-dim)]">
          {value.length}/{maxLength}
        </p>
      )}
      {error && (
        <p className="mt-1 text-xs text-[var(--color-danger)]">{error}</p>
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

/** Comma/Enter-separated tag input — used for niches. */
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
      <label className="mb-1.5 block text-sm font-medium">{label}</label>
      <div className="flex flex-wrap gap-2 rounded-lg border border-[var(--input-border)] bg-[var(--input-bg)] p-2">
        {values.map((tag) => (
          <span
            key={tag}
            className="inline-flex items-center gap-1 rounded-md bg-[var(--surface-secondary)] px-2 py-1 text-xs font-medium"
          >
            {tag}
            <button
              type="button"
              onClick={() => onChange(values.filter((t) => t !== tag))}
              className="text-[var(--glass-text-dim)] hover:text-[var(--color-danger)]"
            >
              ×
            </button>
          </span>
        ))}
        {values.length < max && (
          <input
            type="text"
            placeholder={placeholder}
            className="min-w-[120px] flex-1 bg-transparent text-sm outline-none"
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
      <p className="mt-1 text-xs text-[var(--glass-text-dim)]">
        {values.length}/{max} · Press Enter or comma to add
      </p>
      {error && (
        <p className="mt-1 text-xs text-[var(--color-danger)]">{error}</p>
      )}
    </div>
  );
}
