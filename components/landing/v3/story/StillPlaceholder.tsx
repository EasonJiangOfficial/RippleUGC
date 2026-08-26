import * as React from "react";

/**
 * A deliberately obvious stand-in for owner-supplied media (video stills,
 * screen recordings, memes). Every one of these is a slot the owner still has
 * to fill, so it is labelled loudly rather than styled to look finished.
 */
export function StillPlaceholder({
  label,
  sub,
  tone = "light",
  className = "",
}: {
  /** What belongs here, e.g. "bad UGC video still". */
  label: string;
  /** Optional second line, e.g. dimensions or source. */
  sub?: string;
  tone?: "light" | "dark";
  className?: string;
}) {
  const dark = tone === "dark";
  return (
    <div
      className={[
        "relative flex flex-col items-center justify-center overflow-hidden rounded-xl border border-dashed p-3 text-center",
        dark
          ? "border-sky-400/40 bg-sky-950/40 text-sky-300"
          : "border-neutral-400 bg-neutral-100 text-neutral-500",
        className,
      ].join(" ")}
    >
      {/* hatch */}
      <div
        aria-hidden
        className="pointer-events-none absolute inset-0 opacity-40"
        style={{
          backgroundImage: `repeating-linear-gradient(45deg, currentColor 0 1px, transparent 1px 10px)`,
          opacity: 0.08,
        }}
      />
      <span className="relative font-mono text-[10px] uppercase tracking-[0.18em]">
        placeholder
      </span>
      <span className="relative mt-1 max-w-[90%] text-xs font-medium leading-snug">
        {label}
      </span>
      {sub ? (
        <span className="relative mt-1 font-mono text-[10px] opacity-70">{sub}</span>
      ) : null}
    </div>
  );
}
