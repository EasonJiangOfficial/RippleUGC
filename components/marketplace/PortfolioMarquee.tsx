"use client";

/**
 * Caller: CreatorProfileView (videos, Where to find me, Brands sliders).
 * Horizontal slider with peek. First card stays fully in view; extra items
 * scroll. No looping marquee — that clipped the first and last cards.
 */
import type { ReactNode } from "react";
import "./portfolio-motion.css";

export function PortfolioMarquee({
  label,
  children,
  itemClassName = "w-[240px] sm:w-[260px]",
}: {
  label: string;
  children: ReactNode[];
  itemClassName?: string;
}) {
  if (children.length === 0) return null;

  return (
    <div className="portfolio-slider mt-4" aria-label={label}>
      <div className="flex w-max gap-3 pr-4">
        {children.map((child, i) => (
          <div key={`${label}-${i}`} className={`shrink-0 ${itemClassName}`}>
            {child}
          </div>
        ))}
      </div>
    </div>
  );
}
