"use client";

import { MotionConfig } from "framer-motion";
import type { ReactNode } from "react";

/**
 * The framer half of `prefers-reduced-motion`.
 *
 * The CSS half was already right — app/globals.css zeroes `--duration-state`
 * under the media query, so every hover and state transition in the app stops
 * at once. But 258 product files import framer-motion, and framer does NOT
 * read that media query on its own: with reduce ON the campaign-card delete
 * button still played a spring from `scale: 0.815` to `1`.
 *
 * `reducedMotion="user"` makes every `motion` component below this point
 * honour the OS setting: transforms and layout animations are dropped, while
 * opacity and colour still cross-fade (framer's documented behaviour — a
 * fade is not what triggers vestibular symptoms, and killing it outright
 * makes overlays pop in with no state change at all).
 *
 * It is a React context, so it reaches consumers by tree position, not by
 * import — which is why it sits at the root in app/layout.tsx and not in
 * AppLayout (that one has two return paths and skips shell-less routes such
 * as /login and /review/[token], which animate too).
 */
export function MotionProvider({ children }: { children: ReactNode }) {
  return <MotionConfig reducedMotion="user">{children}</MotionConfig>;
}
