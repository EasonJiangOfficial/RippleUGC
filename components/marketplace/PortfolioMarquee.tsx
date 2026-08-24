"use client";

/**
 * Caller: CreatorProfileView (Where to find me + Brands sliders).
 * No data schema. Owner: moving horizontal slider, pause on hover,
 * prefers-reduced-motion static, no overflow.
 */
import { useEffect, useState, type ReactNode } from "react";
import "./portfolio-motion.css";

export function PortfolioMarquee({
  label,
  children,
}: {
  label: string;
  children: ReactNode[];
}) {
  const [reduceMotion, setReduceMotion] = useState(false);

  useEffect(() => {
    const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
    const sync = () => setReduceMotion(mq.matches);
    sync();
    mq.addEventListener("change", sync);
    return () => mq.removeEventListener("change", sync);
  }, []);

  if (children.length === 0) return null;

  const loop = !reduceMotion && children.length > 1;
  const items = loop ? [...children, ...children] : children;

  return (
    <div className="mt-5 overflow-hidden" aria-label={label}>
      <div
        className={
          loop
            ? "portfolio-marquee-track flex w-max gap-3"
            : "flex gap-3 overflow-x-auto"
        }
      >
        {items.map((child, i) => (
          <div key={`${label}-${i}`} className="w-[260px] shrink-0">
            {child}
          </div>
        ))}
      </div>
    </div>
  );
}
