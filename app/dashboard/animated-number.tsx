"use client";

/**
 * Small shared formatting/animation helpers for the creator dashboard's
 * stat tiles. Extracted out of `page.tsx` (where they used to live as local
 * functions) so `EngagementCard.tsx` can use the SAME spring-animated
 * number + compact formatter as the Compact Stat Strip, without a circular
 * import between `page.tsx` and `EngagementCard.tsx`.
 */
import { useEffect, useState } from "react";
import { useMotionValue, useSpring } from "framer-motion";

// Compact format ("1.8M", "126K") keeps stat tiles readable when numbers
// grow. Below 10k we stay precise; at scale the precision noise hurts more
// than it helps for an at-a-glance card.
export function formatCompactNumber(n: number): string {
  if (!Number.isFinite(n)) return "0";
  if (Math.abs(n) < 10_000) return n.toLocaleString();
  return new Intl.NumberFormat("en", {
    notation: "compact",
    maximumFractionDigits: 1,
  }).format(n);
}

export function AnimatedNumber({
  value,
  compact = false,
}: {
  value: number;
  compact?: boolean;
}) {
  const motionVal = useMotionValue(0);
  const spring = useSpring(motionVal, { stiffness: 100, damping: 20, mass: 0.5 });
  const [display, setDisplay] = useState(0);

  useEffect(() => {
    motionVal.set(value);
  }, [value, motionVal]);

  useEffect(() => {
    const unsub = spring.on("change", (v) => setDisplay(Math.round(v)));
    return unsub;
  }, [spring]);

  return <>{compact ? formatCompactNumber(display) : display.toLocaleString()}</>;
}
