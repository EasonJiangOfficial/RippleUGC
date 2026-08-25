"use client";

/**
 * Caller: CreatorProfileView (videos, Where to find me, Brands sliders).
 * Auto-moving track when there are 3+ cards. Pause on hover and focus.
 * prefers-reduced-motion is a static, hand-scrollable row. First card stays
 * fully in view; next card peeks.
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
  const loop = children.length >= 3;
  const items = loop ? [...children, ...children] : children;

  return (
    <div
      className={loop ? "portfolio-marquee mt-4" : "portfolio-slider mt-4"}
      aria-label={label}
    >
      <div
        className={
          loop
            ? "portfolio-marquee-track flex w-max gap-3"
            : "flex w-max gap-3 pr-4"
        }
      >
        {items.map((child, i) => (
          <div key={`${label}-${i}`} className={`shrink-0 ${itemClassName}`}>
            {child}
          </div>
        ))}
      </div>
    </div>
  );
}
