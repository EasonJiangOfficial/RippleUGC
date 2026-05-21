/**
 * StatCounter — a single animated stat used inside MetricsBand.
 *
 * React island (hydrated with `client:visible`). Counts up to the numeric
 * portion of a metric value when scrolled into view, then re-appends any
 * suffix (e.g. "M", "%", "+") so display fidelity from the brief is kept.
 * A small index digit and an uppercase label frame the figure for an
 * editorial, gallery-style read.
 *
 * SKILL CONTRACT: fixed props. The skill never edits this file — it only
 * passes `label` / `value` / `index` from `brief.form.metrics`.
 */
import { useEffect, useRef, useState } from "react";
import {
  animate,
  useInView,
  useReducedMotion,
} from "framer-motion";

interface StatCounterProps {
  /** e.g. "Total views". */
  label: string;
  /** Verbatim display value from the brief, e.g. "24.6M" or "61%". */
  value: string;
  /** 1-based position — rendered as a faint index digit. */
  index?: number;
}

/** Split "24.6M" → { number: 24.6, prefix: "", suffix: "M", decimals: 1 }. */
function parseValue(value: string): {
  number: number;
  prefix: string;
  suffix: string;
  decimals: number;
} {
  const match = value.match(/^([^\d.-]*)(-?[\d,]*\.?\d+)(.*)$/);
  if (!match) {
    return { number: NaN, prefix: "", suffix: value, decimals: 0 };
  }
  const [, prefix, rawNumber, suffix] = match;
  const cleaned = rawNumber.replace(/,/g, "");
  const decimals = cleaned.includes(".")
    ? cleaned.split(".")[1].length
    : 0;
  return {
    number: Number(cleaned),
    prefix,
    suffix,
    decimals,
  };
}

export default function StatCounter({
  label,
  value,
  index,
}: StatCounterProps) {
  const { number, prefix, suffix, decimals } = parseValue(value);
  const reduceMotion = useReducedMotion();
  const ref = useRef<HTMLDivElement>(null);
  const inView = useInView(ref, { once: true, margin: "-80px" });
  const [display, setDisplay] = useState<string>(
    Number.isNaN(number) ? value : `${prefix}0${suffix}`,
  );

  useEffect(() => {
    if (Number.isNaN(number)) {
      setDisplay(value);
      return;
    }
    if (!inView) return;
    if (reduceMotion) {
      setDisplay(value);
      return;
    }
    const controls = animate(0, number, {
      duration: 1.8,
      ease: [0.16, 1, 0.3, 1],
      onUpdate(latest) {
        setDisplay(`${prefix}${latest.toFixed(decimals)}${suffix}`);
      },
    });
    return () => controls.stop();
  }, [inView, number, prefix, suffix, decimals, reduceMotion, value]);

  return (
    <div ref={ref} className="flex flex-col">
      {index !== undefined && (
        <span className="font-mono text-xs font-medium text-muted">
          {String(index).padStart(2, "0")}
        </span>
      )}
      <span
        className="mt-2 font-display text-4xl font-bold leading-none tracking-tight text-text sm:text-5xl"
        style={{ letterSpacing: "var(--tracking-display)" }}
      >
        {display}
      </span>
      <span className="mt-3 text-sm font-medium uppercase tracking-wide text-muted">
        {label}
      </span>
    </div>
  );
}
