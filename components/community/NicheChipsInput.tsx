"use client";

/**
 * Chip-style input for a bounded list of niche tags — shared by the leader's
 * opportunity form and the member's referral form. Enter/comma adds a chip,
 * Backspace on an empty draft removes the last chip, the × removes a specific
 * one. Caps at `max` (default 10, matching the server bound) so the client
 * can't submit a body the API would 400 on. NEVER mutates `value` — every
 * change emits a brand-new array.
 */
import { useState } from "react";
import { X } from "lucide-react";

interface NicheChipsInputProps {
  value: string[];
  onChange: (next: string[]) => void;
  max?: number;
  placeholder?: string;
}

export function NicheChipsInput({
  value,
  onChange,
  max = 10,
  placeholder = "Add a niche…",
}: NicheChipsInputProps) {
  const [draft, setDraft] = useState("");

  function commit() {
    const trimmed = draft.trim();
    setDraft("");
    if (!trimmed) return;
    if (value.length >= max) return;
    if (trimmed.length > 40) return; // server caps each niche at 40 chars
    if (value.some((n) => n.toLowerCase() === trimmed.toLowerCase())) return;
    onChange([...value, trimmed]);
  }

  return (
    <div>
      <div className="flex flex-wrap items-center gap-1.5 rounded-lg border border-themed surface-card px-2.5 py-2">
        {value.map((n) => (
          <span
            key={n}
            className="inline-flex items-center gap-1 rounded-full bg-[color-mix(in_srgb,var(--color-primary)_15%,transparent)] px-2.5 py-1 text-xs font-medium text-[var(--color-primary)]"
          >
            {n}
            <button
              type="button"
              onClick={() => onChange(value.filter((x) => x !== n))}
              aria-label={`Remove ${n}`}
              className="opacity-70 transition hover:opacity-100"
            >
              <X className="h-3 w-3" />
            </button>
          </span>
        ))}
        {value.length < max && (
          <input
            type="text"
            value={draft}
            onChange={(e) => setDraft(e.target.value.replace(/,/g, ""))}
            onKeyDown={(e) => {
              if (e.key === "Enter" || e.key === ",") {
                e.preventDefault();
                commit();
              } else if (e.key === "Backspace" && !draft && value.length > 0) {
                onChange(value.slice(0, -1));
              }
            }}
            onBlur={commit}
            placeholder={value.length === 0 ? placeholder : ""}
            className="min-w-[8ch] flex-1 bg-transparent py-0.5 text-sm text-themed placeholder:text-themed-dim focus:outline-none"
          />
        )}
      </div>
      <p className="mt-1 text-xs text-themed-dim">
        {value.length}/{max} niches
      </p>
    </div>
  );
}
