import type { Metadata } from "next";
import type { ReactNode } from "react";
import { Bricolage_Grotesque, JetBrains_Mono, Syne } from "next/font/google";
import { FableGrain } from "@/components/fable/FableGrain";

/**
 * Route-scoped world for THE RIPPLE FIELD (/fable + /fable/guide).
 * Fonts, theme tokens and focus styles live on .fable-root only; nothing
 * leaks into the rest of the app and globals.css is untouched.
 */

const syne = Syne({
  subsets: ["latin"],
  weight: ["700", "800"],
  variable: "--font-fable-display",
});

const bricolage = Bricolage_Grotesque({
  subsets: ["latin"],
  weight: ["300", "400", "500"],
  variable: "--font-fable-body",
});

const jetbrains = JetBrains_Mono({
  subsets: ["latin"],
  weight: ["400", "500"],
  variable: "--font-fable-mono",
});

export const metadata: Metadata = {
  title: { absolute: "RippleUGC - the UGC autopilot, built by Fable" },
  description:
    "Film the video. RippleUGC schedules, posts, warms up and tracks your accounts. A landing page designed and engineered end to end by Claude Fable 5.",
};

const FABLE_CSS = `
.fable-root {
  --fable-ink: #05070E;
  --fable-panel: #0A0E1A;
  --fable-text: #EEF2F7;
  --fable-muted: #8A94A8;
  --fable-accent: #4AE8C8;
  background-color: #05070E;
  color: #EEF2F7;
  font-family: var(--font-fable-body), ui-sans-serif, system-ui, sans-serif;
  -webkit-font-smoothing: antialiased;
}
.fable-root .fable-display {
  font-family: var(--font-fable-display), ui-sans-serif, system-ui, sans-serif;
}
.fable-root .fable-mono {
  font-family: var(--font-fable-mono), ui-monospace, SFMono-Regular, monospace;
}
.fable-root ::selection {
  background: rgba(74, 232, 200, 0.28);
  color: #EEF2F7;
}
.fable-root a:focus-visible,
.fable-root button:focus-visible {
  outline: 2px solid #4AE8C8;
  outline-offset: 3px;
}
/* Calm (guide-header) canvases are scenery: nothing inside them may ever
   become a pointer target, including the R3F canvas element itself. */
.fable-root .fable-calm-canvas,
.fable-root .fable-calm-canvas * {
  pointer-events: none !important;
}
`;

export default function FableLayout({ children }: { children: ReactNode }) {
  return (
    <div
      className={`fable-root ${syne.variable} ${bricolage.variable} ${jetbrains.variable}`}
    >
      <style dangerouslySetInnerHTML={{ __html: FABLE_CSS }} />
      {children}
      <FableGrain />
    </div>
  );
}
