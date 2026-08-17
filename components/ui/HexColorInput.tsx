"use client";

/**
 * Color input that pairs the native swatch with a paste-able hex text field, so
 * you can type/paste a #RRGGBB code instead of being forced through the OS color
 * picker. The text field accepts #RGB or #RRGGBB (with or without the leading
 * #); a valid value is normalized to lowercase #RRGGBB and pushed via onChange.
 * Invalid/partial text is tolerated while typing and reverts on blur.
 */
import { useEffect, useState } from "react";
import { cn } from "@/lib/utils";

const HEX_RE = /^#?([0-9a-fA-F]{6}|[0-9a-fA-F]{3})$/;

/** Normalize "#abc" / "ABCDEF" / "#aabbcc" → "#aabbcc"; null if invalid. */
export function normalizeHex(raw: string): string | null {
  const m = raw.trim().match(HEX_RE);
  if (!m) return null;
  let h = m[1].toLowerCase();
  if (h.length === 3) h = h.split("").map((c) => c + c).join("");
  return `#${h}`;
}

interface HexColorInputProps {
  value: string;
  onChange: (hex: string) => void;
  /** Wrapper classes. */
  className?: string;
  /** Text-input classes (defaults to a neutral light style). */
  inputClassName?: string;
  id?: string;
  ariaLabel?: string;
}

export function HexColorInput({
  value,
  onChange,
  className,
  inputClassName,
  id,
  ariaLabel,
}: HexColorInputProps) {
  const [text, setText] = useState(value);
  // Re-sync when the controlled value changes from outside (e.g. a reset).
  useEffect(() => {
    setText(value);
  }, [value]);

  function commit(raw: string) {
    setText(raw);
    const n = normalizeHex(raw);
    if (n) onChange(n);
  }

  const swatch = normalizeHex(text) ?? (normalizeHex(value) ?? "#000000");

  return (
    <div className={cn("flex items-center gap-2", className)}>
      <input
        type="color"
        value={swatch}
        onChange={(e) => commit(e.target.value)}
        aria-label={ariaLabel ? `${ariaLabel} swatch` : "Color swatch"}
        className="h-10 w-12 shrink-0 cursor-pointer rounded-lg border border-[var(--border-strong)] bg-transparent p-1"
      />
      <input
        type="text"
        inputMode="text"
        value={text}
        onChange={(e) => commit(e.target.value)}
        onBlur={() => setText(normalizeHex(text) ?? value)}
        placeholder="#7c3aed"
        spellCheck={false}
        autoCapitalize="off"
        autoCorrect="off"
        id={id}
        aria-label={ariaLabel}
        className={cn(
          "w-28 rounded-lg border border-[var(--border-strong)] px-3 py-2 font-mono text-sm uppercase focus:border-[var(--border-strong)] focus:outline-none",
          inputClassName,
        )}
      />
    </div>
  );
}
