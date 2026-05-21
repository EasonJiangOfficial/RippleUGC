/**
 * Reveal — a generic Framer Motion scroll-in wrapper.
 *
 * Wrap any block of content to fade + slide it in when it enters the
 * viewport. Used by section components for consistent entrance motion.
 *
 * SKILL CONTRACT: stable props. The skill may tune `direction` / `delay` /
 * `distance` per design direction but should not edit this file.
 */
import { type ReactNode } from "react";
import { motion, useReducedMotion } from "framer-motion";

interface RevealProps {
  children: ReactNode;
  /** Slide-in direction. */
  direction?: "up" | "down" | "left" | "right" | "none";
  /** Seconds of stagger delay. */
  delay?: number;
  /** Travel distance in px. */
  distance?: number;
  /** Optional className passed to the motion wrapper. */
  className?: string;
}

function offsetFor(
  direction: NonNullable<RevealProps["direction"]>,
  distance: number,
): { x: number; y: number } {
  switch (direction) {
    case "up":
      return { x: 0, y: distance };
    case "down":
      return { x: 0, y: -distance };
    case "left":
      return { x: distance, y: 0 };
    case "right":
      return { x: -distance, y: 0 };
    default:
      return { x: 0, y: 0 };
  }
}

export default function Reveal({
  children,
  direction = "up",
  delay = 0,
  distance = 24,
  className,
}: RevealProps) {
  const reduceMotion = useReducedMotion();
  const offset = offsetFor(direction, distance);

  if (reduceMotion) {
    return <div className={className}>{children}</div>;
  }

  return (
    <motion.div
      className={className}
      initial={{ opacity: 0, ...offset }}
      whileInView={{ opacity: 1, x: 0, y: 0 }}
      viewport={{ once: true, margin: "-60px" }}
      transition={{ duration: 0.6, delay, ease: [0.16, 1, 0.3, 1] }}
    >
      {children}
    </motion.div>
  );
}
