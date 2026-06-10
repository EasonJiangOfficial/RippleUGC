"use client";

import { useEffect, useState } from "react";

interface EarlyBirdSpots {
  total: number;
  taken: number;
  remaining: number;
}

interface EarlyBirdSpotsLeftProps {
  /** "light" for the marketing landing page, "themed" for in-app surfaces. */
  variant?: "themed" | "light";
  className?: string;
}

/** Validate the public payload at the boundary — never trust fetch JSON. */
function parseSpots(data: unknown): EarlyBirdSpots | null {
  if (typeof data !== "object" || data === null) return null;
  const { total, taken, remaining } = data as Record<string, unknown>;
  if (
    typeof total !== "number" ||
    typeof taken !== "number" ||
    typeof remaining !== "number" ||
    !Number.isFinite(total) ||
    !Number.isFinite(taken) ||
    !Number.isFinite(remaining) ||
    total <= 0 ||
    remaining < 0
  ) {
    return null;
  }
  return { total, taken, remaining };
}

/**
 * "Only N of 100 early-bird spots left" line, rendered under the early-bird
 * pricing pill on the landing #pricing section, /pricing and /pricing/decide.
 *
 * Fetches GET /api/public/early-bird client-side and degrades gracefully:
 * while loading, on fetch failure, or on a malformed payload it renders
 * nothing — the early-bird pill stands alone and paint is never blocked.
 * When the cohort is full it swaps to the "spots are gone" copy.
 */
export function EarlyBirdSpotsLeft({
  variant = "themed",
  className = "",
}: EarlyBirdSpotsLeftProps) {
  const [spots, setSpots] = useState<EarlyBirdSpots | null>(null);

  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      try {
        const res = await fetch("/api/public/early-bird");
        if (!res.ok) return;
        const parsed = parseSpots(await res.json());
        if (!cancelled && parsed) setSpots(parsed);
      } catch {
        // Graceful absence — the pill renders without a count.
      }
    };
    load();
    return () => {
      cancelled = true;
    };
  }, []);

  if (!spots) return null;

  const light = variant === "light";
  const tone = light
    ? "text-amber-600/90"
    : "text-amber-600/90 dark:text-amber-400/90";

  const soldOut = spots.remaining <= 0;

  return (
    <p className={`text-xs font-medium ${tone} ${className}`}>
      {soldOut ? (
        <>Early-bird spots are gone — current pricing still locked for existing users</>
      ) : (
        <>
          Only <span className="font-bold">{spots.remaining}</span> of{" "}
          {spots.total} early-bird spots left
        </>
      )}
    </p>
  );
}
